// Trade request identity: execute_trade_once / resolve_trade_request through the real Data API with real Auth sessions,
// and (when XTAL_APP_URL is set) through the real /trade and /trade/resolve routes. LOCAL disposable stack only.
// Proves: one order executes once however often and however concurrently it is sent; a lost response is settled by
// the same id; "not executed" is final; ids are per player; rejections leave nothing behind; erasure still works.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { addCode, admit, closeAll, connect, freshSeason, invariants, local } from './helpers.ts';

const APP = process.env.XTAL_APP_URL ?? '';
const skipHttp = APP ? false : 'set XTAL_APP_URL to the local app to run route tests';
if (APP && !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(APP)) throw new Error('XTAL_APP_URL must be a local address');

let c: pg.Client;
let tickers: string[];
const PW = 'identity-pass-123';
type P = { id: string; name: string; api: SupabaseClient };

before(async () => { c = await connect(); });
after(closeAll);

async function player(name: string, admitted = true): Promise<P> {
  const { API_URL, ANON_KEY, SERVICE_ROLE_KEY } = local();
  const admin = createClient(API_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false } });
  const made = await admin.auth.admin.createUser({ email: `${name}@xtal.local`, password: PW, email_confirm: true,
                                                   user_metadata: { username: name, invite_code: await addCode(c) } });
  assert.equal(made.error, null);
  if (admitted) await admit(c, made.data.user!.id);
  const api = createClient(API_URL, ANON_KEY, { auth: { persistSession: false } });
  assert.equal((await api.auth.signInWithPassword({ email: `${name}@xtal.local`, password: PW })).error, null);
  return { id: made.data.user!.id, name, api };
}
const once = (p: P, id: string, t: string, side: string, amount: string, minOut: string | null = null) =>
  p.api.rpc('execute_trade_once', { p_request_id: id, p_ticker_id: t, p_side: side, p_amount: amount, p_min_out: minOut });
const resolve = (p: P, id: string) => p.api.rpc('resolve_trade_request', { p_request_id: id });
// Everything a trade could change for one player and one coin, plus how many request rows exist.
const state = async (uid: string, t: string) => (await c.query(`select
  (select cash::text from public.wallets w join public.seasons s on s.id = w.season_id and s.status = 'open' where w.user_id = $1) cash,
  (select coalesce(sum(coins), 0)::text from public.holdings where user_id = $1 and ticker_id = $2) coins,
  (select count(*)::int from public.ledger where user_id = $1 and type in ('buy','sell')) trades,
  (select cash::text || '/' || coins::text from public.pools where ticker_id = $2) pool,
  (select count(*)::int from xtal_private.trade_requests where user_id = $1) requests`, [uid, t])).rows[0];

test('first use executes once and stores the receipt; the same id and intent replays it without trading', async () => {
  ({ tickers } = await freshSeason(c, 3));
  const a = await player('ident_a');
  const id = randomUUID();
  const first = await once(a, id, tickers[0], 'buy', '1000');
  assert.equal(first.error, null);
  assert.equal(first.data.replayed, false);
  const after1 = await state(a.id, tickers[0]);
  assert.equal(after1.trades, 1);
  assert.equal(after1.requests, 1);
  const stored = (await c.query(`select receipt_id::text r, status from xtal_private.trade_requests where request_id = $1`, [id])).rows[0];
  assert.deepEqual(stored, { r: first.data.execution.receipt_id, status: 'executed' });
  // The same order again, and again: the stored receipt, byte for byte, and nothing else moves.
  for (let i = 0; i < 3; i++) {
    const again = await once(a, id, tickers[0], 'buy', '1000');
    assert.equal(again.error, null);
    assert.equal(again.data.replayed, true);
    assert.deepEqual(again.data.execution, first.data.execution);
  }
  assert.deepEqual(await state(a.id, tickers[0]), after1);
  assert.deepEqual(await invariants(c), []);
});

