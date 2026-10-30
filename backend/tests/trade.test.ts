import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import type pg from 'pg';
import { addPlayer, closeAll, connect, freshSeason, invariants, ref, trade, tradeError } from './helpers.ts';

let c: pg.Client;
let tickers: string[];
let alice: string;
before(async () => { c = await connect(); });
after(closeAll);
beforeEach(async () => {
  ({ tickers } = await freshSeason(c));
  alice = await addPlayer(c, 'alice_t');
});

async function state(userId: string, tickerId: string) {
  const r = (await c.query(`select
      (select cash from public.wallets where user_id = $1) as wallet,
      (select coins from public.holdings where user_id = $1 and ticker_id = $2) as held,
      (select cash from public.pools where ticker_id = $2) as pool_cash,
      (select coins from public.pools where ticker_id = $2) as pool_coins,
      (select count(*) from public.ledger) as ledger_rows`, [userId, tickerId])).rows[0];
  return r as Record<string, string | null>;
}

test('new player receives exactly one START_BALANCE grant', async () => {
  const s = await state(alice, tickers[0]);
  assert.equal(s.wallet, '10000');
  const g = await c.query(`select cash_delta from public.ledger where user_id = $1 and type = 'grant'`, [alice]);
  assert.deepEqual(g.rows, [{ cash_delta: '10000' }]);
});

test('buy updates pool, wallet, holdings and ledger exactly per spec', async () => {
  const r = await trade(c, alice, tickers[0], 'buy', '1000');
  const e = ref.buy(100000n, 1000000n, 1000n);
  assert.equal(r.side, 'buy');
  assert.equal(r.gross_cash, '1000');
  assert.equal(r.fee, String(e.fee));
  assert.equal(r.net_cash, String(e.net));
  assert.equal(r.coins, String(e.coinsOut));
  assert.equal(r.wallet_cash, '9000');
  assert.equal(r.holding_coins, String(e.coinsOut));
  assert.equal(r.pool_cash, String(100000n + e.net));
  assert.equal(r.pool_coins, String(1000000n - e.coinsOut));
  assert.match(r.receipt_id, /^\d+$/);
  const l = (await c.query(`select * from public.ledger where id = $1`, [r.receipt_id])).rows[0];
  assert.deepEqual([l.type, l.cash_delta, l.coin_delta, l.fee, l.pool_cash_delta, l.pool_coin_delta],
    ['buy', '-1000', String(e.coinsOut), String(e.fee), String(e.net), String(-e.coinsOut)]);
  assert.deepEqual(await invariants(c), []);
});

test('sell after buy matches spec; fees are burned; invariant holds', async () => {
  const b = await trade(c, alice, tickers[0], 'buy', '5000');
  const pc = BigInt(b.pool_cash), pk = BigInt(b.pool_coins);
  const s = await trade(c, alice, tickers[0], 'sell', b.coins);
  const e = ref.sell(pc, pk, BigInt(b.coins));
  assert.equal(s.gross_cash, String(e.gross));
  assert.equal(s.fee, String(e.fee));
  assert.equal(s.net_cash, String(e.cashOut));
  assert.equal(s.wallet_cash, String(5000n + e.cashOut));
  assert.equal(s.holding_coins, '0');
  const burned = (await c.query(`select sum(fee) s from public.ledger`)).rows[0].s;
  assert.equal(burned, String(BigInt(b.fee) + e.fee));
  assert.deepEqual(await invariants(c), []);
});

