import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import type pg from 'pg';
import { addPlayer, asUser, closeAll, connect, freshSeason, invariants, trade, tradeError } from './helpers.ts';

// Sell cooldown and price-band pause (20261031000000_sell_cooldown_price_band.sql).
let c: pg.Client;
let tickers: string[];
let alice: string, bob: string;
before(async () => { c = await connect(); });
after(closeAll);
beforeEach(async () => {
  ({ tickers } = await freshSeason(c));
  alice = await addPlayer(c, 'alice_pg');
  bob = await addPlayer(c, 'bob_pg');
});

const setCfg = (key: string, value: number) => c.query(`update public.config set value = $2 where key = $1`, [key, value]);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const quote = (userId: string, tickerId: string, side: string, amount: string) =>
  asUser(c, userId, async () => (await c.query('select public.quote_trade($1, $2, $3) q', [tickerId, side, amount])).rows[0].q);
const pausedUntil = async (tickerId: string) =>
  (await c.query(`select coalesce(paused_until > now(), false) paused from public.pools where ticker_id = $1`, [tickerId])).rows[0].paused;
// A price record from before the band window, at the current pool price.
const oldTick = (tickerId: string) => c.query(`
  insert into xtal_private.price_ticks (version, season_id, ticker_id, cash, coins, source, created_at)
  select -p.ticker_id, p.season_id, p.ticker_id, p.cash, p.coins, 'seed', now() - interval '10 minutes'
    from public.pools p where p.ticker_id = $1`, [tickerId]);

test('sell cooldown: a coin cannot be sold until the cooldown after its latest buy', async () => {
  await setCfg('SELL_COOLDOWN_SECONDS', 1);
  const b = await trade(c, alice, tickers[0], 'buy', '1000');
  assert.equal(await tradeError(c, alice, tickers[0], 'sell', b.holding_coins), 'SELL_COOLDOWN');
  const q = await quote(alice, tickers[0], 'sell', b.holding_coins);
  assert.equal(q.code, 'SELL_COOLDOWN');
  assert.ok(Date.parse(q.sellable_at) > Date.now() - 5000);
  const snap = await asUser(c, alice, async () => (await c.query('select public.get_snapshot() s')).rows[0].s);
  assert.ok(snap.holdings.find((h: any) => h.ticker_id === tickers[0]).sellable_at);
  // other players and other coins are unaffected; buying more is allowed
  await trade(c, alice, tickers[0], 'buy', '100');
  const other = await trade(c, bob, tickers[0], 'buy', '1000');
  assert.equal(other.side, 'buy');
  await sleep(1100);
  const s = await trade(c, alice, tickers[0], 'sell', String(BigInt(b.holding_coins) / 2n));
  assert.equal(s.side, 'sell');
  assert.deepEqual(await invariants(c), []);
});

test('price band: a trade that moves a coin past the band stands, then the coin pauses for everyone', async () => {
  await setCfg('PRICE_BAND_BPS', 1500);
  await setCfg('PRICE_BAND_PAUSE_SECONDS', 2);
  await oldTick(tickers[0]);
  // 10000 into a 100000 pool raises the price about 21%
  const big = await trade(c, alice, tickers[0], 'buy', '10000');
  assert.equal(big.side, 'buy');
  assert.equal(await pausedUntil(tickers[0]), true);
  assert.equal(await tradeError(c, bob, tickers[0], 'buy', '100'), 'TICKER_PAUSED');
  assert.equal((await quote(bob, tickers[0], 'buy', '100')).code, 'TICKER_PAUSED');
  // other coins keep trading
  await trade(c, bob, tickers[1], 'buy', '100');
  assert.equal(await pausedUntil(tickers[1]), false);
  const m = await asUser(c, bob, async () => (await c.query('select public.get_market(0) m')).rows[0].m);
  assert.ok(m.pools.find((p: any) => p.ticker_id === tickers[0]).paused_until);
  await sleep(2100);
  // after the pause, the reference is the price at the end of the pause, so a small trade does not re-pause
  await trade(c, bob, tickers[0], 'buy', '100');
  assert.equal(await pausedUntil(tickers[0]), false);
  assert.deepEqual(await invariants(c), []);
});

test('price band: a move inside the band does not pause; 0 disables the rule', async () => {
  await setCfg('PRICE_BAND_BPS', 2500);
  await oldTick(tickers[0]);
  await trade(c, alice, tickers[0], 'buy', '10000'); // about +21%
  assert.equal(await pausedUntil(tickers[0]), false);
  await setCfg('PRICE_BAND_BPS', 0);
  await oldTick(tickers[1]);
  await trade(c, bob, tickers[1], 'buy', '10000');
  assert.equal(await pausedUntil(tickers[1]), false);
});