test('same id with a different intent is refused and changes nothing', async () => {
  ({ tickers } = await freshSeason(c, 3));
  const a = await player('ident_reuse');
  const id = randomUUID();
  assert.equal((await once(a, id, tickers[0], 'buy', '1000', '1')).error, null);
  const before = await state(a.id, tickers[0]);
  for (const [t, side, amount, minOut] of [[tickers[1], 'buy', '1000', '1'], [tickers[0], 'sell', '1000', '1'],
                                           [tickers[0], 'buy', '1001', '1'], [tickers[0], 'buy', '1000', null], [tickers[0], 'buy', '1000', '2']] as const) {
    const r = await once(a, id, t, side, amount, minOut);
    assert.match(r.error?.message ?? '', /REQUEST_ID_REUSED/, `${t} ${side} ${amount} ${minOut}`);
  }
  assert.deepEqual(await state(a.id, tickers[0]), before);
});

test('a rejected order leaves no record, so the same id can be sent again', async () => {
  ({ tickers } = await freshSeason(c, 3));
  const a = await player('ident_reject');
  const id = randomUUID();
  const bad = await once(a, id, tickers[0], 'buy', '99999999');
  assert.match(bad.error?.message ?? '', /ABOVE_MAXIMUM/);
  assert.equal((await state(a.id, tickers[0])).requests, 0, 'the rejection rolled back with its record');
  const slip = await once(a, id, tickers[0], 'buy', '1000', '999999999999');
  assert.match(slip.error?.message ?? '', /SLIPPAGE/);
  assert.equal((await state(a.id, tickers[0])).requests, 0);
  const good = await once(a, id, tickers[0], 'buy', '1000');
  assert.equal(good.error, null);
  assert.equal(good.data.replayed, false);
  assert.equal((await state(a.id, tickers[0])).trades, 1);
});

test('resolve: executed orders report their receipt; unknown ones are abandoned for good', async () => {
  ({ tickers } = await freshSeason(c, 3));
  const a = await player('ident_resolve');
  const done = randomUUID(), lost = randomUUID();
  const ex = await once(a, done, tickers[0], 'buy', '1000');
  const r1 = await resolve(a, done);
  assert.equal(r1.error, null);
  assert.deepEqual(r1.data, { status: 'executed', execution: ex.data.execution });
  const before = await state(a.id, tickers[0]);
  // Never executed: resolve says so and seals the id.
  const r2 = await resolve(a, lost);
  assert.deepEqual(r2.data, { status: 'not_executed' });
  assert.deepEqual((await resolve(a, lost)).data, { status: 'not_executed' }, 'stable on repeat');
  // A late copy of that order can no longer execute.
  const late = await once(a, lost, tickers[0], 'buy', '1000');
  assert.match(late.error?.message ?? '', /REQUEST_ABANDONED/);
  const after1 = await state(a.id, tickers[0]);
  assert.deepEqual({ ...after1, requests: before.requests + 1 }, after1);
  assert.equal(after1.trades, before.trades);
  assert.equal(after1.cash, before.cash);
  // The abandoned id never replays as an execution, and the executed id is untouched by the abandon.
  assert.deepEqual((await resolve(a, done)).data.status, 'executed');
});

test('ten identical orders sent at once: exactly one executes, the rest replay it', async () => {
  ({ tickers } = await freshSeason(c, 3));
  const a = await player('ident_race');
  const id = randomUUID();
  const rs = await Promise.all(Array.from({ length: 10 }, () => once(a, id, tickers[0], 'buy', '1000')));
  assert.ok(rs.every((r) => r.error === null), JSON.stringify(rs.map((r) => r.error?.message)));
  assert.equal(rs.filter((r) => r.data.replayed === false).length, 1);
  assert.equal(new Set(rs.map((r) => r.data.execution.receipt_id)).size, 1);
  const s = await state(a.id, tickers[0]);
  assert.equal(s.trades, 1);
  assert.equal(s.cash, '9000');
  assert.deepEqual(await invariants(c), []);
});

