// Live market: price ticks, polling reads, trade guards, reset, jobs. The engine has its own suite (engine.test.ts).
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import type pg from 'pg';
import { addPlayer, asUser, closeAll, connect, freshSeason, invariants, stageTickers, trade, tradeError, wipe } from './helpers.ts';

let c: pg.Client;
before(async () => { c = await connect(); });
after(async () => {
  await c.query('select xtal_private.admin_schedule_jobs(false)').catch(() => {});
  await closeAll();
});

const cfg = (key: string, value: number | string) =>
  c.query('update public.config set value = $2 where key = $1', [key, value]);
const pools = async () =>
  (await c.query('select ticker_id::text id, cash::text, coins::text from public.pools order by ticker_id')).rows;
const asPlayer = <T>(userId: string | null, sql: string, params: unknown[] = []) =>
  asUser(c, userId, async () => (await c.query(sql, params)).rows[0] as T);

test('players cannot run jobs or see engine state; anon cannot read the market', async () => {
  await freshSeason(c);
  const a = await addPlayer(c, 'sec_a');
  for (const sql of [
    'select xtal_private.advance_market(true)', 'select xtal_private.refresh_leaderboard()',
    'select xtal_private.season_clock()', `select xtal_private.run_job('invariants')`,
    'select xtal_private.admin_schedule_jobs(true)', 'select * from xtal_private.engine_secret',
    'select * from xtal_private.engine_config', 'select * from xtal_private.engine_errors',
    'select * from xtal_private.price_ticks', 'select * from xtal_private.job_heartbeat',
    'update xtal_private.engine_config set engine_enabled = false',
    `update public.config set value = 40 where key = 'FEE_BPS'`,
  ]) {
    await assert.rejects(asUser(c, a, () => c.query(sql)), /permission denied/, sql);
  }
  await assert.rejects(asUser(c, null, () => c.query('select public.get_market(null)')), /permission denied/);
  await assert.rejects(asUser(c, null, () => c.query('select public.get_ticks(1, 0, 10)')), /permission denied/);
});

test('get_market: version-only when unchanged; pools and ticks after a change; catch-up flag only', async () => {
  const { tickers } = await freshSeason(c);
  await cfg('START_BALANCE', 100000); // 1,000 XT: enough for the 510 small buys below
  const a = await addPlayer(c, 'poll_a');
  const m0 = (await asPlayer<{ m: any }>(a, 'select public.get_market(null) m')).m;
  assert.equal(m0.changed, true);
  assert.equal(m0.pools.length, 5);
  assert.deepEqual(m0.ticks, []);
  const same = (await asPlayer<{ m: any }>(a, 'select public.get_market($1) m', [m0.version])).m;
  assert.deepEqual(Object.keys(same).sort(), ['changed', 'events', 'poll_ms', 'regime', 'season', 'server_time', 'version']);
  assert.equal(same.changed, false);
  await trade(c, a, tickers[0], 'buy', '1000');
  await trade(c, a, tickers[1], 'buy', '1000');
  const m1 = (await asPlayer<{ m: any }>(a, 'select public.get_market($1) m', [m0.version])).m;
  assert.equal(m1.ticks.length, 2);
  assert.deepEqual(Object.keys(m1.ticks[0]).sort(), ['at', 'cash', 'catchup', 'coins', 'ticker_id', 'version']);
  assert.ok(!JSON.stringify(m1).includes('engine'));
  assert.equal(BigInt(m1.version), BigInt(m0.version) + 2n);
  await cfg('TRADE_MIN_INTERVAL_MS', 0);
  for (let i = 0; i < 510; i++) await trade(c, a, tickers[i % 5], 'buy', '100');
  const big = (await asPlayer<{ m: any }>(a, 'select public.get_market($1) m', [m0.version])).m;
  assert.equal(big.ticks_truncated, true);
  assert.deepEqual(big.ticks, []);
  const backfill = (await asPlayer<{ t: any[] }>(a, 'select public.get_ticks($1, 0, 2000) t', [tickers[0]])).t;
  assert.ok(backfill.length >= 2);
  assert.ok(backfill.every((t, i) => i === 0 || BigInt(t.version) > BigInt(backfill[i - 1].version)));
  // No account or no live session: the launch gate refuses before any player check.
  await assert.rejects(asPlayer(crypto.randomUUID(), 'select public.get_market(null) m'), /SEASON_CLOSED/);
});