test('limits: MIN_TRADE and 5% cap on the provisional pre-fee cash basis', async () => {
  // buy basis = gross spend; cap = max(floor(100000 * 500 / 10000), START_BALANCE) = 5000 with a small floor
  await c.query(`update public.config set value = 3000 where key = 'START_BALANCE'`);
  assert.equal(await tradeError(c, alice, tickers[0], 'buy', '99'), 'BELOW_MINIMUM');
  assert.equal(await tradeError(c, alice, tickers[0], 'buy', '5001'), 'ABOVE_MAXIMUM');
  await trade(c, alice, tickers[0], 'buy', '100');
  await trade(c, alice, tickers[1], 'buy', '5000');
  // sell basis = gross cash leaving the pool
  const held = (await state(alice, tickers[1])).held!;
  const pool = await state(alice, tickers[1]);
  // find a coin amount whose gross is 99 (below min) by search
  let lo = 1n;
  while (ref.sell(BigInt(pool.pool_cash!), BigInt(pool.pool_coins!), lo).gross < 99n) lo += 50n;
  while (ref.sell(BigInt(pool.pool_cash!), BigInt(pool.pool_coins!), lo).gross > 99n) lo -= 1n;
  assert.equal(await tradeError(c, alice, tickers[1], 'sell', String(lo)), 'BELOW_MINIMUM');
  assert.equal(await tradeError(c, alice, tickers[1], 'sell', String(BigInt(held) + 1n)), 'INSUFFICIENT_HOLDINGS');
});

test('cap never stops a trade up to the starting balance, even in a small pool', async () => {
  // START_BALANCE 10000 (test config) exceeds 5% of the 100000 pool, so the floor sets the cap.
  assert.equal(await tradeError(c, alice, tickers[0], 'buy', '10001'), 'ABOVE_MAXIMUM');
  const r = await trade(c, alice, tickers[0], 'buy', '10000');
  assert.equal(r.wallet_cash, '0');
  // the same floor applies to selling everything back
  const sold = await trade(c, alice, tickers[0], 'sell', r.holding_coins);
  assert.equal(sold.holding_coins, '0');
  assert.deepEqual(await invariants(c), []);
});

test('rejects malformed, unsupported and unauthorized input with no partial change', async () => {
  const before = await state(alice, tickers[0]);
  assert.equal(await tradeError(c, alice, tickers[0], 'buy', '0'), 'INVALID_AMOUNT');
  assert.equal(await tradeError(c, alice, tickers[0], 'buy', '-5'), 'INVALID_AMOUNT');
  assert.equal(await tradeError(c, alice, tickers[0], 'short', '500'), 'INVALID_SIDE');
  assert.equal(await tradeError(c, alice, '999999', 'buy', '500'), 'TICKER_UNAVAILABLE');
  assert.match(await tradeError(c, alice, tickers[0], 'buy', '9223372036854775808'), /out of range/);
  assert.match(await tradeError(c, alice, tickers[0], 'buy', '1.5'), /invalid input syntax/);
  assert.equal(await tradeError(c, alice, tickers[0], 'sell', '500'), 'INSUFFICIENT_HOLDINGS');
  // spend down then overspend
  for (let i = 0; i < 2; i++) await trade(c, alice, tickers[i], 'buy', '5000');
  assert.equal(await tradeError(c, alice, tickers[2], 'buy', '100'), 'INSUFFICIENT_CASH');
  const nobody = '00000000-0000-0000-0000-00000000dead';
  assert.equal(await tradeError(c, nobody, tickers[0], 'buy', '500'), 'NOT_A_PLAYER');
  const after = await state(alice, tickers[3]);
  assert.equal(after.wallet, '0');
  assert.equal(before.ledger_rows, String(Number(after.ledger_rows) - 2));
  assert.deepEqual(await invariants(c), []);
});

test('unapproved ticker, halted trading and closed season are rejected', async () => {
  await c.query(`select xtal_private.admin_set_ticker_approved($1, false)`, [tickers[0]]);
  assert.equal(await tradeError(c, alice, tickers[0], 'buy', '500'), 'TICKER_UNAVAILABLE');
  await c.query(`select xtal_private.admin_set_trading_halted(true)`);
  assert.equal(await tradeError(c, alice, tickers[1], 'buy', '500'), 'TRADING_HALTED');
  const resume = (await c.query(`select xtal_private.admin_set_trading_halted(false) r`)).rows[0].r;
  assert.equal(resume.ok, true);
  await trade(c, alice, tickers[1], 'buy', '500');
  await c.query(`update public.seasons set ends_at = now() - interval '1 second', starts_at = now() - interval '1 hour'`);
  assert.equal(await tradeError(c, alice, tickers[1], 'buy', '500'), 'SEASON_CLOSED');
});

