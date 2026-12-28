// Price lines (migration 20261228000000_price_lines): buy_limit, take_profit and stop_loss, filled inside get_market
// through the real trade path. LOCAL disposable database only.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import type pg from 'pg';
import { createClient } from '@supabase/supabase-js';
import { addCode, addPlayer, admit, asUser, closeAll, connect, forgetSession, freshSeason, invariants, local, ref, sessionOf, trade } from './helpers.ts';

let c: pg.Client;
let pool: pg.Client[];
let tickers: string[];
let alice: string, bob: string; // alice places lines, bob moves prices
let T: string;

before(async () => {
  c = await connect();
  pool = await Promise.all(Array.from({ length: 30 }, connect));
});
after(async () => {
  await dropInjections();
  await closeAll();
});
beforeEach(async () => {
  await dropInjections();
  ({ tickers } = await freshSeason(c, 3));
  T = tickers[0];
  alice = await addPlayer(c, 'line_alice');
  await cfg({ START_BALANCE: 100000 }); // bob can afford to push prices around
  bob = await addPlayer(c, 'line_bob');
  await cfg({ START_BALANCE: 10000 });
  await trade(c, bob, T, 'buy', '5000'); // so bob can push the price down as well as up
});

// Test-only triggers that make a fill fail in a way the game does not expect.
async function dropInjections() {
  await c.query(`drop trigger if exists pl_test_boom on public.ledger;
    drop trigger if exists pl_test_boom on xtal_private.price_lines;
    drop function if exists public.pl_test_boom()`);
}
const boom = async (table: string, when: string, condition: string) => c.query(`
  create function public.pl_test_boom() returns trigger language plpgsql as $$ begin raise exception 'PL_TEST_BOOM'; end $$;
  revoke all on function public.pl_test_boom() from public, anon, authenticated, service_role;
  create trigger pl_test_boom before ${when} on ${table} for each row when (${condition}) execute function public.pl_test_boom()`);

type Line = { id: string; ticker_id: string; kind: string; price_e8: string; amount: string; status: string;
              reason: string | null; receipt_id: string | null; created_at: string; closed_at: string | null };

const q1 = async (sql: string, params: unknown[] = []) => (await c.query(sql, params)).rows[0];
const rpc = <R>(uid: string | null, sql: string, params: unknown[] = [], k: pg.Client = c) =>
  asUser(k, uid, async () => (await k.query(sql, params)).rows[0].r as R);
const place = (uid: string, ticker: string, kind: string, price: bigint | string | null, amount: bigint | string | null, k = c) =>
  rpc<Line>(uid, 'select public.place_price_line($1, $2, $3, $4) r',
    [ticker, kind, price === null ? null : String(price), amount === null ? null : String(amount)], k);
const cancel = (uid: string, id: string) => rpc<Line>(uid, 'select public.cancel_price_line($1) r', [id]);
const lines = (uid: string) => rpc<{ max_open: number; lines: Line[] }>(uid, 'select public.get_price_lines() r');
const lineOf = async (uid: string, id: string) => (await lines(uid)).lines.find((l) => l.id === id)!;
const market = (uid: string, k = c) => rpc<any>(uid, 'select public.get_market(null) r', [], k);
const err = async (p: Promise<unknown>) => { try { await p; } catch (e: any) { return e.message as string; } return 'NO_ERROR'; };

const poolOf = async (t: string) => {
  const r = await q1('select cash::text, coins::text from public.pools where ticker_id = $1', [t]);
  return { cash: BigInt(r.cash), coins: BigInt(r.coins) };
};
const e8 = async (t: string) => { const p = await poolOf(t); return (p.cash * 100000000n) / p.coins; };
const near = async (t: string, pct: bigint) => ((await e8(t)) * pct) / 100n;
const held = async (uid: string, t: string) =>
  BigInt((await c.query('select coins::text from public.holdings where user_id = $1 and ticker_id = $2', [uid, t])).rows[0]?.coins ?? 0);
const cashOf = async (uid: string) => BigInt((await q1('select cash::text from public.wallets where user_id = $1', [uid])).cash);
const tradesOf = async (uid: string, type?: string) =>
  (await q1(`select count(*)::int n from public.ledger where user_id = $1 and type = any($2)`, [uid, type ? [type] : ['buy', 'sell']])).n as number;
const rise = (t = T, amount = '5000') => trade(c, bob, t, 'buy', amount);
// bob sells everything he holds of a coin, in pieces when one sale would be above the cap.
const fall = async (t = T) => {
  for (let left = await held(bob, t), piece = left; left > 0n; left = await held(bob, t)) {
    // never leave a crumb too small to sell behind
    const code = await err(trade(c, bob, t, 'sell', left - piece > 1000n ? piece : left));
    if (code === 'ABOVE_MAXIMUM') piece /= 2n;
    else assert.equal(code, 'NO_ERROR');
  }
};
const cfg = async (vals: Record<string, number>) => {
  for (const [k, v] of Object.entries(vals)) await c.query('update public.config set value = $2 where key = $1', [k, v]);
};
const errors = async () => (await c.query('select where_, message from xtal_private.engine_errors order by id')).rows;
const raw = async (id: string) => q1('select status, reason, amount::text, tried_at, last_error from xtal_private.price_lines where id = $1', [id]);
const clean = async () => {
  assert.deepEqual(await invariants(c), []);
  assert.deepEqual(await errors(), []);
};