test('execute racing resolve: the answer always matches what happened', async () => {
  ({ tickers } = await freshSeason(c, 3));
  const a = await player('ident_ex_res');
  const ids = Array.from({ length: 12 }, () => randomUUID());
  const out = await Promise.all(ids.map(async (id) => {
    const [ex, rs] = await Promise.all([once(a, id, tickers[0], 'buy', '200'), resolve(a, id)]);
    return { id, ex, rs };
  }));
  let executed = 0;
  for (const { id, ex, rs } of out) {
    assert.equal(rs.error, null);
    if (rs.data.status === 'executed') {
      executed++;
      assert.equal(ex.error, null, 'resolve saw an execution, so the order must have succeeded');
      assert.deepEqual(rs.data.execution, ex.data.execution);
    } else {
      assert.match(ex.error?.message ?? '', /REQUEST_ABANDONED/, 'resolve sealed it, so the order cannot have executed');
    }
    const row = (await c.query(`select status from xtal_private.trade_requests where request_id = $1`, [id])).rows[0];
    assert.equal(row.status, rs.data.status === 'executed' ? 'executed' : 'abandoned');
  }
  assert.equal((await state(a.id, tickers[0])).trades, executed, 'ledger rows equal answers that said executed');
  assert.deepEqual(await invariants(c), []);
});

test('ids belong to one player: another player cannot read, replay or seal them', async () => {
  ({ tickers } = await freshSeason(c, 3));
  const a = await player('ident_own_a');
  const b = await player('ident_own_b');
  const id = randomUUID();
  const ex = await once(a, id, tickers[0], 'buy', '1000');
  assert.equal(ex.error, null);
  // B using A's id is a brand-new identity for B: it executes B's own trade, never A's receipt.
  const bx = await once(b, id, tickers[0], 'buy', '700');
  assert.equal(bx.error, null);
  assert.equal(bx.data.replayed, false);
  assert.notEqual(bx.data.execution.receipt_id, ex.data.execution.receipt_id);
  // B resolving an id it never used learns nothing about A and does not disturb A's record.
  const other = randomUUID();
  assert.deepEqual((await resolve(b, other)).data, { status: 'not_executed' });
  assert.deepEqual((await resolve(a, id)).data, { status: 'executed', execution: ex.data.execution });
  // The table is not reachable from the Data API at all.
  const direct = await a.api.schema('xtal_private' as any).from('trade_requests' as any).select('*');
  assert.ok(direct.error);
  const pub = await a.api.from('trade_requests' as any).select('*');
  assert.ok(pub.error);
});

test('gate and permissions: waiting players and anonymous callers cannot use either function', async () => {
  ({ tickers } = await freshSeason(c, 3));
  const waiting = await player('ident_wait', false);
  const id = randomUUID();
  assert.match((await once(waiting, id, tickers[0], 'buy', '1000')).error?.message ?? '', /SEASON_CLOSED/);
  assert.match((await resolve(waiting, id)).error?.message ?? '', /SEASON_CLOSED/);
  assert.equal((await c.query(`select count(*)::int n from xtal_private.trade_requests`)).rows[0].n, 0);
  const { API_URL, ANON_KEY } = local();
  const anon = createClient(API_URL, ANON_KEY, { auth: { persistSession: false } });
  assert.ok((await anon.rpc('execute_trade_once', { p_request_id: id, p_ticker_id: tickers[0], p_side: 'buy', p_amount: '1000' })).error);
  assert.ok((await anon.rpc('resolve_trade_request', { p_request_id: id })).error);
  const grants = (await c.query(`select has_function_privilege('anon', 'public.execute_trade_once(uuid,bigint,text,bigint,bigint)', 'EXECUTE') a1,
    has_function_privilege('authenticated', 'public.execute_trade_once(uuid,bigint,text,bigint,bigint)', 'EXECUTE') u1,
    has_function_privilege('service_role', 'public.execute_trade_once(uuid,bigint,text,bigint,bigint)', 'EXECUTE') s1,
    has_function_privilege('anon', 'public.resolve_trade_request(uuid)', 'EXECUTE') a2,
    has_function_privilege('authenticated', 'public.resolve_trade_request(uuid)', 'EXECUTE') u2,
    has_function_privilege('service_role', 'public.resolve_trade_request(uuid)', 'EXECUTE') s2,
    has_function_privilege('authenticated', 'xtal_private.prune_trade_requests(interval)', 'EXECUTE') p`)).rows[0];
  assert.deepEqual(grants, { a1: false, u1: true, s1: false, a2: false, u2: true, s2: false, p: false });
});

