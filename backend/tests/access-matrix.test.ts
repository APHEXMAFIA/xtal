// Authorization matrix through the real Data API (PostgREST + Supabase Auth), as the app's routes use it:
// two synthetic players with real sessions, an anonymous client, and forged / expired / missing tokens.
// Every denied write is followed by a checksum of all XTAL tables, so "no error but nothing happened" and
// "error" are both verified as "nothing changed". LOCAL stack only (helpers.local refuses anything else).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { addCode, admit, closeAll, connect, freshSeason, local } from './helpers.ts';

let c: pg.Client;
let tickers: string[];
let A: { id: string; api: SupabaseClient }, B: { id: string; api: SupabaseClient };
let anon: SupabaseClient;
const TABLES = ['config', 'profiles', 'invite_codes', 'seasons', 'tickers', 'pools', 'wallets', 'holdings', 'ledger', 'leaderboard_history'];
const PW = 'matrix-pass-123';

async function player(name: string): Promise<{ id: string; api: SupabaseClient }> {
  const { API_URL, ANON_KEY, SERVICE_ROLE_KEY } = local();
  const admin = createClient(API_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false } });
  const code = await addCode(c);
  const created = await admin.auth.admin.createUser({ email: `${name}@xtal.local`, password: PW, email_confirm: true,
                                                      user_metadata: { username: name, invite_code: code } });
  assert.equal(created.error, null);
  await admit(c, created.data.user!.id); // admitted from the launch queue, as after opening
  const api = createClient(API_URL, ANON_KEY, { auth: { persistSession: false } });
  assert.equal((await api.auth.signInWithPassword({ email: `${name}@xtal.local`, password: PW })).error, null);
  return { id: created.data.user!.id, api };
}
// Fingerprint of every XTAL table (row data), to prove denied operations changed nothing.
const checksum = async () => (await c.query(`select md5(string_agg(t || ':' || h, ',' order by t)) s from (
  select 'config' t, md5(coalesce(string_agg(x::text, '|' order by x::text), '')) h from public.config x union all
  select 'profiles', md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from public.profiles x union all
  select 'invite_codes', md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from public.invite_codes x union all
  select 'seasons', md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from public.seasons x union all
  select 'tickers', md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from public.tickers x union all
  select 'pools', md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from public.pools x union all
  select 'wallets', md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from public.wallets x union all
  select 'holdings', md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from public.holdings x union all
  select 'ledger', md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from public.ledger x union all
  select 'leaderboard_history', md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from public.leaderboard_history x) y`)).rows[0].s;
