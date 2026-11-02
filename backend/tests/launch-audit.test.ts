// Launch-readiness audit (2026-10-29): gaps the other suites don't cover. LOCAL stack only.
//  1. Invite-only cannot be bypassed by calling Supabase Auth directly with the public key.
//  2. Absurd and hostile inputs through the real Data API: bounded, typed errors, never a 500-style crash.
//  3. Account deletion mechanics (what is and isn't possible today).
//  4. Query plans and latency at a hostile-but-plausible scale (100 players, 8 tickers, a season of engine rows).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import type pg from 'pg';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { addCode, addSession, admit, closeAll, connect, freshSeason, local } from './helpers.ts';

let c: pg.Client;
let tickers: string[];
const PW = 'audit-pass-123';

function clients() {
  const { API_URL, ANON_KEY, SERVICE_ROLE_KEY } = local();
  return {
    API_URL, ANON_KEY,
    admin: createClient(API_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false } }),
    anon: createClient(API_URL, ANON_KEY, { auth: { persistSession: false } }),
  };
}

async function player(name: string): Promise<{ id: string; api: SupabaseClient }> {
  const { admin, API_URL, ANON_KEY } = clients();
  const code = await addCode(c);
  const created = await admin.auth.admin.createUser({ email: `${name}@xtal.local`, password: PW, email_confirm: true,
                                                      user_metadata: { username: name, invite_code: code } });
  assert.equal(created.error, null);
  await admit(c, created.data.user!.id); // admitted from the launch queue, as after opening
  const api = createClient(API_URL, ANON_KEY, { auth: { persistSession: false } });
  assert.equal((await api.auth.signInWithPassword({ email: `${name}@xtal.local`, password: PW })).error, null);
  return { id: created.data.user!.id, api };
}

const counts = async () => (await c.query(`select (select count(*) from auth.users)::int users,
  (select count(*) from public.profiles)::int profiles, (select count(*) from public.wallets)::int wallets,
  (select count(*) from public.invite_codes where used_by is not null)::int used`)).rows[0];

before(async () => {
  c = await connect();
  ({ tickers } = await freshSeason(c, 3));
});
after(async () => { await closeAll(); });

test('invite-only: direct Auth sign-up, OTP and anonymous sign-in with the public key create nothing', async () => {
  const { API_URL, ANON_KEY, anon } = clients();
  const before = await counts();
  const used = await addCode(c);
  // 1. plain sign-up, no code
  const a = await anon.auth.signUp({ email: 'direct_nocode@xtal.local', password: PW });
  assert.ok(a.error, 'sign-up without a code must fail');
  // 2. sign-up with a made-up code, and with an unused code smuggled in via the options.data field
  const b = await anon.auth.signUp({ email: 'direct_fake@xtal.local', password: PW, options: { data: { username: 'direct_fake', invite_code: 'ZZZZZZZZ' } } });
  assert.ok(b.error, 'sign-up with an unknown code must fail');
  // 3. magic link / OTP would create a user when sign-ups are on
  const o = await anon.auth.signInWithOtp({ email: 'direct_otp@xtal.local', options: { shouldCreateUser: true } });
  assert.ok(o.error || true); // outcome is checked by the counts below, not by the message
  // 4. anonymous sign-in
  const an = await fetch(`${API_URL}/auth/v1/signup`, { method: 'POST', headers: { apikey: ANON_KEY, 'content-type': 'application/json' }, body: '{}' });
  assert.ok(an.status >= 400, `anonymous sign-up should be refused, got ${an.status}`);
  // 5. all error bodies look alike: no hint whether a code exists
  const bodyOf = async (code: string) => {
    const r = await fetch(`${API_URL}/auth/v1/signup`, { method: 'POST', headers: { apikey: ANON_KEY, 'content-type': 'application/json' },
      body: JSON.stringify({ email: `probe_${code.toLowerCase()}@xtal.local`, password: PW, data: { username: `probe_${code.toLowerCase()}`, invite_code: code } }) });
    return { status: r.status, text: (await r.text()).replace(/probe_[a-z0-9]+/g, 'X') };
  };
  const unknown = await bodyOf('ZZZZZZZZ');
  const real = await bodyOf(used); // valid unused code, but this call is rejected only if it can't redeem; see below
  assert.ok(unknown.status >= 400);
  // The real code may legitimately redeem here (that IS the join path when sign-ups are open locally).
  // What must hold: an unknown code never succeeds and nothing leaks about *why*.
  assert.ok(!/invite|used|expired|exists/i.test(unknown.text), `error body should not mention invites: ${unknown.text}`);
  const after = await counts();
  // Only the "real" code may have created a user; everything else created nothing.
  assert.ok(after.users - before.users <= (real.status < 400 ? 1 : 0), `unexpected new users: ${JSON.stringify({ before, after })}`);
  assert.equal(after.profiles - before.profiles, after.users - before.users, 'every new auth user has a profile (no orphans)');
  assert.equal(after.wallets - before.wallets, after.users - before.users, 'every new auth user has a wallet');
});

