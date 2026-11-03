// Comeback floor (migration 20261103200000_comeback_floor): below COMEBACK_FLOOR_CASH of net worth, a player can
// top back up to it once per Los Angeles day; the top-up is counted as starting money. Disposable stack only.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import type pg from 'pg';
import { addPlayer, asUser, closeAll, connect, forgetSession, freshSeason, invariants, trade } from './helpers.ts';

let c: pg.Client;
before(async () => { c = await connect(); });
after(closeAll);

type Status = { enabled: boolean; floor: string; netWorth?: string; claimedToday?: boolean; eligible?: boolean; amount?: string; nextAt?: string };
const one = (uid: string | null, sql: string, params: unknown[] = []) =>
  asUser(c, uid, async () => (await c.query(sql, params)).rows[0]?.r);
const status = (uid: string) => one(uid, 'select public.get_comeback() r') as Promise<Status>;
const claim = (uid: string) => one(uid, 'select public.claim_comeback() r') as Promise<Record<string, string>>;
const err = async (p: Promise<unknown>) => { try { await p; } catch (e: any) { return e.message as string; } return 'NO_ERROR'; };
const q1 = async (sql: string, params: unknown[] = []) => (await c.query(sql, params)).rows[0];
const setCfg = (key: string, value: number) => c.query(`update public.config set value = $2 where key = $1`, [key, value]);
const standing = async (uid: string) =>
  q1(`select net_worth::text nw, start_cash::text sc, pct_return_bps::text pct from xtal_private.season_standings($1) where user_id = $2`, [season, uid]);

let season: string, tickers: string[];
beforeEach(async () => {
  const w = await freshSeason(c, 2);
  season = w.seasonId; tickers = w.tickers;
});

// A player who joins with `start` cash (hundredths of XT).
async function playerWith(name: string, start: number) {
  await setCfg('START_BALANCE', start);
  const id = await addPlayer(c, name);
  await setCfg('START_BALANCE', 10000);
  return id;
}

test('access: anon cannot call it, a revoked session is refused, the claims table and comeback rows are off limits', async () => {
  const p = await playerWith('cb_access', 900);
  for (const sql of ['select public.get_comeback()', 'select public.claim_comeback()']) {
    assert.match(await err(one(null, sql)), /permission denied/, sql);
  }
  assert.match(await err(one(p, 'select count(*) r from xtal_private.comeback_claims')), /permission denied/);
  assert.match(await err(one(p, 'select xtal_private.player_net_worth(auth.uid(), 1) r')), /permission denied/);
  assert.match(await err(one(p, `insert into public.ledger (season_id, user_id, type, cash_delta, coin_delta, fee, pool_cash_delta, pool_coin_delta)
                                   values (${season}, auth.uid(), 'comeback', 100, 0, 0, 0, 0) returning 1 r`)), /permission denied/);
  forgetSession(p);
  assert.equal(await err(claim(p)), 'NOT_AUTHENTICATED');
  assert.equal(await err(status(p)), 'NOT_AUTHENTICATED');
});

test('a player below the floor gets exactly the difference, as cash and as starting money, with one ledger row', async () => {
  const p = await playerWith('cb_basic', 900);
  const before = await status(p);
  assert.equal(before.enabled, true);
  assert.equal(before.floor, '1000');
  assert.equal(before.netWorth, '900');
  assert.equal(before.eligible, true);
  assert.equal(before.amount, '100');
  const r = await claim(p);
  assert.equal(r.amount, '100');
  assert.equal(r.walletCash, '1000');
  assert.equal(r.startCash, '1000');
  assert.equal(r.netWorth, '1000');
  const w = await q1(`select cash::text, start_cash::text from public.wallets where user_id = $1`, [p]);
  assert.deepEqual([w.cash, w.start_cash], ['1000', '1000']);
  const l = await q1(`select type, cash_delta::text, ticker_id, coin_delta::text, fee::text, pool_cash_delta::text, step_no, jump_idx
                        from public.ledger where user_id = $1 and type = 'comeback'`, [p]);
  assert.deepEqual([l.type, l.cash_delta, l.ticker_id, l.coin_delta, l.fee, l.pool_cash_delta, l.step_no, l.jump_idx],
                   ['comeback', '100', null, '0', '0', '0', null, null]);
  const claimRow = await q1(`select amount::text, net_worth_before::text, la_day::text,
                                    (now() at time zone 'America/Los_Angeles')::date::text today from xtal_private.comeback_claims where user_id = $1`, [p]);
  assert.deepEqual([claimRow.amount, claimRow.net_worth_before, claimRow.la_day], ['100', '900', claimRow.today]);
  const after = await status(p);
  assert.equal(after.claimedToday, true);
  assert.equal(after.eligible, false);
  assert.ok(new Date(after.nextAt!).getTime() > Date.now());
  assert.deepEqual(await invariants(c), []);
});

test('coins count: cash below the floor is not enough when holdings bring the total to the floor', async () => {
  const p = await playerWith('cb_holder', 1100);
  await trade(c, p, tickers[0], 'buy', '900');   // 2 XT cash left, the rest in coins
  assert.equal((await q1(`select cash::text from public.wallets where user_id = $1`, [p])).cash, '200');
  const s = await status(p);
  assert.ok(BigInt(s.netWorth!) >= 1000n, `net worth ${s.netWorth}`);
  assert.equal(s.eligible, false);
  assert.equal(await err(claim(p)), 'NOT_ELIGIBLE');
  assert.equal((await q1(`select count(*)::int n from public.ledger where type = 'comeback'`)).n, 0);
});

