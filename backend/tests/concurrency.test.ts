// Concurrent operations, each on its own database session.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import type pg from 'pg';
import { addPlayer, closeAll, connect, freshSeason, invariants, trade } from './helpers.ts';

let c: pg.Client;
let pool: pg.Client[];
before(async () => {
  c = await connect();
  pool = await Promise.all(Array.from({ length: 40 }, connect));
});
after(closeAll);

async function attempt(k: pg.Client, user: string, ticker: string, side: string, amount: string) {
  try { return { ok: true as const, r: await trade(k, user, ticker, side, amount) }; }
  catch (e: any) { return { ok: false as const, code: e.message as string }; }
}

test('one wallet, 40 concurrent buys: no overspend, exactly 20 fills', async () => {
  const { tickers } = await freshSeason(c);
  const p = await addPlayer(c, 'spender');
  const res = await Promise.all(Array.from({ length: 40 }, (_, i) => attempt(pool[i], p, tickers[i % 5], 'buy', '500')));
  assert.deepEqual([...new Set(res.filter((r) => !r.ok).map((r) => !r.ok && r.code))], ['INSUFFICIENT_CASH']);
  assert.equal(res.filter((r) => r.ok).length, 20);
  assert.equal((await c.query('select cash from public.wallets where user_id = $1', [p])).rows[0].cash, '0');
  assert.deepEqual(await invariants(c), []);
});

test('one holding, concurrent sells: never sells more than held', async () => {
  const { tickers } = await freshSeason(c);
  const p = await addPlayer(c, 'seller');
  const b = await trade(c, p, tickers[0], 'buy', '5000');
  const chunk = (BigInt(b.coins) / 4n).toString();
  const res = await Promise.all(Array.from({ length: 12 }, (_, i) => attempt(pool[i], p, tickers[0], 'sell', chunk)));
  assert.deepEqual([...new Set(res.filter((r) => !r.ok).map((r) => !r.ok && r.code))], ['INSUFFICIENT_HOLDINGS']);
  assert.equal(res.filter((r) => r.ok).length, 4);
  assert.deepEqual(await invariants(c), []);
});

test('20 players x 15 mixed trades across 5 tickers: invariants hold, no deadlocks', async () => {
  const { tickers } = await freshSeason(c);
  const players = [];
  for (let i = 0; i < 20; i++) players.push(await addPlayer(c, `mixer_${i}`));
  const errors: string[] = [];
  await Promise.all(players.map(async (p, i) => {
    const k = pool[i];
    for (let j = 0; j < 15; j++) {
      const t = tickers[(i + j) % 5];
      const r = j % 3 === 2
        ? await attempt(k, p, t, 'sell', String(1000 + j * 997))
        : await attempt(k, p, t, 'buy', String(100 + ((i * 31 + j * 17) % 900)));
      if (!r.ok) errors.push(r.code);
    }
  }));
  const unexpected = errors.filter((e) => !['INSUFFICIENT_HOLDINGS', 'BELOW_MINIMUM', 'INSUFFICIENT_CASH'].includes(e));
  assert.deepEqual(unexpected, []);
  assert.ok((await c.query(`select count(*) n from public.ledger where type in ('buy','sell')`)).rows[0].n > 150);
  assert.deepEqual(await invariants(c), []);
});

test('halt during concurrent trading: nothing executes after the halt commits', async () => {
  const { tickers } = await freshSeason(c);
  const players = [];
  for (let i = 0; i < 10; i++) players.push(await addPlayer(c, `halt_${i}`));
  let haltedAtLedgerId: bigint | null = null;
  const trading = Promise.all(players.map(async (p, i) => {
    for (let j = 0; j < 20; j++) await attempt(pool[i], p, tickers[j % 5], 'buy', '100');
  }));
  await new Promise((r) => setTimeout(r, 40));
  await c.query('select xtal_private.admin_set_trading_halted(true)');
  haltedAtLedgerId = BigInt((await c.query('select max(id) m from public.ledger')).rows[0].m);
  await trading;
  const after = BigInt((await c.query('select max(id) m from public.ledger')).rows[0].m);
  assert.equal(after, haltedAtLedgerId);
  assert.deepEqual(await invariants(c), []);
});

test('ticker unapproval during concurrent trading: no fills on it afterwards', async () => {
  const { tickers } = await freshSeason(c);
  const players = [];
  for (let i = 0; i < 10; i++) players.push(await addPlayer(c, `unap_${i}`));
  const trading = Promise.all(players.map(async (p, i) => {
    for (let j = 0; j < 15; j++) await attempt(pool[i], p, tickers[0], 'buy', '100');
  }));
  await new Promise((r) => setTimeout(r, 30));
  await c.query('select xtal_private.admin_set_ticker_approved($1, false)', [tickers[0]]);
  const cutoff = (await c.query('select max(id) m from public.ledger')).rows[0].m;
  await trading;
  assert.equal((await c.query('select max(id) m from public.ledger')).rows[0].m, cutoff);
  assert.deepEqual(await invariants(c), []);
});