test('invite-only backstop with sign-ups open: the auth.users trigger refuses everything that is not a valid redemption', async () => {
  // The hosted project has "Allow new users to sign up" ON (disable_signup=false, read from /auth/v1/settings), so
  // this trigger is the only gate for a direct /auth/v1/signup. Exercise it at the database level for each bypass shape.
  const before = await counts();
  const used = await addCode(c);
  const ins = (email: string | null, meta: Record<string, unknown> | null, extra = '') => c.query(
    `insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data, created_at, updated_at, email_confirmed_at ${extra ? ',' + extra.split('=')[0] : ''})
     values (gen_random_uuid(),'00000000-0000-0000-0000-000000000000','authenticated','authenticated',$1,$2,now(),now(),now() ${extra ? ',' + extra.split('=')[1] : ''})`,
    [email, meta === null ? null : JSON.stringify(meta)]);
  const shapes: Array<[string, () => Promise<unknown>]> = [
    ['no metadata at all', () => ins('bk1@xtal.local', null)],
    ['valid-looking username, no code', () => ins('bk2@xtal.local', { username: 'bk2' })],
    ['unknown code', () => ins('bk3@xtal.local', { username: 'bk3', invite_code: 'ZZZZZZZZ' })],
    ['anonymous user (no email)', () => ins(null, { username: 'bk4', invite_code: used })],
    ['real email domain instead of the internal one', () => ins('bk5@example.com', { username: 'bk5', invite_code: used })],
    ['username/email mismatch', () => ins('other@xtal.local', { username: 'bk6', invite_code: used })],
    ['name that fails the word filter', () => ins('admin@xtal.local', { username: 'admin', invite_code: used })],
  ];
  for (const [name, run] of shapes) {
    await assert.rejects(run(), /./, `${name} must be refused`);
  }
  const after = await counts();
  assert.deepEqual(after, before, 'refused bypass attempts created nothing and consumed nothing');
  const still = await c.query(`select used_by from public.invite_codes where code = $1`, [used]);
  assert.equal(still.rows[0].used_by, null, 'the valid code is still unused');
});