test('shape and access: the three RPCs only; the table and the filler are private; anon and sessionless callers are refused', async () => {
  assert.deepEqual(await lines(alice), { max_open: 5, lines: [] });
  const l = await place(alice, T, 'buy_limit', await near(T, 90n), '500');
  assert.deepEqual(Object.keys(l).sort(), ['amount', 'closed_at', 'created_at', 'id', 'kind', 'price_e8', 'reason', 'receipt_id', 'status', 'ticker_id']);
  assert.deepEqual([l.id, l.ticker_id, l.price_e8, l.amount].map((v) => typeof v), ['string', 'string', 'string', 'string']);
  assert.deepEqual([l.kind, l.status, l.reason, l.receipt_id, l.closed_at, l.amount], ['buy_limit', 'open', null, null, null, '500']);

  assert.match(await err(rpc(alice, 'select count(*) r from xtal_private.price_lines')), /permission denied/);
  assert.match(await err(rpc(alice, 'select xtal_private.fill_price_lines() r')), /permission denied/);
  for (const sql of ['select public.get_price_lines() r', `select public.place_price_line(1, 'buy_limit', 1, 500) r`, 'select public.cancel_price_line(1) r'])
    assert.match(await err(rpc(null, sql)), /permission denied/, sql);
  const acl = (await c.query(`select p.proname, p.prosecdef, coalesce(array_to_string(p.proconfig, ','), '') cfg,
      has_function_privilege('anon', p.oid, 'EXECUTE') anon, has_function_privilege('authenticated', p.oid, 'EXECUTE') auth,
      has_function_privilege('service_role', p.oid, 'EXECUTE') svc
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname in ('get_price_lines', 'place_price_line', 'cancel_price_line', 'get_market') order by 1`)).rows;
  assert.equal(acl.length, 4);
  for (const f of acl) assert.deepEqual([f.prosecdef, f.cfg, f.anon, f.auth, f.svc], [true, 'search_path=""', false, true, false], f.proname);
  const tbl = await q1(`select relrowsecurity rls,
      has_table_privilege('authenticated', oid, 'SELECT,INSERT,UPDATE,DELETE') auth, has_table_privilege('service_role', oid, 'SELECT,INSERT,UPDATE,DELETE') svc
    from pg_class where oid = 'xtal_private.price_lines'::regclass`);
  assert.deepEqual(tbl, { rls: true, auth: false, svc: false });

  forgetSession(alice);
  assert.equal(await err(lines(alice)), 'SEASON_CLOSED');
  assert.equal(await err(place(alice, T, 'buy_limit', '1', '500')), 'SEASON_CLOSED');
  assert.equal(await err(cancel(alice, l.id)), 'SEASON_CLOSED');
});

test('place refuses bad input with the agreed codes and stores nothing', async () => {
  const p = await e8(T);
  const bought = BigInt((await trade(c, alice, T, 'buy', '1000')).coins);
  const now = await e8(T);
  assert.equal(await err(place(alice, T, 'sell_limit', p, '500')), 'INVALID_SIDE');
  assert.equal(await err(place(alice, T, 'buy_limit', '0', '500')), 'INVALID_PRICE');
  assert.equal(await err(place(alice, T, 'buy_limit', null, '500')), 'INVALID_PRICE');
  assert.equal(await err(place(alice, T, 'buy_limit', '1', '0')), 'INVALID_AMOUNT');
  assert.equal(await err(place(alice, T, 'buy_limit', '1', null)), 'INVALID_AMOUNT');
  assert.equal(await err(place(alice, '999999', 'buy_limit', '1', '500')), 'TICKER_UNAVAILABLE');
  // wrong side: at the current price, or already past it
  for (const [kind, price] of [['buy_limit', now], ['buy_limit', now + 1n], ['stop_loss', now], ['stop_loss', now + 1n],
                               ['take_profit', now], ['take_profit', now - 1n]] as const)
    assert.equal(await err(place(alice, T, kind, price, kind === 'buy_limit' ? '500' : bought)), 'LINE_WRONG_SIDE', `${kind} ${price}`);
  assert.equal(await err(place(alice, T, 'buy_limit', now - 1n, '99')), 'BELOW_MINIMUM');
  assert.equal(await err(place(alice, T, 'buy_limit', now - 1n, '10001')), 'ABOVE_MAXIMUM');
  assert.equal(await err(place(alice, T, 'take_profit', now + 1000n, bought + 1n)), 'INSUFFICIENT_HOLDINGS');
  assert.equal(await err(place(alice, tickers[1], 'stop_loss', '1', '1')), 'INSUFFICIENT_HOLDINGS');

  await c.query('update public.profiles set suspended_at = now() where user_id = $1', [alice]);
  assert.equal(await err(place(alice, T, 'buy_limit', now - 1n, '500')), 'ACCOUNT_SUSPENDED');
  await c.query('update public.profiles set suspended_at = null where user_id = $1', [alice]);
  await c.query('delete from public.wallets where user_id = $1', [alice]);
  assert.equal(await err(place(alice, T, 'buy_limit', now - 1n, '500')), 'NOT_A_PLAYER');
  assert.equal((await q1('select count(*)::int n from xtal_private.price_lines')).n, 0);
});