// A JWT signed with the local stack's secret but already expired (proves expiry is enforced, not just signature).
function expiredJwt(sub: string) {
  const secret = (local() as unknown as { JWT_SECRET: string }).JWT_SECRET;
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const body = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub, role: 'authenticated', aud: 'authenticated', exp: Math.floor(Date.now() / 1000) - 60 })}`;
  return `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`;
}
const withToken = (token: string) => {
  const { API_URL, ANON_KEY } = local();
  return createClient(API_URL, ANON_KEY, { auth: { persistSession: false }, global: { headers: { Authorization: `Bearer ${token}` } } });
};

before(async () => {
  c = await connect();
  ({ tickers } = await freshSeason(c, 3));
  A = await player('matrix_a');
  B = await player('matrix_b');
  const { API_URL, ANON_KEY } = local();
  anon = createClient(API_URL, ANON_KEY, { auth: { persistSession: false } });
  // Give both players history: a trade each (through the API, as themselves).
  assert.equal((await A.api.rpc('execute_trade', { p_ticker_id: tickers[0], p_side: 'buy', p_amount: '1000' })).error, null);
  assert.equal((await B.api.rpc('execute_trade', { p_ticker_id: tickers[1], p_side: 'buy', p_amount: '700' })).error, null);
});
after(closeAll);

test('anonymous: no table rows, no player/server/admin functions, no invite access', async () => {
  for (const t of TABLES) {
    const r = await anon.from(t).select('*').limit(5);
    assert.ok(r.error || (r.data ?? []).length === 0, `anon read ${t}`);
    assert.ok(r.error, `anon gets an error (not just empty) for ${t}: privileges, not only RLS`);
  }
  for (const [fn, args] of [['get_snapshot', {}], ['get_market', { p_since: null }], ['execute_trade', { p_ticker_id: tickers[0], p_side: 'buy', p_amount: '500' }],
                            ['get_profile', {}], ['server_join_attempt', { p_ip_hash: 'a'.repeat(64) }], ['server_weekly_reset', {}],
                            ['server_record_browser', { p_browser_hash: 'a'.repeat(64), p_user_id: A.id }]] as const) {
    assert.ok((await anon.rpc(fn, args as any)).error, `anon rpc ${fn}`);
  }
  assert.ok((await anon.schema('xtal_private' as any).rpc('admin_status' as any)).error, 'private schema not exposed');
});

test('anonymous: every write is refused and changes nothing (insert, update, delete, upsert, bulk)', async () => {
  const before = await checksum();
  const tries = [
    anon.from('invite_codes').insert({ code: 'ZZZZZZZZ', batch: 'x' }),
    anon.from('invite_codes').update({ used_at: new Date().toISOString() }).neq('code', ''),
    anon.from('wallets').update({ cash: 1 }).neq('cash', -1),
    anon.from('ledger').delete().neq('id', -1),
    anon.from('profiles').upsert({ user_id: A.id, username: 'hijack', display_name: 'hijack' }),
  ];
  for (const r of await Promise.all(tries)) assert.ok(r.error, 'anon write must error');
  assert.equal(await checksum(), before);
});

test('player A reads exactly their own private rows; nothing of player B, even with filters on B\'s id', async () => {
  for (const [p, other] of [[A, B], [B, A]] as const) {           // run both ways to avoid fixture-specific luck
    const wallets = await p.api.from('wallets').select('user_id, cash');
    assert.deepEqual(wallets.data?.map((w) => w.user_id), [p.id]);
    assert.deepEqual((await p.api.from('wallets').select('cash').eq('user_id', other.id)).data, []);
    assert.deepEqual((await p.api.from('holdings').select('user_id').eq('user_id', other.id)).data, []);
    assert.deepEqual([...new Set((await p.api.from('holdings').select('user_id')).data?.map((h) => h.user_id))], [p.id]);
    const ledger = await p.api.from('ledger').select('user_id, type');
    assert.ok(ledger.data!.length >= 2 && ledger.data!.every((l) => l.user_id === p.id), 'own ledger rows only');
    assert.deepEqual((await p.api.from('ledger').select('id').eq('user_id', other.id)).data, []);
    assert.deepEqual((await p.api.from('ledger').select('id').is('user_id', null)).data, [], 'no seed/engine rows');
    // trade history function: own receipts only
    const trades = await p.api.rpc('get_my_trades', { p_season_id: null, p_limit: 50 });
    assert.equal(trades.error, null);
    assert.equal(trades.data.length, 1);
  }
});

test('players cannot read config, pools (engine state), invites or any profile directly; functions give the safe projections', async () => {
  for (const t of ['config', 'pools', 'invite_codes', 'profiles']) {
    const r = await A.api.from(t).select('*').limit(1);
    assert.match(r.error?.message ?? '', /permission denied/, t);
  }
  for (const col of ['rot_net', 'ema_fast']) {
    assert.ok((await A.api.from('pools').select(col)).error, `pools.${col} not readable`);
  }
  const profile = await A.api.rpc('get_profile');
  assert.equal(profile.data.username, 'matrix_a');
  assert.equal(JSON.stringify(profile.data).includes('suspended'), false);
  assert.equal(JSON.stringify(profile.data).includes('xtal.local'), false);
  const board = await A.api.rpc('get_leaderboard', { p_season_id: null });
  assert.equal(board.error, null);
  for (const row of board.data) assert.deepEqual(Object.keys(row).sort(), ['is_you', 'pct_return_bps', 'rank', 'trades', 'username']);
  const snap = await A.api.rpc('get_snapshot');
  assert.equal(snap.data.player.username, 'matrix_a');
  assert.equal(JSON.stringify(snap.data).includes(B.id), false, 'no other player ids');
  const market = await A.api.rpc('get_market', { p_since: null });
  assert.equal(JSON.stringify(market.data).includes('rot_net'), false);
  assert.equal(JSON.stringify(market.data).includes('ema'), false);
  assert.equal((await A.api.from('seasons').select('id')).data!.length, 1);
  assert.equal((await A.api.from('tickers').select('id')).data!.length, 3);
});

test('players cannot write any table, change identity fields, or bulk-modify, for themselves or the other player', async () => {
  const before = await checksum();
  const tries = [
    A.api.from('wallets').update({ cash: 99999999 }).eq('user_id', A.id),
    A.api.from('wallets').update({ cash: 0 }).eq('user_id', B.id),
    A.api.from('wallets').upsert({ user_id: A.id, season_id: 1, cash: 99999999, start_cash: 99999999 }),
    A.api.from('holdings').insert({ user_id: A.id, ticker_id: tickers[2], coins: 999999 }),
    A.api.from('ledger').insert({ season_id: 1, user_id: A.id, type: 'grant', cash_delta: 999999, coin_delta: 0, fee: 0, pool_cash_delta: 0, pool_coin_delta: 0 }),
    A.api.from('ledger').delete().eq('user_id', A.id),
    A.api.from('pools').update({ cash: 1 }).neq('cash', -1),
    A.api.from('profiles').update({ user_id: B.id }).eq('user_id', A.id),
    A.api.from('profiles').update({ username: 'admin' }).eq('user_id', A.id),
    A.api.from('profiles').update({ suspended_at: null }).eq('user_id', A.id),
    A.api.from('seasons').update({ status: 'closed' }).neq('id', -1),
    A.api.from('tickers').update({ approved: false }).neq('id', -1),
    A.api.from('invite_codes').insert({ code: 'YYYYYYYY', batch: 'x' }),
    A.api.from('config').update({ value: 1 }).eq('key', 'TRADING_HALTED'),
    A.api.from('leaderboard_history').insert({ season_id: 1, user_id: A.id, pct_return_bps: 999999, rank: 1 }),
  ];
  for (const r of await Promise.all(tries)) assert.ok(r.error, `write must error: ${JSON.stringify(r.error ?? r.data)}`);
  assert.equal(await checksum(), before);
});

test('trades only as yourself; no admin, server or engine functions; identity cannot be passed in', async () => {
  const bBefore = (await c.query('select cash::text from public.wallets where user_id = $1', [B.id])).rows[0].cash;
  const aBefore = (await c.query('select cash::text from public.wallets where user_id = $1', [A.id])).rows[0].cash;
  const ok = await A.api.rpc('execute_trade', { p_ticker_id: tickers[2], p_side: 'buy', p_amount: '500' });
  assert.equal(ok.error, null);
  assert.equal((await c.query('select cash::text from public.wallets where user_id = $1', [A.id])).rows[0].cash, String(BigInt(aBefore) - 500n));
  assert.equal((await c.query('select cash::text from public.wallets where user_id = $1', [B.id])).rows[0].cash, bBefore, 'B untouched');
  // There is no user parameter to spoof: an extra argument doesn't match any function.
  const spoof = await A.api.rpc('execute_trade', { p_ticker_id: tickers[2], p_side: 'buy', p_amount: '500', p_user_id: B.id } as any);
  assert.ok(spoof.error);
  const before = await checksum();
  for (const fn of ['server_weekly_reset', 'server_invariant_check', 'server_join_attempt', 'server_record_browser']) {
    const r = await A.api.rpc(fn, fn === 'server_join_attempt' ? { p_ip_hash: 'a'.repeat(64) }
                                   : fn === 'server_record_browser' ? { p_browser_hash: 'a'.repeat(64), p_user_id: A.id } : {});
    assert.ok(r.error, fn);
  }
  for (const fn of ['admin_status', 'admin_engine_set', 'advance_market', 'weekly_reset', 'admin_schedule_jobs', 'grant_wallet']) {
    assert.ok((await A.api.schema('xtal_private' as any).rpc(fn as any, {} as any)).error, `xtal_private.${fn}`);
    assert.ok((await A.api.rpc(fn as any, {} as any)).error, `public.${fn} does not exist`);
  }
  assert.equal(await checksum(), before);
});

test('sessions: forged, expired and unknown-user tokens are refused', async () => {
  const forged = withToken(`${Buffer.from('{"alg":"HS256"}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: A.id, role: 'authenticated' })).toString('base64url')}.bad`);
  const expired = withToken(expiredJwt(A.id));
  for (const [label, client] of [['forged', forged], ['expired', expired]] as const) {
    const w = await client.from('wallets').select('cash');
    assert.ok(w.error, `${label} table read`);
    assert.ok((await client.rpc('get_snapshot')).error, `${label} rpc`);
    assert.ok((await client.rpc('execute_trade', { p_ticker_id: tickers[0], p_side: 'buy', p_amount: '500' })).error, `${label} trade`);
  }
  // A token for a user id that doesn't exist (properly signed): no rows, and functions refuse (not a player).
  const ghost = withToken((() => {
    const secret = (local() as unknown as { JWT_SECRET: string }).JWT_SECRET;
    const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const body = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: randomUUID(), role: 'authenticated', aud: 'authenticated', exp: Math.floor(Date.now() / 1000) + 600 })}`;
    return `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`;
  })());
  assert.deepEqual((await ghost.from('wallets').select('cash')).data, []);
  // No account or no live session: the launch gate refuses before any player check.
  assert.match((await ghost.rpc('get_snapshot')).error?.message ?? '', /SEASON_CLOSED/);
  assert.match((await ghost.rpc('execute_trade', { p_ticker_id: tickers[0], p_side: 'buy', p_amount: '500' })).error?.message ?? '', /SEASON_CLOSED/);
});

test('Realtime and Storage expose nothing: no published tables, no buckets or storage policies', async () => {
  assert.equal((await c.query(`select count(*)::int n from pg_publication_tables where pubname = 'supabase_realtime'`)).rows[0].n, 0);
  const storage = (await c.query(`select to_regclass('storage.buckets') is not null installed`)).rows[0].installed;
  if (storage) assert.equal((await c.query(`select count(*)::int n from storage.buckets`)).rows[0].n, 0);
});

test('privileges match the access matrix exactly (catalog check)', async () => {
  const r = (await c.query(`
    select c.relname t,
           has_table_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') anon_any,
           has_table_privilege('authenticated', c.oid, 'SELECT') auth_select,
           has_table_privilege('authenticated', c.oid, 'INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') auth_write,
           has_table_privilege('service_role', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE') svc_any, c.relrowsecurity rls
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind = 'r' order by 1`)).rows;
  const readable = ['holdings', 'leaderboard_history', 'ledger', 'seasons', 'tickers', 'wallets'];
  for (const row of r) {
    assert.equal(row.rls, true, row.t);
    assert.equal(row.anon_any, false, row.t);
    assert.equal(row.auth_write, false, row.t);
    assert.equal(row.svc_any, false, row.t);
    assert.equal(row.auth_select, readable.includes(row.t), row.t);
  }
  const fns = (await c.query(`select p.proname, has_function_privilege('anon', p.oid, 'EXECUTE') anon,
                                     has_function_privilege('authenticated', p.oid, 'EXECUTE') auth,
                                     has_function_privilege('service_role', p.oid, 'EXECUTE') svc, p.prosecdef secdef,
                                     coalesce(array_to_string(p.proconfig, ','), '') like '%search_path=%' pinned
                                from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                               where n.nspname = 'public' and p.prorettype <> 'event_trigger'::regtype`)).rows;
  for (const f of fns) {
    assert.equal(f.anon, false, f.proname);
    assert.equal(f.auth, !f.proname.startsWith('server_'), `${f.proname} authenticated`);
    assert.equal(f.svc, f.proname.startsWith('server_'), `${f.proname} service_role`);
    if (f.secdef) assert.equal(f.pinned, true, `${f.proname} search_path`);
  }
  const usage = (await c.query(`select has_schema_privilege('anon', 'xtal_private', 'USAGE') a, has_schema_privilege('authenticated', 'xtal_private', 'USAGE') b,
                                       has_schema_privilege('service_role', 'xtal_private', 'USAGE') s`)).rows[0];
  assert.deepEqual(usage, { a: false, b: false, s: false });
});