test('min_out rejects a worse fill (SLIPPAGE); one trade per player every 2 seconds', async () => {
  const { tickers } = await freshSeason(c);
  const a = await addPlayer(c, 'guard_a');
  const exec = (amount: string, minOut: string | null) =>
    asPlayer<{ r: any }>(a, 'select public.execute_trade($1, $2, $3, $4) r', [tickers[0], 'buy', amount, minOut]);
  const q = (await asPlayer<{ q: any }>(a, `select public.quote_trade($1, 'buy', 1000) q`, [tickers[0]])).q;
  await assert.rejects(exec('1000', (BigInt(q.coins) + 1n).toString()), /SLIPPAGE/);
  await assert.rejects(exec('1000', '-1'), /INVALID_AMOUNT/);
  assert.equal((await exec('1000', q.coins)).r.coins, q.coins);
  await cfg('TRADE_MIN_INTERVAL_MS', 2000);
  await assert.rejects(exec('500', null), /RATE_LIMITED/);
  await cfg('TRADE_MIN_INTERVAL_MS', 0);
  assert.ok((await exec('500', null)).r.receipt_id);
});

test('start price seeds the pool; reset keeps candles, clears ticks, reuses tickers, refreshes the cache', async () => {
  await wipe(c);
  await cfg('POOL_SEED_CASH', 37500);
  await stageTickers(c, 4, 2345);
  const s1 = String((await c.query(`select xtal_private.admin_start_first_season(now() + interval '1 hour') id`)).rows[0].id);
  const pool = (await c.query('select cash::text, coins::text from public.pools limit 1')).rows[0];
  assert.deepEqual(pool, { cash: '37500', coins: String((37500n * 1000000n) / 2345n) });
  assert.equal((BigInt(pool.cash) * 100000000n / BigInt(pool.coins)) / 10000n, 23n); // ~23.45 XT per coin
  const a = await addPlayer(c, 'reset_x'), b = await addPlayer(c, 'reset_y');
  const live = (await c.query('select id::text, symbol from public.tickers where season_id = $1 order by id', [s1])).rows;
  await trade(c, a, live[0].id, 'buy', '1500');
  await trade(c, b, live[1].id, 'buy', '1000');
  await c.query(`update public.seasons set starts_at = now() - interval '2 hours', ends_at = now() - interval '1 second' where status = 'open'`);
  const r = await c.query(`select xtal_private.run_job('season_clock') r`);
  assert.equal(r.rows[0].r.action, 'reset');
  assert.equal(r.rows[0].r.invariants.ok, true);
  const s2 = r.rows[0].r.new_season_id;
  const reused = (await c.query('select symbol, start_price::text from public.tickers where season_id = $1 order by symbol', [s2])).rows;
  assert.deepEqual(reused.map((t) => t.symbol), live.map((t) => t.symbol).sort());
  assert.ok(reused.every((t) => t.start_price === '2345'));
  assert.equal((await c.query('select count(*) n from xtal_private.price_ticks where season_id = $1', [s1])).rows[0].n, '0');
  assert.ok(Number((await c.query('select count(*) n from xtal_private.price_candles where season_id = $1', [s1])).rows[0].n) >= 1);
  const candles = (await asPlayer<{ c: any[] }>(a, 'select public.get_candles($1, $2) c', [s1, live[0].id])).c;
  assert.ok(BigInt(candles[0].high_e8) >= BigInt(candles[0].low_e8));
  assert.equal((await c.query('select count(*) n from xtal_private.leaderboard_cache where season_id = $1', [s2])).rows[0].n, '2');
  const board = (await asPlayer<any>(a, 'select count(*) n from public.get_leaderboard(null)')).n;
  assert.equal(board, '2');
  const hb = (await c.query(`select last_ok_at is not null ok from xtal_private.job_heartbeat where job = 'season_clock'`)).rows[0];
  assert.equal(hb.ok, true);
  assert.deepEqual(await invariants(c), []);
});