test('buy_limit: waits above the line; at the line it buys for its owner, not for whoever polled', async () => {
  await rise();
  const line = await place(alice, T, 'buy_limit', await near(T, 90n), '2000');
  await market(bob);
  assert.equal((await lineOf(alice, line.id)).status, 'open');
  assert.equal(await tradesOf(alice), 0);

  await fall(); // bob sells everything he holds: the price drops by more than 10%
  assert.ok((await e8(T)) <= BigInt(line.price_e8));
  const before = await poolOf(T);
  const bobBefore = { cash: await cashOf(bob), trades: await tradesOf(bob) };
  const m = await market(bob);
  const want = ref.buy(before.cash, before.coins, 2000n);
  const done = await lineOf(alice, line.id);
  assert.deepEqual([done.status, done.reason, done.amount], ['filled', null, '2000']);
  assert.ok(done.closed_at);
  const l = await q1('select user_id, type, cash_delta::text, coin_delta::text, fee::text from public.ledger where id = $1', [done.receipt_id]);
  assert.deepEqual(l, { user_id: alice, type: 'buy', cash_delta: '-2000', coin_delta: String(want.coinsOut), fee: String(want.fee) });
  assert.equal(await cashOf(alice), 8000n);
  assert.equal(await held(alice, T), want.coinsOut);
  // the poll that filled it: bob's own data, untouched by the fill, and already the new price
  assert.equal(m.me.cash, String(bobBefore.cash));
  assert.equal(await tradesOf(bob), bobBefore.trades);
  assert.equal(m.pools.find((p: any) => p.ticker_id === T).cash, String((await poolOf(T)).cash));
  assert.equal((await q1('select count(*)::int n from xtal_private.presence where user_id = $1', [alice])).n, 0, 'the owner is not shown online');
  await clean();
});

test('take_profit: waits below the line; at or above it sells', async () => {
  const coins = BigInt((await trade(c, alice, T, 'buy', '2000')).coins);
  const line = await place(alice, T, 'take_profit', await near(T, 110n), coins);
  await rise(T, '1000'); // about +2%: not there yet
  await market(bob);
  assert.equal((await lineOf(alice, line.id)).status, 'open');
  await rise();
  await rise();
  assert.ok((await e8(T)) >= BigInt(line.price_e8));
  const before = await poolOf(T);
  const cash = await cashOf(alice);
  await market(bob);
  assert.equal((await lineOf(alice, line.id)).status, 'filled');
  assert.equal(await held(alice, T), 0n);
  assert.equal(await cashOf(alice), cash + ref.sell(before.cash, before.coins, coins).cashOut);
  await clean();
});

test('stop_loss: waits above the line; at or below it sells', async () => {
  await rise();
  const coins = BigInt((await trade(c, alice, T, 'buy', '2000')).coins);
  const line = await place(alice, T, 'stop_loss', await near(T, 90n), coins);
  await market(bob);
  assert.equal((await lineOf(alice, line.id)).status, 'open');
  await fall();
  assert.ok((await e8(T)) <= BigInt(line.price_e8));
  await market(alice); // the owner's own poll works too
  assert.equal((await lineOf(alice, line.id)).status, 'filled');
  assert.equal(await held(alice, T), 0n);
  assert.equal(await tradesOf(alice, 'sell'), 1);
  await clean();
});

test('a line fires when the price is exactly on it', async () => {
  const line = await place(alice, T, 'buy_limit', (await e8(T)) - 1n, '500');
  await c.query('update xtal_private.price_lines set price_e8 = $2 where id = $1', [line.id, String(await e8(T))]);
  await market(bob);
  assert.equal((await lineOf(alice, line.id)).status, 'filled');
});

test('identity: the caller is exactly who they were after filling, succeeding or failing, and acts as themselves afterwards', async () => {
  await rise();
  const carol = await addPlayer(c, 'line_carol');
  const price = await near(T, 90n);
  const fine = await place(alice, T, 'buy_limit', price, '500');
  const broke = await place(carol, T, 'buy_limit', price, '500');
  await c.query('update xtal_private.price_lines set amount = 10000 where id = $1', [broke.id]);
  await trade(c, carol, tickers[1], 'buy', '100'); // carol can no longer pay 10000: her line fails inside the trade
  await fall();

  await c.query('begin');
  const claims = JSON.stringify({ sub: bob, role: 'authenticated', session_id: sessionOf(bob), extra: 'kept' });
  await c.query(`select set_config('request.jwt.claims', $1, true)`, [claims]);
  await c.query('set local role authenticated');
  await c.query('select public.get_market(null)');
  const after1 = (await c.query(`select auth.uid() uid, current_setting('request.jwt.claims', true) claims,
      coalesce(current_setting('request.jwt.claim.sub', true), '') sub, current_user as who`)).rows[0];
  const own = (await c.query(`select public.execute_trade($1, 'buy', 100) r`, [tickers[2]])).rows[0].r;
  await c.query('commit');
  assert.deepEqual(after1, { uid: bob, claims, sub: '', who: 'authenticated' });
  assert.equal((await q1('select user_id from public.ledger where id = $1', [own.receipt_id])).user_id, bob);
  assert.equal((await raw(fine.id)).status, 'filled');
  assert.deepEqual([(await raw(broke.id)).status, (await raw(broke.id)).reason], ['cancelled', 'NOT_ENOUGH_CASH']);

  // the filler on its own, with every setting auth.uid() can read set to a marker, and with none set
  const again = await place(alice, T, 'buy_limit', await near(T, 99n), '500');
  await c.query('update xtal_private.price_lines set price_e8 = $2 where id = $1', [again.id, String(await e8(T))]);
  await c.query('begin');
  await c.query(`select set_config('request.jwt.claim.sub', $1, true), set_config('request.jwt.claims', '{"sub":"marker"}', true)`, [bob]);
  assert.equal((await c.query('select xtal_private.fill_price_lines() n')).rows[0].n, 1);
  const after2 = (await c.query(`select current_setting('request.jwt.claim.sub', true) sub, current_setting('request.jwt.claims', true) claims`)).rows[0];
  await c.query('commit');
  assert.deepEqual(after2, { sub: bob, claims: '{"sub":"marker"}' });

  const last = await place(alice, T, 'buy_limit', await near(T, 99n), '500');
  await c.query('update xtal_private.price_lines set price_e8 = $2 where id = $1', [last.id, String(await e8(T))]);
  const k = await connect(); // a session that never had a JWT
  await k.query('begin');
  assert.equal((await k.query('select xtal_private.fill_price_lines() n')).rows[0].n, 1);
  assert.equal((await k.query('select auth.uid() u')).rows[0].u, null);
  await k.query('commit');
  await clean();
});

