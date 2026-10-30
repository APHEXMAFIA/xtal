// Restore rehearsal, LOCAL stack only: proves a logical backup of XTAL can rebuild a fresh database.
//   cd backend && npx tsx scripts/restore-rehearsal.ts
// Steps: seed a small world through the real API -> fingerprint -> dump (same flags as scripts/backup.sh) ->
// `supabase db reset --local` (empty database, migrations only) -> restore -> compare fingerprints, run the money
// invariants, and sign in with a restored player's original password.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@supabase/supabase-js';
import { addCode, closeAll, connect, freshSeason, local } from '../tests/helpers.ts';

const root = new URL('../..', import.meta.url).pathname;
const DB = 'supabase_db_xtal-local';
const PW = 'rehearsal-pass-123';
// pg_dump ignores -n when -t is present, so the Auth tables and the XTAL schemas are two dumps (same as scripts/backup.sh).
const BASE = ['--data-only', '--no-owner', '--no-privileges'];
const DUMPS = [['-t', 'auth.users', '-t', 'auth.identities'], ['-n', 'public', '-n', 'xtal_private']];

const fingerprint = async (c: Awaited<ReturnType<typeof connect>>) => (await c.query(`
  select md5(string_agg(h, '|' order by t)) fp, string_agg(t || '=' || n, ', ' order by t) counts from (
    select 'wallets' t, count(*) n, md5(string_agg(w::text, '' order by user_id, season_id)) h from public.wallets w union all
    select 'holdings', count(*), md5(coalesce(string_agg(h::text, '' order by user_id, ticker_id), '')) from public.holdings h union all
    select 'ledger', count(*), md5(string_agg(l::text, '' order by id)) from public.ledger l union all
    select 'pools', count(*), md5(string_agg(p::text, '' order by ticker_id)) from public.pools p union all
    select 'profiles', count(*), md5(string_agg(p::text, '' order by user_id)) from public.profiles p union all
    select 'invites', count(*), md5(string_agg(i::text, '' order by code)) from public.invite_codes i union all
    select 'ticks', count(*), md5(coalesce(string_agg(t::text, '' order by version), '')) from xtal_private.price_ticks t union all
    select 'auth_users', count(*), md5(string_agg(u.id || u.email || u.encrypted_password, '' order by u.id)) from auth.users u) x`)).rows[0];

async function main() {
  const { API_URL, ANON_KEY, SERVICE_ROLE_KEY } = local();
  let c = await connect();
  const { tickers } = await freshSeason(c, 3);
  const admin = createClient(API_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false } });
  const names = ['rehearse_a', 'rehearse_b', 'rehearse_c'];
  for (const n of names) {
    const code = await addCode(c);
    const made = await admin.auth.admin.createUser({ email: `${n}@xtal.local`, password: PW, email_confirm: true, user_metadata: { username: n, invite_code: code } });
    if (made.error) throw made.error;
    const api = createClient(API_URL, ANON_KEY, { auth: { persistSession: false } });
    await api.auth.signInWithPassword({ email: `${n}@xtal.local`, password: PW });
    for (const [i, t] of tickers.entries()) {
      const r = await api.rpc('execute_trade', { p_ticker_id: t, p_side: 'buy', p_amount: String(1000 + i * 100), p_min_out: null });
      if (r.error) throw new Error(`seed trade failed: ${r.error.message}`);
      await new Promise((ok) => setTimeout(ok, 2100)); // per-player trade spacing
    }
  }
  const before = await fingerprint(c);
  console.log('before :', before.counts);

  const dir = mkdtempSync(join(tmpdir(), 'xtal-rehearsal-'));
  const file = join(dir, 'backup.sql');
  const parts = DUMPS.map((sel) => {
    const d = spawnSync('docker', ['exec', DB, 'pg_dump', '-U', 'postgres', ...BASE, ...sel, 'postgres'], { maxBuffer: 1 << 28 });
    if (d.status !== 0) throw new Error('pg_dump failed: ' + d.stderr.toString().slice(0, 400));
    return d.stdout;
  });
  const dumpBytes = Buffer.concat(parts);
  writeFileSync(file, dumpBytes, { mode: 0o600 });
  console.log(`dump   : ${(dumpBytes.length / 1024).toFixed(0)} KiB, contains password hashes: ${/encrypted_password/.test(dumpBytes.toString())}`);
  await closeAll();

  console.log('reset  : supabase db reset --local (empty database, migrations only)');
  execFileSync('supabase', ['db', 'reset', '--local'], { cwd: root, stdio: 'ignore' });
  c = await connect();
  const empty = await c.query(`select (select count(*) from auth.users)::int u, (select count(*) from public.ledger)::int l`);
  if (empty.rows[0].u !== 0 || empty.rows[0].l !== 0) throw new Error('database was not empty after reset');

  // Triggers (join gate, ledger guards) must not fire during a data load: replica mode, as Supabase documents.
  // Migrations already seeded config, engine and word-filter rows; clear every XTAL table first so the load is exact.
  const tables = (await c.query(`select format('%I.%I', schemaname, tablename) t from pg_tables where schemaname in ('public','xtal_private')`)).rows.map((r) => r.t);
  const sql = `set session_replication_role = replica;\ntruncate table ${tables.join(', ')} restart identity cascade;\n` + readFileSync(file, 'utf8');
  const load = spawnSync('docker', ['exec', '-i', DB, 'psql', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-q', 'postgres'], { input: sql, maxBuffer: 1 << 28 });
  if (load.status !== 0) throw new Error('restore failed: ' + load.stderr.toString().slice(0, 600));
  const after = await fingerprint(c);
  console.log('after  :', after.counts);
  if (after.fp !== before.fp) throw new Error(`FINGERPRINT MISMATCH\n before ${before.counts}\n after  ${after.counts}`);
  console.log('fingerprints match');

  const inv = await c.query(`select xtal_private.check_invariants() r`);
  if (JSON.stringify(inv.rows[0].r) !== '[]') throw new Error('invariants violated after restore: ' + JSON.stringify(inv.rows[0].r));
  console.log('invariants: clean');

  // Sequences continue after the restored maximum (a new trade must not collide with a restored ledger id).
  const api = createClient(API_URL, ANON_KEY, { auth: { persistSession: false } });
  const s = await api.auth.signInWithPassword({ email: 'rehearse_a@xtal.local', password: PW });
  if (s.error) throw new Error('restored player cannot sign in with the original password: ' + s.error.message);
  const snap = await api.rpc('get_snapshot');
  if (snap.error) throw new Error('restored player cannot read: ' + snap.error.message);
  await new Promise((ok) => setTimeout(ok, 2100));
  const t = await api.rpc('execute_trade', { p_ticker_id: tickers[0], p_side: 'sell', p_amount: '1000', p_min_out: null });
  if (t.error) throw new Error('post-restore trade failed: ' + t.error.message);
  console.log('sign-in with original password: ok; read: ok; new trade after restore: ok');
  const inv2 = await c.query(`select xtal_private.check_invariants() r`);
  if (JSON.stringify(inv2.rows[0].r) !== '[]') throw new Error('invariants violated after post-restore trade');
  console.log('RESTORE REHEARSAL PASSED');
  rmSync(dir, { recursive: true, force: true });
  await closeAll();
}
main().catch(async (e) => { console.error('RESTORE REHEARSAL FAILED:', e.message); await closeAll(); process.exit(1); });