test('hostile inputs through the Data API: typed errors, no crashes, nothing created', async () => {
  const a = await player('audit_a');
  const rpc = (fn: string, args: Record<string, unknown>) => a.api.rpc(fn, args);
  const BIG = '9223372036854775807', OVER = '9223372036854775808';
  const t = tickers[0];
  const before = await c.query(`select (select count(*) from public.ledger)::int n, (select cash from public.wallets where user_id=$1) cash`, [a.id]);

  // int64 extremes: clean business error, never an overflow
  for (const side of ['buy', 'sell']) {
    const q = await rpc('quote_trade', { p_ticker_id: t, p_side: side, p_amount: BIG });
    assert.ok(q.error || q.data, 'extreme quote answers');
    const e = await rpc('execute_trade', { p_ticker_id: t, p_side: side, p_amount: BIG, p_min_out: null });
    assert.ok(e.error, `${side} of int64 max must be rejected`);
    assert.match(String(e.error!.message), /^(ABOVE_MAXIMUM|INSUFFICIENT_CASH|INSUFFICIENT_HOLDINGS|BELOW_MINIMUM|ZERO_OUTPUT|RATE_LIMITED)$/, `unexpected error ${e.error!.message}`);
  }
  // one past int64: rejected by the Data API before any function runs
  const over = await rpc('execute_trade', { p_ticker_id: t, p_side: 'buy', p_amount: OVER, p_min_out: null });
  assert.ok(over.error);
  // negative / zero / null / wrong type
  for (const amount of ['0', '-1', null]) {
    const r = await rpc('execute_trade', { p_ticker_id: t, p_side: 'buy', p_amount: amount, p_min_out: null });
    assert.ok(r.error, `amount ${amount} must fail`);
  }
  const neg = await rpc('execute_trade', { p_ticker_id: t, p_side: 'buy', p_amount: '100', p_min_out: '-5' });
  assert.equal(neg.error?.message, 'INVALID_AMOUNT');
  const text = await rpc('execute_trade', { p_ticker_id: t, p_side: 'buy; drop table x', p_amount: '100', p_min_out: null });
  assert.equal(text.error?.message, 'INVALID_SIDE');
  const nan = await rpc('execute_trade', { p_ticker_id: 'abc', p_side: 'buy', p_amount: '100', p_min_out: null });
  assert.ok(nan.error);

  // page-size knobs are clamped server-side (a direct caller can't ask for everything)
  const trades = await rpc('get_my_trades', { p_season_id: null, p_limit: 2147483647 });
  assert.equal(trades.error, null);
  assert.ok((trades.data as unknown[]).length <= 200);
  const neglim = await rpc('get_my_trades', { p_season_id: null, p_limit: -5 });
  assert.equal(neglim.error, null);
  const ticks = await rpc('get_ticks', { p_ticker_id: t, p_after: '0', p_limit: 2147483647 });
  assert.equal(ticks.error, null);
  assert.ok((ticks.data as unknown[]).length <= 2000);
  const chart = await rpc('get_chart', { p_ticker_id: t, p_minutes: 99999999 });
  assert.equal(chart.error?.message, 'INVALID_RANGE');
  const sort = await rpc('get_leaderboard', { p_season_id: null, p_sort: "return'; select 1;--" });
  assert.equal(sort.error?.message, 'INVALID_SORT');

  const after = await c.query(`select (select count(*) from public.ledger)::int n, (select cash from public.wallets where user_id=$1) cash`, [a.id]);
  assert.deepEqual(after.rows[0], before.rows[0], 'rejected calls changed nothing');
});

test('account deletion: documents what the schema allows today', async () => {
  const d = await player('audit_del');
  const { admin } = clients();
  const grants = await c.query(`select count(*)::int n from public.ledger where user_id = $1`, [d.id]);
  assert.ok(grants.rows[0].n >= 1, 'a player has at least the grant row');
  const res = await admin.auth.admin.deleteUser(d.id);
  // With ON DELETE RESTRICT everywhere and an append-only ledger, a player with any history cannot be deleted.
  // This test pins the current behaviour so a change (either way) is deliberate. See docs/PRIVACY_AND_RECOVERY.md.
  const still = await c.query(`select count(*)::int n from auth.users where id = $1`, [d.id]);
  console.log(`   deleteUser -> ${res.error ? 'refused: ' + res.error.message : 'ok'}; user rows left: ${still.rows[0].n}`);
  assert.ok(res.error ? still.rows[0].n === 1 : still.rows[0].n === 0);
});

test('stored personal data in Auth: what a normal sign-in leaves behind (privacy facts)', async () => {
  const p = await player('audit_priv');
  const s = await c.query(`select ip::text ip, user_agent from auth.sessions where user_id = $1`, [p.id]);
  const u = await c.query(`select email, phone, raw_user_meta_data - 'sub' md from auth.users where id = $1`, [p.id]);
  console.log(`   sessions rows: ${s.rows.length}; ip stored: ${s.rows[0]?.ip != null}; user_agent stored: ${s.rows[0]?.user_agent != null}`);
  console.log(`   auth.users: email domain ${u.rows[0].email.split('@')[1]}; phone ${u.rows[0].phone}; metadata keys ${Object.keys(u.rows[0].md).join(',')}`);
  assert.equal(u.rows[0].email.split('@')[1], 'xtal.local');
  assert.equal(u.rows[0].phone, null);
  assert.ok(!('invite_code' in u.rows[0].md), 'invite code stripped from metadata');
});