test('an unexpected failure leaves the line open, is logged, waits before retrying, and blocks nothing else', async () => {
  await rise();
  const carol = await addPlayer(c, 'line_carol');
  const price = await near(T, 90n);
  const bad = await place(alice, T, 'buy_limit', price, '500');
  const good = await place(carol, T, 'buy_limit', price, '500');
  await fall();
  await boom('public.ledger', 'insert', `new.user_id = '${alice}'`);
  const m = await market(bob);
  assert.equal(m.me.cash, String(await cashOf(bob)));
  assert.equal((await raw(bad.id)).status, 'open');
  assert.match((await raw(bad.id)).last_error, /PL_TEST_BOOM/);
  assert.equal((await raw(good.id)).status, 'filled');
  assert.equal(await cashOf(alice), 10000n, 'the failed trade was rolled back');
  assert.equal(await tradesOf(alice), 0);
  assert.equal((await errors()).length, 1);
  assert.match((await errors())[0].message, /PL_TEST_BOOM/);
  assert.equal((await errors())[0].where_, 'price_lines');

  await dropInjections();
  await market(bob);
  assert.equal((await raw(bad.id)).status, 'open', 'not retried within a minute');
  await c.query(`update xtal_private.price_lines set tried_at = now() - interval '61 seconds' where id = $1`, [bad.id]);
  await market(bob);
  assert.equal((await raw(bad.id)).status, 'filled');
  assert.equal((await raw(bad.id)).last_error, null);
  assert.deepEqual(await invariants(c), []);
});

test('if filling fails as a whole, get_market still answers, no trade is kept and the caller is unchanged', async () => {
  await rise();
  const line = await place(alice, T, 'buy_limit', await near(T, 90n), '500');
  await fall();
  await boom('xtal_private.price_lines', 'update', 'true');
  await c.query('begin');
  await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: bob, role: 'authenticated', session_id: sessionOf(bob) })]);
  await c.query('set local role authenticated');
  const m = (await c.query('select public.get_market(null) r')).rows[0].r;
  const who = (await c.query('select auth.uid() u')).rows[0].u;
  await c.query('commit');
  assert.equal(who, bob);
  assert.equal(m.me.cash, String(await cashOf(bob)));
  assert.equal(await cashOf(alice), 10000n);
  assert.equal((await raw(line.id)).status, 'open');
  assert.equal((await errors())[0].where_, 'price_lines');
  assert.deepEqual(await invariants(c), []);
});

test('players see and cancel only their own lines', async () => {
  const mine = await place(alice, T, 'buy_limit', await near(T, 90n), '500');
  const theirs = await place(bob, T, 'buy_limit', await near(T, 80n), '600');
  assert.deepEqual((await lines(alice)).lines.map((l) => l.id), [mine.id]);
  assert.deepEqual((await lines(bob)).lines.map((l) => l.id), [theirs.id]);
  assert.equal(await err(cancel(bob, mine.id)), 'LINE_NOT_FOUND');
  assert.equal(await err(cancel(alice, theirs.id)), 'LINE_NOT_FOUND');
  assert.equal(await err(cancel(alice, '999999')), 'LINE_NOT_FOUND');
  assert.equal((await raw(mine.id)).status, 'open');
  const gone = await cancel(alice, mine.id);
  assert.deepEqual([gone.status, gone.reason, gone.id], ['cancelled', 'USER', mine.id]);
  assert.ok(gone.closed_at);
  assert.equal(await err(cancel(alice, mine.id)), 'LINE_NOT_FOUND');
  await fall();
  await market(bob);
  assert.equal(await tradesOf(alice), 0);
});

test('at most 5 open lines, also for 20 requests at once; closed lines do not count; the list keeps 20 closed', async () => {
  const price = await near(T, 50n);
  const res = await Promise.all(Array.from({ length: 20 }, (_, i) => err(place(alice, tickers[i % 3], 'buy_limit', '1', '500', pool[i]))));
  assert.equal(res.filter((r) => r === 'NO_ERROR').length, 5);
  assert.deepEqual([...new Set(res.filter((r) => r !== 'NO_ERROR'))], ['LINE_LIMIT']);
  assert.equal((await lines(alice)).lines.length, 5);
  assert.equal(await err(place(alice, T, 'buy_limit', price, '500')), 'LINE_LIMIT');
  await place(bob, T, 'buy_limit', price, '500'); // the limit is per player
  await cancel(alice, (await lines(alice)).lines[0].id);
  await place(alice, T, 'buy_limit', price, '500');
  for (let i = 0; i < 25; i++) {
    const l = (await lines(alice)).lines.find((x) => x.status === 'open')!;
    await cancel(alice, l.id);
    await place(alice, T, 'buy_limit', price, '500');
  }
  const all = (await lines(alice)).lines;
  assert.equal(all.filter((l) => l.status === 'open').length, 5);
  assert.equal(all.filter((l) => l.status !== 'open').length, 20);
  const newest = (await q1(`select max(id)::text m from xtal_private.price_lines where user_id = $1 and status = 'cancelled'`, [alice])).m;
  assert.ok(all.some((l) => l.id === newest));
});