test('a failing job records an error and an alert; a rolled-back season clock does not halt trading', async () => {
  await freshSeason(c);
  const bad = await c.query(`select xtal_private.run_job('nope') r`);
  assert.equal(bad.rows[0].r.ok, false);
  await c.query(`update public.seasons set starts_at = now() - interval '2 hours', ends_at = now() - interval '1 second' where status = 'open'`);
  await stageTickers(c, 3);
  await c.query(`create function pg_temp.boom() returns trigger language plpgsql as $$ begin raise exception 'boom'; end $$`);
  await c.query(`create trigger boom before insert on public.seasons for each row execute function pg_temp.boom()`);
  const r = await c.query(`select xtal_private.run_job('season_clock') r`);
  await c.query('drop trigger boom on public.seasons');
  assert.equal(r.rows[0].r.ok, false);
  assert.equal((await c.query(`select value from public.config where key = 'TRADING_HALTED'`)).rows[0].value, '0');
  assert.equal((await c.query(`select count(*) n from public.seasons where status = 'open'`)).rows[0].n, '1'); // rolled back whole
  const alerts = (await c.query(`select detail->>'job' job from xtal_private.admin_alerts where kind = 'job_failed' order by id`)).rows;
  assert.deepEqual(alerts.map((x) => x.job), ['nope', 'season_clock']);
  const status = (await c.query('select xtal_private.admin_status() s')).rows[0].s;
  assert.equal(status.trading_halted, false);
  assert.ok(status.jobs.find((j: any) => j.job === 'season_clock').last_error);
  assert.equal(status.engine_enabled, false); // test default; the engine suite turns it on
});

test('first season helper: next Sunday 6 PM Los Angeles, DST-aware', async () => {
  const r = (await c.query(`select xtal_private.next_sunday_6pm('2026-10-27 19:00:00+00') a,
                                   xtal_private.next_sunday_6pm('2026-11-02 02:00:00+00') b,
                                   xtal_private.next_sunday_6pm('2026-10-25 20:00:00+00') c`)).rows[0];
  assert.equal(r.a.toISOString(), '2026-11-02T02:00:00.000Z'); // Sun Nov 1 18:00 PST (after DST ends)
  assert.equal(r.b.toISOString(), '2026-11-09T02:00:00.000Z'); // exactly at the boundary -> next week
  assert.equal(r.c.toISOString(), '2026-10-26T01:00:00.000Z'); // Sun Oct 25 18:00 PDT
});

test('jobs can be scheduled and removed through pg_cron', async () => {
  const on = (await c.query('select xtal_private.admin_schedule_jobs(true) r')).rows[0].r;
  assert.deepEqual(on.scheduled, ['xtal-cleanup', 'xtal-invariants', 'xtal-season-clock']); // no engine or leaderboard cron
  const off = (await c.query('select xtal_private.admin_schedule_jobs(false) r')).rows[0].r;
  assert.deepEqual(off.scheduled, []);
});

test('1,500 XT pools: an 8 XT buy moves the price about 1%, a whole 50 XT balance about 7%', async () => {
  await wipe(c);
  await cfg('POOL_SEED_CASH', 150000);
  await cfg('TRADE_MIN_INTERVAL_MS', 0);
  await stageTickers(c, 2, 125); // 1.25 XT per coin, like GOOB
  await c.query(`select xtal_private.admin_start_first_season(now() + interval '1 hour')`);
  const live = (await c.query(`select t.id::text from public.tickers t join public.seasons s on s.id = t.season_id
                                where s.status = 'open' order by t.id`)).rows.map((r) => r.id);
  const price = async (id: string) => {
    const p = (await c.query('select cash, coins from public.pools where ticker_id = $1', [id])).rows[0];
    return Number(p.cash) / Number(p.coins);
  };
  const moveBps = async (id: string, user: string, amount: string) => {
    const before = await price(id);
    await trade(c, user, id, 'buy', amount);
    return Math.round(((await price(id)) / before - 1) * 10000);
  };
  assert.equal((await c.query('select seed_cash::text s from public.pools where ticker_id = $1', [live[0]])).rows[0].s, '150000');
  const small = await moveBps(live[0], await addPlayer(c, 'deep_a'), '800');
  assert.ok(small >= 95 && small <= 115, `8 XT buy moved ${small} bps`);
  const allIn = await moveBps(live[1], await addPlayer(c, 'deep_b'), '5000');
  assert.ok(allIn >= 640 && allIn <= 700, `50 XT buy moved ${allIn} bps`);
  assert.deepEqual(await invariants(c), []);
});