test('abandon markers are bounded per player', async () => {
  ({ tickers } = await freshSeason(c, 3));
  const a = await player('ident_cap');
  await c.query(`insert into xtal_private.trade_requests (user_id, request_id, status)
                 select $1, gen_random_uuid(), 'abandoned' from generate_series(1, 600)`, [a.id]);
  assert.match((await resolve(a, randomUUID())).error?.message ?? '', /RATE_LIMITED/);
  // Real trades are not blocked by it.
  assert.equal((await once(a, randomUUID(), tickers[0], 'buy', '1000')).error, null);
});

test('erasure still works for a player who has request records, and pruning drops old abandoned markers only', async () => {
  ({ tickers } = await freshSeason(c, 3));
  const a = await player('ident_erase');
  const id = randomUUID();
  assert.equal((await once(a, id, tickers[0], 'buy', '1000')).error, null);
  const erased = (await c.query(`select xtal_private.admin_erase_player($1) as r`, ['ident_erase'])).rows[0].r;
  assert.equal(erased.action, 'erased');
  assert.equal((await c.query(`select count(*)::int n from xtal_private.trade_requests where user_id = $1`, [a.id])).rows[0].n, 1);
  await c.query(`update xtal_private.trade_requests set created_at = now() - interval '20 days' where user_id = $1`, [a.id]);
  await c.query(`insert into xtal_private.trade_requests (user_id, request_id, status, created_at)
                 values ($1, $2, 'abandoned', now() - interval '20 days')`, [a.id, randomUUID()]);
  const b = await player('ident_keep');
  const kept = randomUUID();
  assert.equal((await once(b, kept, tickers[0], 'buy', '1000')).error, null);
  const trades = (await c.query(`select count(*)::int n from public.ledger where user_id = $1 and type = 'buy'`, [b.id])).rows[0].n;
  // Abandoned markers age out. Executed ids do not: deleting one would let that id trade again.
  assert.equal(Number((await c.query(`select xtal_private.prune_trade_requests() n`)).rows[0].n), 1);
  assert.equal((await c.query(`select count(*)::int n from xtal_private.trade_requests where status = 'executed'`)).rows[0].n, 2);
  assert.equal((await once(b, kept, tickers[0], 'buy', '1000')).data.replayed, true);
  assert.equal((await c.query(`select count(*)::int n from public.ledger where user_id = $1 and type = 'buy'`, [b.id])).rows[0].n, trades);
  assert.deepEqual(await invariants(c), []);
});