test('MAX_OPEN_PRICE_LINES = 0 switches the feature off: nothing is placed or filled, cancel still works', async () => {
  await rise();
  const line = await place(alice, T, 'buy_limit', await near(T, 90n), '500');
  const other = await place(alice, T, 'buy_limit', await near(T, 90n), '500');
  await fall();
  await cfg({ MAX_OPEN_PRICE_LINES: 0 });
  assert.equal((await lines(alice)).max_open, 0);
  assert.equal(await err(place(alice, T, 'buy_limit', '1', '500')), 'LINES_OFF');
  await market(bob);
  assert.equal((await raw(line.id)).status, 'open');
  assert.equal((await cancel(alice, other.id)).status, 'cancelled');
  await cfg({ MAX_OPEN_PRICE_LINES: 5 });
  await market(bob);
  assert.equal((await raw(line.id)).status, 'filled');
});

// One triggered buy line per case; `block` makes it unfillable for now, `unblock` lifts it.
async function retries(block: () => Promise<unknown>, unblock: () => Promise<unknown>) {
  await rise();
  const line = await place(alice, T, 'buy_limit', await near(T, 90n), '500');
  await fall();
  await block();
  await market(bob);
  await market(bob);
  const r = await raw(line.id);
  assert.deepEqual([r.status, r.reason, r.last_error], ['open', null, null]);
  assert.equal((await q1(`select count(*)::int n from public.ledger where user_id = $1 and ticker_id = $2`, [alice, T])).n, 0);
  await unblock();
  await market(bob);
  assert.equal((await raw(line.id)).status, 'filled');
  await clean();
}

test('retried, not cancelled: trading halted', async () => {
  await retries(() => cfg({ TRADING_HALTED: 1 }), () => cfg({ TRADING_HALTED: 0 }));
});

test('retried, not cancelled: coin paused', async () => {
  await retries(
    () => c.query(`update public.pools set paused_until = now() + interval '1 hour' where ticker_id = $1`, [T]),
    () => c.query('update public.pools set paused_until = null where ticker_id = $1', [T]));
});

test('retried, not cancelled: account suspended', async () => {
  await retries(
    () => c.query('update public.profiles set suspended_at = now() where user_id = $1', [alice]),
    () => c.query('update public.profiles set suspended_at = null where user_id = $1', [alice]));
});

test('retried, not cancelled: the trade interval', async () => {
  await retries(
    async () => { await trade(c, alice, tickers[1], 'buy', '100'); await cfg({ TRADE_MIN_INTERVAL_MS: 600000 }); },
    () => cfg({ TRADE_MIN_INTERVAL_MS: 0 }));
});

test('retried, not cancelled: school hours', async (t) => {
  const m = Number((await q1(`select (extract(hour from now() at time zone 'America/Los_Angeles') * 60
      + extract(minute from now() at time zone 'America/Los_Angeles'))::int m`)).m);
  if (m < 10 || m > 1425) { t.skip('too close to midnight Los Angeles time for a window around now'); return; }
  await retries(
    () => cfg({ SCHOOL_HOURS_ENABLED: 1, SCHOOL_CLOSE_START_MIN: m - 10, SCHOOL_CLOSE_END_MIN: m + 10, SCHOOL_DAYS: 127 }),
    () => cfg({ SCHOOL_HOURS_ENABLED: 0 }));
});

test('retried, not cancelled: a stale market (the engine could not run) fills nothing', async () => {
  await retries(
    () => c.query(`update xtal_private.engine_config set engine_enabled = true;
      delete from xtal_private.engine_secret;
      update xtal_private.market_state set last_step_no = last_step_no - 4`),
    () => c.query(`update xtal_private.engine_config set engine_enabled = false;
      delete from xtal_private.engine_errors`));
});

test('sell cooldown: a take_profit and a stop_loss wait it out', async () => {
  const coins = BigInt((await trade(c, alice, T, 'buy', '2000')).coins);
  const tp = await place(alice, T, 'take_profit', await near(T, 105n), coins / 2n);
  await cfg({ SELL_COOLDOWN_SECONDS: 3600 });
  await rise();
  await market(bob);
  assert.deepEqual([(await raw(tp.id)).status, (await raw(tp.id)).last_error], ['open', null]);
  assert.ok((await raw(tp.id)).tried_at, 'it was tried and refused by the trade path');
  assert.equal(await tradesOf(alice, 'sell'), 0);
  await cfg({ SELL_COOLDOWN_SECONDS: 0 });
  await market(bob);
  assert.equal((await raw(tp.id)).status, 'filled');
  await clean();
});

test('the trade interval also holds between two lines of one player', async () => {
  await rise();
  const price = await near(T, 90n);
  const first = await place(alice, T, 'buy_limit', price, '300');
  const second = await place(alice, T, 'buy_limit', price, '300');
  await fall();
  await cfg({ TRADE_MIN_INTERVAL_MS: 600000 });
  await market(bob);
  await market(bob);
  assert.deepEqual([(await raw(first.id)).status, (await raw(second.id)).status], ['filled', 'open']);
  assert.equal(await tradesOf(alice), 1);
});