test('quote equals execution for the same state and never writes', async () => {
  const quote = await (async () => {
    await c.query('begin');
    await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: alice })]);
    await c.query('set local role authenticated');
    const r = (await c.query(`select public.quote_trade($1, 'buy', 2500) r`, [tickers[0]])).rows[0].r;
    await c.query('commit');
    return r;
  })();
  const rows = (await c.query('select count(*) n from public.ledger')).rows[0].n;
  const exec = await trade(c, alice, tickers[0], 'buy', '2500');
  assert.equal(quote.ok, true);
  for (const k of ['gross_cash', 'fee', 'net_cash', 'coins']) assert.equal(quote[k], exec[k], k);
  assert.equal(Number((await c.query('select count(*) n from public.ledger')).rows[0].n), Number(rows) + 1);
});

test('snapshot and leaderboard use liquidation quotes, not spot price', async () => {
  const b = await trade(c, alice, tickers[0], 'buy', '5000');
  const bob = await addPlayer(c, 'bob_t');
  void bob;
  await c.query('begin');
  await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: alice })]);
  await c.query('set local role authenticated');
  const snap = (await c.query('select public.get_snapshot() s')).rows[0].s;
  const lb = (await c.query('select * from public.get_leaderboard()')).rows;
  await c.query('commit');
  const liq = ref.sell(BigInt(b.pool_cash), BigInt(b.pool_coins), BigInt(b.coins)).cashOut;
  const nw = 5000n + liq;
  assert.equal(snap.player.net_worth, String(nw));
  assert.equal(snap.holdings[0].liquidation_value, String(liq));
  const pct = ((nw - 10000n) * 10000n) / 10000n; // nw < start, so exact floor below
  const expectPct = (nw - 10000n) * 10000n % 10000n === 0n ? pct : pct - 1n;
  assert.equal(snap.player.pct_return_bps, String(expectPct));
  assert.equal(snap.season.status, 'open');
  assert.equal(snap.player.last_receipt_id, b.receipt_id);
  // bob (0 bps) ranks above alice (negative after fees + slippage)
  assert.deepEqual(lb.map((r) => [r.rank, r.username, r.is_you]), [['1', 'bob_t', false], ['2', 'alice_t', true]]);
  assert.ok(!('user_id' in lb[0]) && !('net_worth' in lb[0]));
  // change since season start: floor((price/seed_price - 1) * 10000), exact
  const t0 = snap.tickers.find((t: any) => t.id === tickers[0]);
  const num = (BigInt(b.pool_cash) * 1000000n - BigInt(b.pool_coins) * 100000n) * 10000n;
  const den = BigInt(b.pool_coins) * 100000n;
  const floorDiv = num / den - (num % den !== 0n && num < 0n ? 1n : 0n);
  assert.equal(t0.change_bps, String(floorDiv));
  assert.ok(BigInt(t0.change_bps) > 0n, 'buying raises the price');
  const untouched = snap.tickers.find((t: any) => t.id === tickers[1]);
  assert.deepEqual([untouched.change_bps, untouched.seed_cash, untouched.seed_coins], ['0', '100000', '1000000']);
  const grants = (await c.query(`select has_function_privilege('anon', 'public.get_snapshot()', 'EXECUTE') anon,
    has_function_privilege('authenticated', 'public.get_snapshot()', 'EXECUTE') auth`)).rows[0];
  assert.deepEqual(grants, { anon: false, auth: true });
});
