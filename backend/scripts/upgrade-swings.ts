// Upgrade rehearsal for the engine-swings migration, DISPOSABLE stack only (same guard as the tests).
// The stack's migrations folder must hold production's migrations WITHOUT 20261101130000_engine_swings.sql; the file
// is applied here with `supabase migration up`, onto a database that already holds players, trades and engine history.
//   cd backend && XTAL_DISPOSABLE_DB=<id> XTAL_SUPABASE_WORKDIR=<dir> npx tsx scripts/upgrade-swings.ts <path to the migration>
import { execFileSync } from 'node:child_process';
import { copyFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { addCode, admit, closeAll, connect, freshSeason, invariants, local } from '../tests/helpers.ts';

const migration = process.argv[2];
if (!migration) throw new Error('usage: upgrade-swings.ts <migration file>');
const PW = 'upgrade-pass-123';

// Everything the migration must not touch. Tables it extends are compared on their pre-existing columns only.
const snap = async (c: Awaited<ReturnType<typeof connect>>) => (await c.query(`
  select t, count(*)::int n, md5(coalesce(string_agg(h, '' order by k), '')) h from (
    select 'wallets' t, w::text h, w.user_id::text || w.season_id k from public.wallets w union all
    select 'holdings', h::text, h.user_id::text || h.ticker_id from public.holdings h union all
    select 'ledger', l::text, lpad(l.id::text, 12, '0') from public.ledger l union all
    select 'profiles', p::text, p.user_id::text from public.profiles p union all
    select 'invites', i::text, i.code from public.invite_codes i union all
    select 'ticks', t::text, lpad(t.version::text, 12, '0') from xtal_private.price_ticks t union all
    select 'auth_users', u.id || u.email || u.encrypted_password, u.id::text from auth.users u union all
    select 'queue', q::text, lpad(q.queue_no::text, 12, '0') from xtal_private.launch_queue q union all
    select 'trade_requests', r::text, r.user_id::text || r.request_id from xtal_private.trade_requests r union all
    select 'beta', b::text, lpad(b.slot::text, 4, '0') from xtal_private.beta_accounts b union all
    select 'seasons', s::text, lpad(s.id::text, 12, '0') from public.seasons s union all
    select 'tickers', t::text, lpad(t.id::text, 12, '0') from public.tickers t union all
    select 'config', key || '=' || value, key from public.config union all
    select 'market_state', m::text, 'm' from xtal_private.market_state m union all
    select 'secrets', e::text, lpad(e.season_id::text, 12, '0') from xtal_private.engine_secret e union all
    -- pools and engine_config gain columns: compare the old ones
    select 'pools', (to_jsonb(p) - 'rot_up_limit')::text, lpad(p.ticker_id::text, 12, '0') from public.pools p union all
    select 'engine_config', (to_jsonb(e) - 'updated_at' - 'event_kinds' - 'event_max_total_bps' - 'band_up_bps' - 'swings_enabled'
      - 'swing_block_minutes' - 'swing_new_round_pct' - 'swing_max_blocks' - 'swing_sigma' - 'swing_gain_up' - 'swing_gain_down'
      - 'swing_boost' - 'swing_catchup_cap_bps' - 'swing_catchup_hours')::text, 'e' from xtal_private.engine_config e) x
  group by t order by t`)).rows.map((r) => `${r.t}=${r.n}:${r.h}`);

async function main() {
  const { API_URL, ANON_KEY, SERVICE_ROLE_KEY, WORKDIR } = local();
  let c = await connect();
  await c.query(`select cron.unschedule(jobname) from cron.job where jobname = 'xtal_launch_queue_admit'`);
  const { seasonId, tickers } = await freshSeason(c, 4);
  const admin = createClient(API_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false } });
  for (const n of ['upgrade_a', 'upgrade_b']) {
    const made = await admin.auth.admin.createUser({ email: `${n}@xtal.local`, password: PW, email_confirm: true,
      user_metadata: { username: n, invite_code: await addCode(c) } });
    if (made.error) throw made.error;
    await admit(c, made.data.user.id);
    const api = createClient(API_URL, ANON_KEY, { auth: { persistSession: false } });
    await api.auth.signInWithPassword({ email: `${n}@xtal.local`, password: PW });
    for (const [i, t] of tickers.entries()) {
      const r = await api.rpc('execute_trade_once', { p_request_id: randomUUID(), p_ticker_id: t, p_side: 'buy', p_amount: String(1000 + i * 100), p_min_out: null });
      if (r.error) throw new Error(`seed trade failed: ${r.error.message}`);
      await new Promise((ok) => setTimeout(ok, 2100));
    }
  }
  // v3 engine history on the same coins, with a mid-season state worth preserving
  const secret = `(select secret from xtal_private.engine_secret where season_id = ${seasonId})`;
  await c.query(`select sum(xtal_private.engine_step(${seasonId}, s, false, ${secret}, array[${tickers.join(',')}]::bigint[]))
                   from generate_series(1000, 3000) s`);
  const before = await snap(c);
  const poolsBefore = (await c.query(`select ticker_id::text t, cash::text cash, rot_net::text rot, rot_limit::text lim from public.pools order by 1`)).rows;
  console.log('before :', before.map((x) => x.split(':')[0]).join(', '));
  if ((await invariants(c)).length) throw new Error('invariants dirty before the upgrade');
  await closeAll();

  copyFileSync(migration, join(WORKDIR, 'supabase', 'migrations', basename(migration)));
  execFileSync('supabase', ['migration', 'up', '--workdir', WORKDIR], { stdio: 'ignore' });
  c = await connect();
  const after = await snap(c);
  const diff = before.filter((x, i) => x !== after[i]);
  if (diff.length || before.length !== after.length) throw new Error(`UPGRADE CHANGED DATA:\n before ${diff.join('\n        ')}\n after  ${after.filter((x, i) => x !== before[i]).join('\n        ')}`);
  console.log('after  : every pre-existing table and column identical');
  const poolsAfter = (await c.query(`select ticker_id::text t, cash::text cash, rot_net::text rot, rot_limit::text lim, rot_up_limit::text up, seed_cash::text seed from public.pools order by 1`)).rows;
  for (const [i, p] of poolsAfter.entries()) {
    if (p.cash !== poolsBefore[i].cash || p.rot !== poolsBefore[i].rot || p.lim !== poolsBefore[i].lim) throw new Error('pool changed');
    if (BigInt(p.up) * 10000n !== BigInt(p.seed) * 13000n) throw new Error(`rot_up_limit wrong: ${JSON.stringify(p)}`);
  }
  console.log('pools  : cash, rot_net, rot_limit unchanged; rot_up_limit = 130% of seed');
  const inv = await invariants(c);
  if (inv.length) throw new Error('invariants after upgrade: ' + JSON.stringify(inv));
  // the new engine runs on the upgraded, populated database: steps, a catch-up, a new season
  await c.query(`select sum(xtal_private.engine_step(${seasonId}, s, false, ${secret}, array[${tickers.join(',')}]::bigint[]))
                   from generate_series(4000, 5200) s`);
  await c.query(`select xtal_private.engine_catchup(${seasonId}, 9000, 3000, ${secret}, array[${tickers.join(',')}]::bigint[])`);
  const inv2 = await invariants(c);
  if (inv2.length) throw new Error('invariants after new-engine steps: ' + JSON.stringify(inv2));
  const moved = (await c.query(`select count(*)::int n from public.ledger where type = 'engine' and step_no >= 4000`)).rows[0].n;
  console.log(`engine : ${moved} new-engine moves on upgraded data, invariants clean`);
  // the real Sunday reset opens the next season: new pools must get both limits
  await c.query(`update public.seasons set starts_at = now() - interval '2 hours', ends_at = now() - interval '1 second' where status = 'open'`);
  await c.query('begin'); await c.query('set local role service_role');
  const reset = (await c.query(`select public.server_weekly_reset() r`)).rows[0].r;
  await c.query('commit');
  console.log('reset  :', reset.action);
  const fresh = (await c.query(`select count(*)::int n, bool_and(rot_up_limit * 10000 = seed_cash * 13000 and rot_limit * 10000 = seed_cash * 6500) ok
                                  from public.pools p join public.seasons s on s.id = p.season_id where s.status = 'open'`)).rows[0];
  if (!fresh.n || !fresh.ok) throw new Error('new season pools lack the asymmetric limits: ' + JSON.stringify(fresh));
  console.log(`season : next season opened with ${fresh.n} pools at -65% / +130%`);
  const inv3 = await invariants(c);
  if (inv3.length) throw new Error('invariants after the reset: ' + JSON.stringify(inv3));
  const up = await c.query(`select count(*)::int n from public.pools where rot_up_limit is null`);
  if (up.rows[0].n) throw new Error('pool without rot_up_limit');
  console.log('UPGRADE REHEARSAL PASSED');
  await closeAll();
}
main().catch((e) => { console.error(e); process.exit(1); });