test('the price is checked again before every fill, and a fill that trips the price band pauses the next', async () => {
  await rise();
  const carol = await addPlayer(c, 'line_carol');
  await fall();
  await rise(T, '2000');
  const price = (await e8(T)) - 1n;
  const first = await place(alice, T, 'buy_limit', price, '10000'); // moves the price back above the line
  const second = await place(carol, T, 'buy_limit', price, '500');
  await fall();
  await market(bob);
  assert.deepEqual([(await raw(first.id)).status, (await raw(second.id)).status], ['filled', 'open']);

  // same coin, band on: the first fill pauses it, and the second, still below its line, waits for the pause to end
  await rise(tickers[1]);
  const low = await near(tickers[1], 99n);
  const x = await place(carol, tickers[1], 'buy_limit', low, '3000'); // about +6%: past the band, still below the line
  const y = await place(bob, tickers[1], 'buy_limit', low, '500');
  await fall(tickers[1]);
  await new Promise((r) => setTimeout(r, 2100));
  await cfg({ PRICE_BAND_BPS: 500, PRICE_BAND_WINDOW_SECONDS: 1, PRICE_BAND_PAUSE_SECONDS: 3600 });
  await market(bob);
  assert.deepEqual([(await raw(x.id)).status, (await raw(y.id)).status], ['filled', 'open']);
  assert.ok((await q1('select paused_until > now() p from public.pools where ticker_id = $1', [tickers[1]])).p);
  assert.ok((await e8(tickers[1])) <= BigInt(y.price_e8), 'it is the pause that holds it, not the price');
  assert.equal((await raw(y.id)).last_error, null);
  await clean();
});

test('cancelled when it can never succeed: not enough cash, no coins left, too small', async () => {
  await rise();
  const coins = BigInt((await trade(c, alice, T, 'buy', '1000')).coins);
  const cashLine = await place(alice, T, 'buy_limit', await near(T, 90n), '9000');
  const sellAll = await place(alice, T, 'stop_loss', await near(T, 90n), coins);
  const smallBuy = await place(alice, T, 'buy_limit', await near(T, 90n), '150');
  await trade(c, alice, tickers[1], 'buy', '8800'); // 200 left
  await trade(c, alice, T, 'sell', coins);
  await cfg({ MIN_TRADE: 160 });
  await fall();
  await market(bob);
  const got = async (l: Line) => { const x = await lineOf(alice, l.id); return [x.status, x.reason, x.receipt_id]; };
  assert.deepEqual(await got(cashLine), ['cancelled', 'NOT_ENOUGH_CASH', null]);
  assert.deepEqual(await got(sellAll), ['cancelled', 'NO_COINS', null]);
  assert.deepEqual(await got(smallBuy), ['cancelled', 'TOO_SMALL', null]);

  await cfg({ MIN_TRADE: 100 });
  await rise(tickers[2]);
  await trade(c, alice, tickers[2], 'buy', '100');
  const dust = await place(alice, tickers[2], 'stop_loss', await near(tickers[2], 95n), '1'); // one millionth of a coin
  await fall(tickers[2]);
  await market(bob);
  assert.deepEqual(await got(dust), ['cancelled', 'TOO_SMALL', null]);
  await clean();
});

test('a buy above the cap of the moment buys the cap and is done', async () => {
  await rise();
  const line = await place(alice, T, 'buy_limit', await near(T, 90n), '8000');
  await fall();
  await cfg({ START_BALANCE: 3000 }); // the cap is now max(5% of the pool, 30.00 XT)
  const cap = BigInt((await q1(`select greatest(div(cash::numeric * 500, 10000), 3000)::text m from public.pools where ticker_id = $1`, [T])).m);
  assert.ok(cap < 8000n);
  await market(bob);
  const done = await lineOf(alice, line.id);
  assert.deepEqual([done.status, done.amount], ['filled', '8000']);
  const spent = -BigInt((await q1('select cash_delta::text d from public.ledger where id = $1', [done.receipt_id])).d);
  assert.equal(spent, cap);
  assert.equal(await cashOf(alice), 10000n - spent);
  await clean();
});

test('a sale above the cap is made in parts of the largest size the cap allows, and the rest stays on the line', async () => {
  for (let i = 0; i < 4; i++) await trade(c, alice, T, 'buy', '2500');
  const coins = await held(alice, T);
  const line = await place(alice, T, 'take_profit', (await e8(T)) + 1n, coins);
  for (let i = 0; i < 3; i++) await rise(T, '10000'); // far enough that selling it all stays above the line
  await cfg({ START_BALANCE: 2000, MAX_TRADE_PCT_BPS: 100 });
  let left = coins;
  for (let i = 0; left > 0n && i < 20; i++) {
    const p = await poolOf(T);
    const cap = p.cash / 100n > 2000n ? p.cash / 100n : 2000n;
    await market(bob);
    const sold = left - (await held(alice, T));
    assert.ok(sold > 0n, 'something was sold');
    assert.ok(ref.sell(p.cash, p.coins, sold).gross <= cap, 'within the cap');
    if (sold < left) {
      assert.ok(ref.sell(p.cash, p.coins, sold + 1n).gross > cap, 'and one more coin unit would not be');
      const l = await lineOf(alice, line.id);
      assert.deepEqual([l.status, l.amount, l.closed_at], ['open', String(left - sold), null]);
      assert.ok(l.receipt_id);
    }
    left -= sold;
  }
  assert.equal(left, 0n);
  assert.equal((await lineOf(alice, line.id)).status, 'filled');
  assert.ok((await tradesOf(alice, 'sell')) >= 3);
  await clean();
});

