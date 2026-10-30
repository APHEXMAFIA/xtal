// lib/economy.ts (browser previews) must match the SQL exactly on random inputs.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import type pg from 'pg';
import { calcBuy, calcSell, changeBps, evaluateTrade, liquidationValue, priceE8 } from '../../lib/economy.ts';
import { closeAll, connect, wipe } from './helpers.ts';

let c: pg.Client;
before(async () => { c = await connect(); await wipe(c); });
after(closeAll);

const N = 10000;
const rnd = (max: bigint) => (BigInt('0x' + randomBytes(8).toString('hex')) % max) + 1n;
const list = (f: () => bigint) => Array.from({ length: N }, f);
const s = (xs: bigint[]) => xs.map(String);

test('calc_buy, calc_sell, liquidation, price and change match SQL on 10,000 random inputs', async () => {
  const cash = list(() => rnd(10n ** 12n)), coins = list(() => rnd(10n ** 15n));
  const amt = list(() => rnd(10n ** 10n)), fee = list(() => rnd(10000n) - 1n);
  const seedCash = list(() => rnd(10n ** 9n)), seedCoins = list(() => rnd(10n ** 12n));
  const { rows } = await c.query(`
    select bu.fee::text bf, bu.net::text bn, bu.coins_out::text bc,
           se.gross::text sg, se.fee::text sf, se.cash_out::text sco,
           xtal_private.liquidation_value(a, b, x)::text liq,
           div(a::numeric * 100000000, b)::text price_e8,
           xtal_private.floor_div((a::numeric * sc - b::numeric * sa) * 10000, b::numeric * sa)::text change
      from unnest($1::bigint[], $2::bigint[], $3::bigint[], $4::bigint[], $5::bigint[], $6::bigint[])
           with ordinality t(a, b, x, f, sa, sc, n)
     cross join lateral xtal_private.calc_buy(a, b, x, f) bu
     cross join lateral xtal_private.calc_sell(a, b, x, f) se
     order by n`, [s(cash), s(coins), s(amt), s(fee), s(seedCash), s(seedCoins)]);
  assert.equal(rows.length, N);
  for (let i = 0; i < N; i++) {
    const r = rows[i];
    const b = calcBuy(cash[i], coins[i], amt[i], fee[i]);
    const sl = calcSell(cash[i], coins[i], amt[i], fee[i]);
    const ctx = `case ${i}: ${cash[i]} ${coins[i]} ${amt[i]} ${fee[i]}`;
    assert.deepEqual([r.bf, r.bn, r.bc], [b.fee, b.net, b.coinsOut].map(String), ctx);
    assert.deepEqual([r.sg, r.sf, r.sco], [sl.gross, sl.fee, sl.cashOut].map(String), ctx);
    assert.equal(r.liq, String(liquidationValue(cash[i], coins[i], amt[i], 100n)), ctx);
    assert.equal(r.price_e8, String(priceE8(cash[i], coins[i])), ctx);
    assert.equal(r.change, String(changeBps(cash[i], coins[i], seedCash[i], seedCoins[i])), ctx);
  }
});

test('evaluate_trade codes and amounts match SQL on 10,000 random trades', async () => {
  const side = Array.from({ length: N }, (_, i) => (i % 2 ? 'buy' : 'sell') as 'buy' | 'sell');
  const cash = list(() => rnd(10n ** 7n)), coins = list(() => rnd(10n ** 9n));
  const amt = list(() => rnd(10n ** 6n)), wallet = list(() => rnd(10n ** 5n)), held = list(() => rnd(10n ** 8n));
  const { rows } = await c.query(`
    select e.code, e.gross::text, e.fee::text, e.net::text, e.coins::text, e.max_cash::text
      from unnest($1::text[], $2::bigint[], $3::bigint[], $4::bigint[], $5::bigint[], $6::bigint[])
           with ordinality t(sd, x, a, b, w, h, n)
     cross join lateral xtal_private.evaluate_trade(sd, x, a, b, w, h) e
     order by n`, [side, s(amt), s(cash), s(coins), s(wallet), s(held)]);
  const rules = { feeBps: 100n, minTrade: 100n, maxTradePctBps: 500n, maxTradeFloor: 10000n }; // test config (helpers.wipe)
  const codes = new Set<string>();
  for (let i = 0; i < N; i++) {
    const e = evaluateTrade(side[i], amt[i], cash[i], coins[i], wallet[i], held[i], rules);
    codes.add(e.code);
    assert.deepEqual(Object.values(rows[i]).map(String),
      [e.code, e.gross, e.fee, e.net, e.coins, e.maxCash].map(String), `case ${i}`);
  }
  assert.ok(codes.size >= 4, [...codes].join());
});