test('with holdings below the floor, the top-up uses the ranking valuation and lands the total exactly on the floor', async () => {
  const p = await playerWith('cb_partial', 1000);
  await trade(c, p, tickers[0], 'buy', '500');   // fees and price impact leave the total just under 10 XT
  const before = await standing(p);
  assert.ok(BigInt(before.nw) < 1000n);
  const r = await claim(p);
  assert.equal(BigInt(r.amount), 1000n - BigInt(before.nw));
  const afterS = await standing(p);
  assert.equal(afterS.nw, '1000');
  assert.equal(afterS.sc, String(1000n + BigInt(r.amount)));
  // Return is measured against everything given: still negative, never better than before the claim.
  assert.equal(BigInt(afterS.pct), (-BigInt(r.amount) * 10000n - (1000n + BigInt(r.amount)) + 1n) / (1000n + BigInt(r.amount)));
  // ...and below a player who simply stayed at the floor with the same start (return 0% here).
  assert.ok(BigInt(afterS.pct) < 0n, afterS.pct);
  assert.deepEqual(await invariants(c), []);
});

test('once per Los Angeles day: a second claim is refused; the next day a player who fell again can claim again', async () => {
  const p = await playerWith('cb_daily', 900);
  await claim(p);
  assert.equal(await err(claim(p)), 'ALREADY_CLAIMED');
  // Lose a little (fees on a round trip), then move yesterday's claim back a day.
  await trade(c, p, tickers[1], 'buy', '500');
  const coins = (await q1(`select coins::text from public.holdings where user_id = $1 and ticker_id = $2`, [p, tickers[1]])).coins;
  await trade(c, p, tickers[1], 'sell', coins);
  assert.equal(await err(claim(p)), 'ALREADY_CLAIMED');
  await c.query(`update xtal_private.comeback_claims set la_day = la_day - 1 where user_id = $1`, [p]);
  const r = await claim(p);
  assert.ok(BigInt(r.amount) > 0n && BigInt(r.amount) < 100n, r.amount);
  assert.equal((await q1(`select count(*)::int n from xtal_private.comeback_claims where user_id = $1`, [p])).n, 2);
  assert.deepEqual(await invariants(c), []);
});

test('refusals: switched off, trading halted, suspended, season over; nothing is written', async () => {
  const p = await playerWith('cb_refuse', 900);
  await setCfg('COMEBACK_FLOOR_CASH', 0);
  assert.equal(await err(claim(p)), 'COMEBACK_OFF');
  assert.equal((await status(p)).enabled, false);
  await setCfg('COMEBACK_FLOOR_CASH', 1000);
  await setCfg('TRADING_HALTED', 1);
  assert.equal(await err(claim(p)), 'TRADING_HALTED');
  await setCfg('TRADING_HALTED', 0);
  await c.query(`update public.profiles set suspended_at = now() where user_id = $1`, [p]);
  assert.equal(await err(claim(p)), 'ACCOUNT_SUSPENDED');
  await c.query(`update public.profiles set suspended_at = null where user_id = $1`, [p]);
  await c.query(`update public.seasons set starts_at = now() - interval '2 hours', ends_at = now() - interval '1 second' where id = $1`, [season]);
  assert.equal(await err(claim(p)), 'SEASON_CLOSED');
  assert.equal((await status(p)).enabled, false);
  assert.equal((await q1(`select count(*)::int n from public.ledger where type = 'comeback'`)).n, 0);
  assert.deepEqual(await invariants(c), []);
});

test('ten simultaneous claims by one player pay out once', async () => {
  const p = await playerWith('cb_race', 900);
  const clients = await Promise.all(Array.from({ length: 10 }, () => connect()));
  const results = await Promise.all(clients.map((k) =>
    asUser(k, p, async () => (await k.query('select public.claim_comeback() r')).rows[0].r).then(() => 'OK', (e) => e.message)));
  assert.equal(results.filter((r) => r === 'OK').length, 1, results.join(','));
  assert.ok(results.filter((r) => r !== 'OK').every((r) => r === 'ALREADY_CLAIMED' || r === 'NOT_ELIGIBLE'), results.join(','));
  assert.equal((await q1(`select cash::text from public.wallets where user_id = $1`, [p])).cash, '1000');
  assert.deepEqual(await invariants(c), []);
});

test('a claim racing the same player\'s trades never deadlocks and keeps the books exact', async () => {
  const p = await playerWith('cb_trade_race', 1000);
  await trade(c, p, tickers[0], 'buy', '500');
  const [k1, k2] = await Promise.all([connect(), connect()]);
  const results = await Promise.all([
    asUser(k1, p, async () => (await k1.query('select public.claim_comeback() r')).rows[0].r).then(() => 'claim', (e) => e.message),
    asUser(k2, p, async () => (await k2.query(`select public.execute_trade($1, 'buy', 100) r`, [tickers[1]])).rows[0].r).then(() => 'trade', (e) => e.message),
  ]);
  assert.ok(!results.some((r) => /deadlock/i.test(r)), results.join(','));
  assert.deepEqual(await invariants(c), []);
});

test('the invariant check catches a comeback row without its claim record, and starting money changed without a row', async () => {
  const p = await playerWith('cb_tamper', 900);
  await claim(p);
  await c.query('begin');
  try {
    await c.query(`delete from xtal_private.comeback_claims where user_id = $1`, [p]);
    assert.ok((await invariants(c) as { check: string }[]).some((v) => v.check === 'comeback_vs_claims'));
  } finally { await c.query('rollback'); }
  await c.query('begin');
  try {
    await c.query(`update public.wallets set start_cash = start_cash + 1 where user_id = $1`, [p]);
    assert.ok((await invariants(c) as { check: string }[]).some((v) => v.check === 'start_cash_vs_grant'));
  } finally { await c.query('rollback'); }
  assert.deepEqual(await invariants(c), []);
});