test('a sell line sells at most what is still held', async () => {
  const coins = BigInt((await trade(c, alice, T, 'buy', '2000')).coins);
  const line = await place(alice, T, 'take_profit', await near(T, 105n), coins);
  await trade(c, alice, T, 'sell', coins / 2n);
  await rise();
  await rise();
  await market(bob);
  assert.equal((await lineOf(alice, line.id)).status, 'filled');
  assert.equal(await held(alice, T), 0n);
  await clean();
});

test('a new season: old lines end as SEASON_ENDED and never fill; the new season starts clean', async () => {
  await rise();
  const open = await place(alice, T, 'buy_limit', await near(T, 90n), '500');
  const bobs = await place(bob, T, 'buy_limit', await near(T, 90n), '500');
  const done = await place(alice, tickers[1], 'buy_limit', (await e8(tickers[1])) - 1n, '500');
  await cancel(alice, done.id);
  await fall(); // triggered, but the season ends before anyone polls
  await c.query(`update public.seasons set starts_at = now() - interval '30 minutes', ends_at = now() - interval '1 second' where status = 'open'`);
  assert.equal((await q1(`select xtal_private.weekly_reset(now()) ->> 'action' a`)).a, 'reset');
  const trades = await tradesOf(alice);
  const seen = await lineOf(alice, open.id);
  assert.deepEqual([seen.status, seen.reason, seen.receipt_id], ['cancelled', 'SEASON_ENDED', null]);
  assert.equal((await lineOf(alice, done.id)).reason, 'USER');
  assert.equal((await raw(bobs.id)).status, 'open', 'only the reader\'s own, until a poll');

  // a new line in the new season makes get_market look, which closes everyone else's
  const t2 = (await q1(`select t.id::text from public.tickers t join public.seasons s on s.id = t.season_id where s.status = 'open' order by t.id limit 1`)).id;
  const fresh = await place(alice, t2, 'buy_limit', await near(t2, 90n), '500');
  await market(bob);
  assert.deepEqual([(await raw(bobs.id)).status, (await raw(bobs.id)).reason], ['cancelled', 'SEASON_ENDED']);
  assert.equal((await raw(fresh.id)).status, 'open');
  assert.equal(await tradesOf(alice), trades);
  assert.equal(await err(cancel(alice, open.id)), 'LINE_NOT_FOUND');
  await clean();
});

// Six players with three lines each, all triggered at once.
async function crowd() {
  await rise();
  const players: string[] = [];
  const ids: string[] = [];
  const price = await near(T, 90n);
  for (let i = 0; i < 6; i++) {
    players.push(await addPlayer(c, `line_crowd_${i}`));
    for (let j = 0; j < 3; j++) ids.push((await place(players[i], T, 'buy_limit', price, '100')).id);
  }
  await fall();
  return { players, ids };
}

test('30 concurrent get_market calls fill every line exactly once', async () => {
  const { players, ids } = await crowd();
  await Promise.all(Array.from({ length: 30 }, (_, i) => market(players[i % 6], pool[i])));
  await market(bob);
  const rows = (await c.query('select status, receipt_id::text r from xtal_private.price_lines where id = any($1)', [ids])).rows;
  assert.deepEqual([...new Set(rows.map((r) => r.status))], ['filled']);
  assert.equal(new Set(rows.map((r) => r.r)).size, 18);
  for (const p of players) {
    assert.equal(await tradesOf(p), 3);
    assert.equal(await cashOf(p), 9700n);
  }
  await clean();
});

test('polls, manual trades, placing and cancelling at once: no deadlocks, no errors, books balance', async () => {
  const { players, ids } = await crowd();
  const seen: string[] = [];
  await Promise.all(players.flatMap((p, i) => [
    (async () => { for (let j = 0; j < 8; j++) seen.push(await err(market(p, pool[i]))); })(),
    (async () => { for (let j = 0; j < 8; j++) seen.push(await err(trade(pool[6 + i], p, tickers[j % 3], 'buy', '100'))); })(),
    (async () => {
      const own = ids.slice(i * 3, i * 3 + 3);
      seen.push(await err(rpc(p, 'select public.cancel_price_line($1) r', [own[2]], pool[12 + i])));
      for (let j = 0; j < 4; j++) seen.push(await err(place(p, tickers[1], 'buy_limit', '1', '100', pool[12 + i])));
    })(),
  ]));
  await market(bob);
  assert.deepEqual([...new Set(seen)].filter((s) => !['NO_ERROR', 'LINE_NOT_FOUND', 'LINE_LIMIT', 'LINE_WRONG_SIDE'].includes(s)), []);
  const rows = (await c.query('select status, receipt_id::text r, reason from xtal_private.price_lines where id = any($1)', [ids])).rows;
  assert.ok(rows.every((r) => r.status === 'filled' || r.reason === 'USER'), JSON.stringify(rows));
  const filled = rows.filter((r) => r.status === 'filled');
  assert.equal(new Set(filled.map((r) => r.r)).size, filled.length);
  await clean();
});