// ---- through the real routes ------------------------------------------------------------------------------------
const jar = (setCookies: string[]) => setCookies.map((s) => s.split(';')[0]).filter((kv) => !/=$/.test(kv)).join('; ');
async function call(path: string, cookie: string, body?: unknown) {
  const r = await fetch(APP + path, { method: body === undefined ? 'GET' : 'POST',
    headers: { cookie, origin: APP, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  return { status: r.status, body: JSON.parse(text), text };
}
async function webPlayer(username: string) {
  const r = await fetch(APP + '/api/xtal/join', { method: 'POST',
    headers: { 'content-type': 'application/json', origin: APP, 'x-forwarded-for': `10.8.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` },
    body: JSON.stringify({ username, password: PW, code: await addCode(c) }) });
  assert.equal(r.status, 200, await r.clone().text());
  const id = (await c.query('select user_id from public.profiles where username = $1', [username])).rows[0].user_id;
  await admit(c, id);
  return { id: id as string, cookie: jar(r.headers.getSetCookie()) };
}

test('route: a lost response is settled by the same id, then resending replays; the body says so', { skip: skipHttp }, async () => {
  ({ tickers } = await freshSeason(c, 3));
  const a = await webPlayer('ident_route_lost');
  const id = randomUUID();
  const intent = { tickerId: tickers[0], side: 'buy', amount: '1000', requestId: id };
  const sent = await call('/api/xtal/trade', a.cookie, intent);
  assert.equal(sent.status, 200, sent.text);
  assert.equal(sent.body.replayed, false);
  // The browser never saw that response. It asks what happened to this id.
  const before = await state(a.id, tickers[0]);
  const res = await call('/api/xtal/trade/resolve', a.cookie, { requestId: id });
  assert.equal(res.status, 200, res.text);
  assert.deepEqual(res.body, { v: 1, resolution: { status: 'executed', execution: sent.body.execution } });
  // Resending the very same order replays the receipt.
  const again = await call('/api/xtal/trade', a.cookie, intent);
  assert.equal(again.status, 200);
  assert.deepEqual([again.body.replayed, again.body.execution], [true, sent.body.execution]);
  assert.deepEqual(await state(a.id, tickers[0]), before);
  assert.deepEqual(await invariants(c), []);
});

test('route: an order that never arrived is sealed; its late copy is a definite 409, not an unknown outcome', { skip: skipHttp }, async () => {
  ({ tickers } = await freshSeason(c, 3));
  const a = await webPlayer('ident_route_never');
  const id = randomUUID();
  const res = await call('/api/xtal/trade/resolve', a.cookie, { requestId: id });
  assert.deepEqual(res.body, { v: 1, resolution: { status: 'not_executed' } });
  const before = await state(a.id, tickers[0]);
  const late = await call('/api/xtal/trade', a.cookie, { tickerId: tickers[0], side: 'buy', amount: '1000', requestId: id });
  assert.equal(late.status, 409);
  assert.deepEqual(late.body, { v: 1, error: { code: 'REQUEST_ABANDONED' } });
  const reused = await call('/api/xtal/trade', a.cookie, { tickerId: tickers[0], side: 'buy', amount: '1000', requestId: randomUUID() });
  assert.equal(reused.status, 200);
  const clash = await call('/api/xtal/trade', a.cookie, { tickerId: tickers[0], side: 'buy', amount: '2000', requestId: reused.body.execution && (await c.query(`select request_id from xtal_private.trade_requests where user_id = $1 and status = 'executed'`, [a.id])).rows[0].request_id });
  assert.deepEqual(clash.body, { v: 1, error: { code: 'REQUEST_ID_REUSED' } });
  assert.equal(clash.status, 409);
  const after1 = await state(a.id, tickers[0]);
  assert.equal(after1.trades, Number(before.trades) + 1, 'only the one valid order executed');
});

test('route: validation, back-compat without a request id, and session/origin refusals', { skip: skipHttp }, async () => {
  ({ tickers } = await freshSeason(c, 3));
  const a = await webPlayer('ident_route_misc');
  for (const requestId of ['', 'not-a-uuid', 42, '00000000-0000-0000-0000-00000000000g']) {
    const r = await call('/api/xtal/trade', a.cookie, { tickerId: tickers[0], side: 'buy', amount: '1000', requestId });
    assert.deepEqual([r.status, r.body.error.code], [400, 'INVALID_REQUEST_ID'], String(requestId));
  }
  assert.equal((await call('/api/xtal/trade/resolve', a.cookie, { requestId: 'nope' })).status, 400);
  assert.equal((await state(a.id, tickers[0])).trades, 0);
  // Without a request id the order works as before (no record, no replayed field).
  const plain = await call('/api/xtal/trade', a.cookie, { tickerId: tickers[0], side: 'buy', amount: '1000' });
  assert.equal(plain.status, 200);
  assert.equal('replayed' in plain.body, false);
  assert.equal((await state(a.id, tickers[0])).requests, 0);
  // Upper-case ids are the same id as lower-case ones.
  const id = randomUUID();
  const lower = await call('/api/xtal/trade', a.cookie, { tickerId: tickers[0], side: 'buy', amount: '1000', requestId: id });
  const upper = await call('/api/xtal/trade', a.cookie, { tickerId: tickers[0], side: 'buy', amount: '1000', requestId: id.toUpperCase() });
  assert.deepEqual([lower.body.replayed, upper.body.replayed, upper.body.execution], [false, true, lower.body.execution]);
  // Refusals.
  const none = await call('/api/xtal/trade/resolve', '', { requestId: id });
  assert.equal(none.status, 401);
  const r = await fetch(APP + '/api/xtal/trade/resolve', { method: 'POST', headers: { cookie: a.cookie, origin: 'https://attacker.invalid', 'content-type': 'application/json' }, body: JSON.stringify({ requestId: id }) });
  assert.equal(r.status, 403);
});