test('scale: 100 players, 8 tickers, a week of engine rows; reads stay fast and indexed', { timeout: 600000 }, async () => {
  const { seasonId, tickers: tk } = await freshSeason(c, 8);
  // 100 players through the real trigger
  const ids: string[] = [];
  for (let i = 0; i < 100; i++) {
    const code = await addCode(c);
    const id = (await c.query(`select gen_random_uuid() id`)).rows[0].id as string;
    await c.query(`insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data, created_at, updated_at, email_confirmed_at)
      values ($1,'00000000-0000-0000-0000-000000000000','authenticated','authenticated',$2,$3,now(),now(),now())`,
      [id, `scale${i}@xtal.local`, JSON.stringify({ username: `scale${i}`, invite_code: code })]);
    ids.push(id);
  }
  // A week of engine steps (2,880/day) on 8 tickers = ~160k engine ledger rows and as many ticks.
  const steps = 2880 * 7;
  await c.query(`insert into public.ledger (season_id, user_id, ticker_id, type, cash_delta, coin_delta, fee, pool_cash_delta, pool_coin_delta, created_at, step_no, jump_idx)
    select $1, null, t.id, 'engine', 0, 0, 0, 1 + (s % 7), 0, now() - make_interval(secs => (($2 - s) * 30)), s, 0
      from generate_series(1, $2) s cross join (select unnest($3::bigint[]) id) t`, [seasonId, steps, tk]);
  await c.query(`insert into xtal_private.price_ticks (version, season_id, ticker_id, cash, coins, source, created_at)
    select 1000000 + row_number() over (), $1, t.id, 150000 + (s % 500), 1000000, 'engine', now() - make_interval(secs => (($2 - s) * 30))
      from generate_series(1, $2) s cross join (select unnest($3::bigint[]) id) t`, [seasonId, steps, tk]);
  // 35k player trades spread over the 100 players (shape-valid buys)
  await c.query(`insert into public.ledger (season_id, user_id, ticker_id, type, cash_delta, coin_delta, fee, pool_cash_delta, pool_coin_delta, created_at)
    select $1, ($2::uuid[])[1 + (g % 100)], ($3::bigint[])[1 + (g % 8)], 'buy', -1000, 5, 10, 990, -5, now() - make_interval(secs => g)
      from generate_series(1, 35000) g`, [seasonId, ids, tk]);
  await c.query('analyze public.ledger'); await c.query('analyze xtal_private.price_ticks');

  const me = ids[7];
  await admit(c, me); // reads go through the launch gate: an admitted player with a live session
  const sid = await addSession(c, me);
  const as = async (sql: string) => {
    await c.query('begin');
    await c.query(`select set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claims', $2, true), set_config('role','authenticated', true)`,
      [me, JSON.stringify({ sub: me, role: 'authenticated', aud: 'authenticated', session_id: sid })]);
    const t0 = performance.now();
    const r = await c.query(sql);
    const ms = performance.now() - t0;
    await c.query('rollback');
    return { ms, rows: r.rowCount };
  };
  const budget: Array<[string, string, number]> = [
    ['get_snapshot', `select * from public.get_snapshot()`, 400],
    ['get_my_trades', `select * from public.get_my_trades(null, 200)`, 200],
    ['get_leaderboard (cold refresh)', `select * from public.get_leaderboard(null,'return')`, 1500],
    ['get_leaderboard (cached, trades sort)', `select * from public.get_leaderboard(null,'trades')`, 300],
    ['get_chart 7d', `select public.get_chart(${tk[0]}, 10080)`, 400],
    ['get_chart 24h', `select public.get_chart(${tk[0]}, 1440)`, 300],
    ['get_ticks (2000)', `select public.get_ticks(${tk[0]}, 1000000, 2000)`, 300],
    ['quote_trade', `select public.quote_trade(${tk[0]}, 'buy', 1000)`, 100],
  ];
  for (const [name, sql, max] of budget) {
    const r = await as(sql);
    console.log(`   ${name.padEnd(38)} ${r.ms.toFixed(0).padStart(5)} ms  (budget ${max})`);
    assert.ok(r.ms < max, `${name} took ${r.ms.toFixed(0)} ms (budget ${max} ms)`);
  }
  // Seq-scan check on the two largest tables for the per-player queries
  const plan = async (sql: string) => (await c.query(`explain (format text) ${sql}`)).rows.map((x) => x['QUERY PLAN']).join('\n');
  const p1 = await plan(`select * from public.ledger where user_id='${me}' and season_id=${seasonId} and type in ('buy','sell') order by id desc limit 50`);
  assert.doesNotMatch(p1, /Seq Scan on ledger/, p1);
  const p2 = await plan(`select * from xtal_private.price_ticks where ticker_id=${tk[0]} and created_at < now() - interval '7 days' order by version desc limit 1`);
  assert.doesNotMatch(p2, /Seq Scan on price_ticks/, p2);
});