test('a poll never waits for a busy trade: it skips the round, or just that player, and fills next time', async () => {
  await rise();
  const carol = await addPlayer(c, 'line_carol');
  const price = await near(T, 90n);
  const a = await place(alice, T, 'buy_limit', price, '500');
  const b = await place(carol, T, 'buy_limit', price, '500');
  await fall();
  await c.query('update xtal_private.market_state set last_step_no = last_step_no + 1000'); // the engine stays out of it
  const holder = pool[0];

  await holder.query('begin');
  await holder.query('select 1 from public.pools where ticker_id = $1 for update', [T]);
  let started = Date.now();
  await market(bob);
  assert.ok(Date.now() - started < 900, 'did not wait for the pool');
  assert.deepEqual([(await raw(a.id)).status, (await raw(b.id)).status], ['open', 'open']);
  await holder.query('rollback');

  await holder.query('begin');
  await holder.query('select 1 from public.wallets where user_id = $1 for update', [alice]);
  started = Date.now();
  await market(bob);
  assert.ok(Date.now() - started < 900, 'did not wait for the wallet');
  assert.deepEqual([(await raw(a.id)).status, (await raw(b.id)).status], ['open', 'filled']);
  await holder.query('rollback');

  await market(bob);
  assert.equal((await raw(a.id)).status, 'filled');
  await clean();
});

test('one poll fills at most 20, oldest first, and lines that keep being refused do not starve the others', async () => {
  await rise();
  const price = await near(T, 90n);
  const players: string[] = [];
  const ids: string[] = [];
  for (let i = 0; i < 5; i++) {
    players.push(await addPlayer(c, `line_many_${i}`));
    for (let j = 0; j < 5; j++) ids.push((await place(players[i], T, 'buy_limit', price, '100')).id);
  }
  await fall();
  const open = async () => (await c.query(`select id::text from xtal_private.price_lines where status = 'open' order by id`)).rows.map((r) => r.id);
  await market(bob);
  assert.deepEqual(await open(), ids.slice(20));
  await market(bob);
  assert.deepEqual(await open(), []);

  // 20 older lines refused every time (cooldown), then one that can fill
  await c.query('delete from xtal_private.price_lines');
  await rise(T, '10000');
  for (let i = 0; i < 4; i++) {
    const coins = BigInt((await trade(c, players[i], tickers[1], 'buy', '1000')).coins);
    for (let j = 0; j < 5; j++) await place(players[i], tickers[1], 'take_profit', (await e8(tickers[1])) + 1n, coins / 10n);
  }
  const good = (await place(alice, T, 'buy_limit', await near(T, 90n), '100')).id;
  await trade(c, bob, tickers[1], 'buy', '1000');
  await fall();
  await cfg({ SELL_COOLDOWN_SECONDS: 3600 });
  await market(bob);
  assert.equal((await raw(good)).status, 'open', 'behind 20 older lines');
  await market(bob);
  assert.equal((await raw(good)).status, 'filled');
  assert.equal((await open()).length, 20);
  await clean();
});

test('through the Data API, as the app calls it: place, poll by another player, list, cancel', async () => {
  const { API_URL, ANON_KEY, SERVICE_ROLE_KEY } = local();
  const admin = createClient(API_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false } });
  const signIn = async (name: string) => {
    const created = await admin.auth.admin.createUser({ email: `${name}@xtal.local`, password: 'lines-pass-123', email_confirm: true,
                                                        user_metadata: { username: name, invite_code: await addCode(c) } });
    assert.equal(created.error, null);
    await admit(c, created.data.user!.id);
    const api = createClient(API_URL, ANON_KEY, { auth: { persistSession: false } });
    assert.equal((await api.auth.signInWithPassword({ email: `${name}@xtal.local`, password: 'lines-pass-123' })).error, null);
    return { id: created.data.user!.id, api };
  };
  const dan = await signIn('line_dan');
  const eve = await signIn('line_eve');
  await rise();
  const price = String(await near(T, 90n));
  const placed = await dan.api.rpc('place_price_line', { p_ticker_id: T, p_kind: 'buy_limit', p_price_e8: price, p_amount: '500' });
  assert.equal(placed.error, null);
  const second = await dan.api.rpc('place_price_line', { p_ticker_id: T, p_kind: 'buy_limit', p_price_e8: '1', p_amount: '500' });
  assert.equal((await dan.api.rpc('place_price_line', { p_ticker_id: T, p_kind: 'stop_loss', p_price_e8: '1', p_amount: '1' })).error?.message, 'INSUFFICIENT_HOLDINGS');
  await fall();
  const m = await eve.api.rpc('get_market', { p_since: null });
  assert.equal(m.error, null);
  assert.equal(m.data.me.cash, '10000', 'the poller sees their own wallet');
  assert.equal((await eve.api.rpc('get_price_lines')).data.lines.length, 0);
  assert.equal((await eve.api.rpc('cancel_price_line', { p_line_id: second.data.id })).error?.message, 'LINE_NOT_FOUND');
  const list = await dan.api.rpc('get_price_lines');
  assert.equal(list.data.max_open, 5);
  assert.deepEqual(list.data.lines.map((l: Line) => [l.id, l.status]), [[second.data.id, 'open'], [placed.data.id, 'filled']]);
  assert.equal((await dan.api.rpc('get_market', { p_since: null })).data.me.cash, '9500');
  assert.equal((await dan.api.rpc('cancel_price_line', { p_line_id: second.data.id })).data.reason, 'USER');
  await clean();
});
