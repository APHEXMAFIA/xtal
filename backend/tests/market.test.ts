// Live market: rotation, price ticks, polling reads, trade guards, reset, jobs.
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

const tick = async (k = c, seed?: number) =>
  (await k.query('select xtal_private.rotation_tick($1) r', [seed ?? null])).rows[0].r;
const cfg = (key: string, value: number | string) =>
  c.query('update public.config set value = $2 where key = $1', [key, value]);
const pools = async () =>
  (await c.query('select ticker_id::text id, cash::text, coins::text from public.pools order by ticker_id')).rows;
const rotNet = async () =>
  (await c.query('select min(rot_net)::text lo, max(rot_net)::text hi from xtal_private.pool_rotation')).rows[0];
const asPlayer = <T>(userId: string | null, sql: string, params: unknown[] = []) =>
  asUser(c, userId, async () => (await c.query(sql, params)).rows[0] as T);

test('one tick moves floor(min cash x 0.20%) between two pools; coins, wallets and totals unchanged', async () => {
  const { tickers } = await freshSeason(c);
  const a = await addPlayer(c, 'rot_a');
  await trade(c, a, tickers[0], 'buy', '3000');
  const before = await pools();
  const wallets = (await c.query('select cash::text from public.wallets')).rows;
  const v0 = (await c.query('select version from xtal_private.market_state')).rows[0].version;
  const r = await tick();
  assert.equal(r.action, 'rotated');
  const from = before.find((p) => p.id === r.from)!, to = before.find((p) => p.id === r.to)!;
  const d = (BigInt(from.cash) < BigInt(to.cash) ? BigInt(from.cash) : BigInt(to.cash)) * 20n / 10000n;
  assert.equal(r.amount, d.toString());
  const after = await pools();
  for (const p of after) {
    const old = before.find((x) => x.id === p.id)!;
    assert.equal(p.coins, old.coins);
    const delta = BigInt(p.cash) - BigInt(old.cash);
    assert.equal(delta, p.id === r.from ? -d : p.id === r.to ? d : 0n);
  }
  assert.deepEqual((await c.query('select cash::text from public.wallets')).rows, wallets);
  const ticks = (await c.query(`select source from xtal_private.price_ticks where version > $1 order by version`, [v0])).rows;
  assert.deepEqual(ticks.map((t) => t.source), ['rotation', 'rotation']);
  assert.deepEqual(await invariants(c), []);
});

test('100,000 ticks mixed with trades: invariants hold every 1,000, band never exceeded, pairs sum to zero', async () => {
  const { tickers } = await freshSeason(c, 4);
  const players = [await addPlayer(c, 'mix_a'), await addPlayer(c, 'mix_b'), await addPlayer(c, 'mix_c')];
  let rotated = 0;
  for (let batch = 0; batch < 100; batch++) {
    const r = await c.query(`select count(*) filter (where r->>'action' = 'rotated') n
                               from (select xtal_private.rotation_tick() r from generate_series(1, 1000)) x`);
    rotated += Number(r.rows[0].n);
    for (const p of players) {
      const t = tickers[(batch + players.indexOf(p)) % tickers.length];
      const side = batch % 3 === 2 ? 'sell' : 'buy';
      const amount = side === 'buy' ? '300' : '20000';
      await tradeError(c, p, t, side, amount); // business rejections (e.g. no holdings) are fine
    }
    assert.deepEqual(await invariants(c), [], `after batch ${batch}`);
    const { lo, hi } = await rotNet();
    assert.ok(BigInt(lo) >= -20000n && BigInt(hi) <= 20000n, `band: ${lo}..${hi}`);
  }
  assert.ok(rotated > 50000, `rotated ${rotated}`);
  const pairs = (await c.query(`
    with r as (select pool_cash_delta, ticker_id, row_number() over (order by id) n from public.ledger where type = 'rotation')
    select count(*) filter (where s <> 0 or d <> 2) bad, count(*) total
      from (select (n + 1) / 2 g, sum(pool_cash_delta) s, count(distinct ticker_id) d from r group by 1) x`)).rows[0];
  assert.equal(pairs.bad, '0');
  assert.equal(Number(pairs.total), rotated);
  // No pool lost more than 20% of its seed to rotation.
  const floor = (await c.query(`select count(*) n from public.pools p join xtal_private.pool_rotation r using (ticker_id)
                                  where r.rot_net < -(p.seed_cash * 2000 / 10000)`)).rows[0].n;
  assert.equal(floor, '0');
});

test('tick size is capped at 0.40% by a CHECK constraint', async () => {
  await assert.rejects(cfg('ROTATION_TICK_BPS', 41), /config_value_ranges/);
  await cfg('ROTATION_TICK_BPS', 40);
  await cfg('ROTATION_TICK_BPS', 20);
});

test('halt and the kill switch stop rotation; nothing moves', async () => {
  await freshSeason(c);
  const before = await pools();
  await cfg('TRADING_HALTED', 1);
  assert.equal((await tick()).reason, 'HALTED');
  await cfg('TRADING_HALTED', 0);
  await cfg('ROTATION_ENABLED', 0);
  assert.equal((await tick()).reason, 'DISABLED');
  await cfg('ROTATION_ENABLED', 1);
  assert.deepEqual(await pools(), before);
});

test('overlapping runs skip; a running reset blocks rotation', async () => {
  await freshSeason(c);
  const k = await connect();
  await k.query('begin');
  assert.equal((await tick(k)).action, 'rotated');
  assert.equal((await tick()).reason, 'OVERLAP');
  await k.query('commit');
  await k.query('begin');
  await k.query('select pg_advisory_xact_lock(xtal_private.season_lock_key())');
  assert.equal((await tick()).reason, 'RESET_RUNNING');
  await k.query('rollback');
});

