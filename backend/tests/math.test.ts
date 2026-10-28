import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import type pg from 'pg';
import { closeAll, connect, ref } from './helpers.ts';

let c: pg.Client;
before(async () => { c = await connect(); });
after(closeAll);

const MAX = 9223372036854775807n;

async function sqlBuy(cash: bigint, coins: bigint, amt: bigint, fee = 100n) {
  const r = (await c.query('select * from xtal_private.calc_buy($1,$2,$3,$4)', [cash, coins, amt, fee].map(String))).rows[0];
  return { fee: BigInt(r.fee), net: BigInt(r.net), coinsOut: BigInt(r.coins_out) };
}
async function sqlSell(cash: bigint, coins: bigint, s: bigint, fee = 100n) {
  const r = (await c.query('select * from xtal_private.calc_sell($1,$2,$3,$4)', [cash, coins, s, fee].map(String))).rows[0];
  return { gross: BigInt(r.gross), fee: BigInt(r.fee), cashOut: BigInt(r.cash_out) };
}

test('buy matches the spec on hand-computed vectors', async () => {
  // c=100: fee=ceil(1)=1, net=99, coins=floor(1e6*99/100099)=989
  assert.deepEqual(await sqlBuy(100000n, 1000000n, 100n), { fee: 1n, net: 99n, coinsOut: 989n });
  // c=101: fee=ceil(1.01)=2 (fee rounds up, favoring the pool)
  assert.deepEqual(await sqlBuy(100000n, 1000000n, 101n), { fee: 2n, net: 99n, coinsOut: 989n });
  // c=5000: fee=50, net=4950, coins=floor(4950e6/104950)=47165
  assert.deepEqual(await sqlBuy(100000n, 1000000n, 5000n), { fee: 50n, net: 4950n, coinsOut: 47165n });
});

test('sell matches the spec on hand-computed vectors', async () => {
  // s=10000: gross=floor(1e5*1e4/1.01e6)=990, fee=ceil(9.9)=10, out=980
  assert.deepEqual(await sqlSell(100000n, 1000000n, 10000n), { gross: 990n, fee: 10n, cashOut: 980n });
  // s=1: gross=floor(1e5/1000001)=0 -> zero output
  assert.deepEqual(await sqlSell(100000n, 1000000n, 1n), { gross: 0n, fee: 0n, cashOut: 0n });
});

test('SQL math equals BigInt reference across random and extreme inputs', async () => {
  const cases: [bigint, bigint, bigint][] = [
    [MAX / 2n, MAX / 2n, MAX / 4n], // intermediates exceed 2^63
    [MAX, MAX, MAX],
    [1n, MAX, MAX - 1n],
    [MAX, 1n, 1n],
    [3n, 7n, 2n],
  ];
  let seed = 12345n;
  const rnd = (bits: bigint) => { seed = (seed * 6364136223846793005n + 1442695040888963407n) & ((1n << 64n) - 1n); return (seed % (1n << bits)) + 1n; };
  for (let i = 0; i < 300; i++) {
    const bits = [10n, 20n, 40n, 62n][i % 4];
    cases.push([rnd(bits), rnd(bits), rnd(bits)]);
  }
  for (const [cash, coins, amt] of cases) {
    for (const feeBps of [0n, 1n, 100n, 9999n]) {
      assert.deepEqual(await sqlBuy(cash, coins, amt, feeBps), ref.buy(cash, coins, amt, feeBps), `buy ${cash} ${coins} ${amt} ${feeBps}`);
      assert.deepEqual(await sqlSell(cash, coins, amt, feeBps), ref.sell(cash, coins, amt, feeBps), `sell ${cash} ${coins} ${amt} ${feeBps}`);
    }
  }
});

test('floor_div rounds toward negative infinity', async () => {
  const r = (await c.query(`select xtal_private.floor_div(-1, 10000) a, xtal_private.floor_div(-10000, 10000) b,
                                   xtal_private.floor_div(1, 10000) c, xtal_private.floor_div(-19999, 10000) d`)).rows[0];
  assert.deepEqual([r.a, r.b, r.c, r.d], ['-1', '-1', '0', '-2']);
});

test('constant product never decreases (rounding favors the pool)', async () => {
  let cash = 100000n, coins = 1000000n;
  for (let i = 0; i < 200; i++) {
    const k = cash * coins;
    if (i % 2 === 0) {
      const b = await sqlBuy(cash, coins, 100n + BigInt(i) * 17n);
      cash += b.net; coins -= b.coinsOut;
    } else {
      const s = await sqlSell(cash, coins, 1000n + BigInt(i) * 331n);
      cash -= s.gross; coins += 1000n + BigInt(i) * 331n;
    }
    assert.ok(cash * coins >= k, `k decreased at step ${i}`);
  }
});