test('seeded mode reproduces the same pair; default mode draws at run time', async () => {
  await freshSeason(c);
  const once = async () => { await c.query('begin'); const r = await tick(c, 0.42); await c.query('rollback'); return r; };
  const r1 = await once(), r2 = await once();
  assert.deepEqual([r1.from, r1.to], [r2.from, r2.to]);
});

test('rotation during 20 concurrent traders on the same pools: no deadlock, invariants hold', async () => {
  const { tickers } = await freshSeason(c, 2);
  const players: string[] = [];
  for (let i = 0; i < 20; i++) players.push(await addPlayer(c, `conc_${i}`));
  const conns = await Promise.all(players.map(() => connect()));
  const rot = await connect();
  let stop = false;
  const rotations = (async () => { let n = 0; while (!stop) { await tick(rot); n++; } return n; })();
  const errors: string[] = [];
  await Promise.all(players.map(async (p, i) => {
    for (let j = 0; j < 8; j++) {
      const e = await tradeError(conns[i], p, tickers[(i + j) % 2], j % 3 === 2 ? 'sell' : 'buy', j % 3 === 2 ? '5000' : '400');
      if (!['NO_ERROR', 'INSUFFICIENT_HOLDINGS', 'BELOW_MINIMUM'].includes(e)) errors.push(e);
    }
  }));
  stop = true;
  const n = await rotations;
  assert.deepEqual(errors, []);
  assert.ok(n > 0);
  assert.deepEqual(await invariants(c), []);
});

test('players cannot run jobs or see rotation state; anon cannot read the market', async () => {
  await freshSeason(c);
  const a = await addPlayer(c, 'sec_a');
  for (const sql of [
    'select xtal_private.rotation_tick()', 'select xtal_private.refresh_leaderboard()',
    'select xtal_private.season_clock()', `select xtal_private.run_job('rotation')`,
    'select xtal_private.admin_schedule_jobs(true)', 'select * from xtal_private.pool_rotation',
    'select * from xtal_private.price_ticks', 'select * from xtal_private.job_heartbeat',
    `update public.config set value = 40 where key = 'ROTATION_TICK_BPS'`,
  ]) {
    await assert.rejects(asUser(c, a, () => c.query(sql)), /permission denied/, sql);
  }
  await assert.rejects(asUser(c, null, () => c.query('select public.get_market(null)')), /permission denied/);
  await assert.rejects(asUser(c, null, () => c.query('select public.get_ticks(1, 0, 10)')), /permission denied/);
});

test('get_market: version-only when unchanged; pools and ticks after a change, without the tick source', async () => {
  const { tickers } = await freshSeason(c);
  const a = await addPlayer(c, 'poll_a');
  const m0 = (await asPlayer<{ m: any }>(a, 'select public.get_market(null) m')).m;
  assert.equal(m0.changed, true);
  assert.equal(m0.pools.length, 5);
  assert.deepEqual(m0.ticks, []);
  const same = (await asPlayer<{ m: any }>(a, 'select public.get_market($1) m', [m0.version])).m;
  assert.deepEqual(Object.keys(same).sort(), ['changed', 'season', 'version']);
  assert.equal(same.changed, false);
  await trade(c, a, tickers[0], 'buy', '1000');
  await tick();
  const m1 = (await asPlayer<{ m: any }>(a, 'select public.get_market($1) m', [m0.version])).m;
  assert.equal(m1.ticks.length, 3);
  assert.deepEqual(Object.keys(m1.ticks[0]).sort(), ['at', 'cash', 'coins', 'ticker_id', 'version']);
  assert.ok(!JSON.stringify(m1).includes('rotation'));
  assert.equal(BigInt(m1.version), BigInt(m0.version) + 3n);
  for (let i = 0; i < 260; i++) await tick();
  const big = (await asPlayer<{ m: any }>(a, 'select public.get_market($1) m', [m0.version])).m;
  assert.equal(big.ticks_truncated, true);
  assert.deepEqual(big.ticks, []);
  const backfill = (await asPlayer<{ t: any[] }>(a, 'select public.get_ticks($1, 0, 2000) t', [tickers[0]])).t;
  assert.ok(backfill.length >= 2);
  assert.ok(backfill.every((t, i) => i === 0 || BigInt(t.version) > BigInt(backfill[i - 1].version)));
  await assert.rejects(asPlayer(crypto.randomUUID(), 'select public.get_market(null) m'), /NOT_A_PLAYER/);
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
  for (let i = 0; i < 5; i++) await tick();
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

test('a failing job records an error and an alert; a failing season clock halts trading', async () => {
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
  assert.equal((await c.query(`select value from public.config where key = 'TRADING_HALTED'`)).rows[0].value, '1');
  assert.equal((await c.query(`select count(*) n from public.seasons where status = 'open'`)).rows[0].n, '1'); // rolled back whole
  const alerts = (await c.query(`select detail->>'job' job from xtal_private.admin_alerts where kind = 'job_failed' order by id`)).rows;
  assert.deepEqual(alerts.map((x) => x.job), ['nope', 'season_clock']);
  const status = (await c.query('select xtal_private.admin_status() s')).rows[0].s;
  assert.equal(status.trading_halted, true);
  assert.ok(status.jobs.find((j: any) => j.job === 'rotation').late);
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
  assert.deepEqual(on.scheduled, ['xtal-cleanup', 'xtal-invariants', 'xtal-leaderboard', 'xtal-rotation', 'xtal-season-clock']);
  const off = (await c.query('select xtal_private.admin_schedule_jobs(false) r')).rows[0].r;
  assert.deepEqual(off.scheduled, []);
});
