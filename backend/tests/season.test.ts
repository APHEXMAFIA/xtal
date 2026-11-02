// Weekly reset, its races, and the nightly invariant check.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { addCode, addPlayer, closeAll, connect, freshSeason, invariants, stageTickers, trade, tradeError } from './helpers.ts';

let c: pg.Client;
let pool: pg.Client[];
before(async () => {
  c = await connect();
  pool = await Promise.all(Array.from({ length: 20 }, connect));
});
after(closeAll);

const asService = async <T>(k: pg.Client, sql: string): Promise<T> => {
  await k.query('begin'); await k.query('set local role service_role');
  try { const r = (await k.query(sql)).rows[0]; await k.query('commit'); return r as T; }
  catch (e) { await k.query('rollback'); throw e; }
};
const reset = (k = c) => asService<{ r: any }>(k, 'select public.server_weekly_reset() r').then((x) => x.r);
const endSeasonNow = () => c.query(`update public.seasons set starts_at = now() - interval '2 hours', ends_at = now() - interval '1 second' where status = 'open'`);

test('season boundary is the same Los Angeles wall-clock time a week later, across DST', async () => {
  const r = (await c.query(`select
    xtal_private.next_season_end('2026-10-31 00:00:00+00', '2026-10-31 00:00:01+00') as a,  -- Fri 17:00 PDT -> Fri 17:00 PST
    xtal_private.next_season_end('2027-03-12 01:00:00+00', '2027-03-12 01:00:01+00') as b,  -- Thu 17:00 PST -> Thu 17:00 PDT
    xtal_private.next_season_end('2026-10-31 00:00:00+00', '2026-11-20 00:00:00+00') as late`)).rows[0];
  assert.equal(r.a.toISOString(), '2026-11-07T01:00:00.000Z');
  assert.equal(r.b.toISOString(), '2027-03-19T00:00:00.000Z');
  assert.equal(r.late.toISOString(), '2026-11-21T01:00:00.000Z'); // skipped weeks advance past now
});

test('reset is a no-op before the season ends, then runs once, then is idempotent', async () => {
  const { seasonId, tickers } = await freshSeason(c);
  const a = await addPlayer(c, 'reset_a');
  const b = await addPlayer(c, 'reset_b');
  await trade(c, a, tickers[0], 'buy', '5000');
  assert.equal((await reset()).reason, 'NOT_DUE');

  await stageTickers(c, 6);
  await endSeasonNow();
  assert.equal(await tradeError(c, a, tickers[0], 'buy', '100'), 'SEASON_CLOSED');
  const standings = (await c.query(`select user_id, pct_return_bps, rank from xtal_private.season_standings($1) order by user_id`, [seasonId])).rows;
  const r = await reset();
  assert.equal(r.action, 'reset');
  assert.equal(r.closed_season_id, seasonId);

  const hist = (await c.query(`select user_id, pct_return_bps, rank::bigint from public.leaderboard_history where season_id = $1 order by user_id`, [seasonId])).rows;
  assert.deepEqual(hist, standings);
  const ns = r.new_season_id;
  const s = (await c.query(`select status from public.seasons order by id`)).rows.map((x) => x.status);
  assert.deepEqual(s, ['closed', 'open']);
  assert.equal((await c.query(`select count(*) n from public.pools where season_id = $1`, [ns])).rows[0].n, '6');
  const w = (await c.query(`select user_id, cash, start_cash from public.wallets where season_id = $1 order by user_id`, [ns])).rows;
  assert.deepEqual(w.map((x) => [x.cash, x.start_cash]), [['10000', '10000'], ['10000', '10000']]);
  assert.deepEqual(w.map((x) => x.user_id).sort(), [a, b].sort());
  // No holdings carry over: new-season tickers are distinct rows; old holdings untouched for reconciliation.
  assert.equal((await c.query(`select count(*) n from public.holdings h join public.tickers t on t.id = h.ticker_id where t.season_id = $1`, [ns])).rows[0].n, '0');
  assert.equal((await reset()).reason, 'NOT_DUE');
  assert.equal((await reset()).reason, 'NOT_DUE');
  assert.deepEqual(await invariants(c), []);
});

test('reset blocks (and alerts) when next-season tickers are not ready; trading stays closed', async () => {
  const { seasonId } = await freshSeason(c);
  await stageTickers(c, 1); // 2-10 needed; 0 staged would reuse last season's tickers
  await endSeasonNow();
  const r = await reset();
  assert.deepEqual(r, { action: 'blocked', reason: 'NEXT_TICKERS_NOT_READY' });
  assert.equal((await c.query(`select status from public.seasons where id = $1`, [seasonId])).rows[0].status, 'open');
  assert.equal((await c.query(`select count(*) n from xtal_private.admin_alerts where kind = 'reset_blocked'`)).rows[0].n, '1');
  assert.equal((await c.query(`select count(*) n from public.leaderboard_history`)).rows[0].n, '0');
});

test('race: 8 concurrent resets with concurrent trades and joins produce one consistent rollover', async () => {
  const { seasonId, tickers } = await freshSeason(c);
  const players: string[] = [];
  for (let i = 0; i < 8; i++) players.push(await addPlayer(c, `rr_${i}`));
  await stageTickers(c, 5);
  await c.query(`update public.seasons set starts_at = now() - interval '1 hour', ends_at = clock_timestamp() + interval '400 milliseconds' where status = 'open'`);

  const codes = await Promise.all(Array.from({ length: 4 }, () => addCode(c)));
  const trades = Promise.all(players.map(async (p, i) => {
    const out: string[] = [];
    const stopAt = Date.now() + 900;
    for (let j = 0; Date.now() < stopAt; j++) {
      try { await trade(pool[i], p, tickers[j % 5], 'buy', '100'); out.push('ok'); } catch (e: any) { out.push(e.message); }
    }
    return out;
  }));
  const joins = Promise.all(codes.map(async (code, i) => {
    await new Promise((r) => setTimeout(r, 380 + i * 10));
    await pool[8 + i].query(
      `insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data, created_at, updated_at, email_confirmed_at)
       values ($1, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', $2, $3, now(), now(), now())`,
      [randomUUID(), `late_${i}@xtal.local`, JSON.stringify({ username: `late_${i}`, invite_code: code })]);
  }));
  await new Promise((r) => setTimeout(r, 420));
  const resets = await Promise.all(pool.slice(12, 20).map((k) => reset(k)));
  const tradeResults = (await trades).flat();
  await joins;

  const tally = tradeResults.reduce<Record<string, number>>((m, x) => ({ ...m, [x]: (m[x] ?? 0) + 1 }), {});
  // The race must really overlap: fills before the boundary and rejections after it.
  assert.ok(tally.ok > 0 && (tally.SEASON_CLOSED ?? 0) + (tally.TICKER_UNAVAILABLE ?? 0) > 0, JSON.stringify(tally));
  assert.equal(resets.filter((r) => r.action === 'reset').length, 1);
  assert.ok(resets.every((r) => r.action === 'reset' || r.reason === 'NOT_DUE'));
  assert.ok(tradeResults.every((x) => ['ok', 'SEASON_CLOSED', 'INSUFFICIENT_CASH', 'TICKER_UNAVAILABLE'].includes(x)), JSON.stringify([...new Set(tradeResults)]));
  // Every trade in the closed season happened before its end.
  const late = (await c.query(`select count(*) n from public.ledger l join public.seasons s on s.id = l.season_id
                                where l.type in ('buy','sell') and l.created_at >= s.ends_at and s.id = $1`, [seasonId])).rows[0].n;
  assert.equal(late, '0');
  // History equals final standings of the closed season (no trade slipped in after the snapshot).
  const st = (await c.query(`select user_id, pct_return_bps, rank::bigint from xtal_private.season_standings($1) order by user_id`, [seasonId])).rows;
  const hist = (await c.query(`select user_id, pct_return_bps, rank::bigint from public.leaderboard_history where season_id = $1 order by user_id`, [seasonId])).rows;
  assert.deepEqual(hist, st);
  // Every profile (including concurrent joiners) has exactly one wallet + grant in the new season.
  const g = (await c.query(`select (select count(*) from public.profiles) p,
      (select count(*) from public.wallets w join public.seasons s on s.id = w.season_id and s.status = 'open') w,
      (select count(*) from public.ledger l join public.seasons s on s.id = l.season_id and s.status = 'open' where l.type = 'grant') g`)).rows[0];
  assert.equal(g.p, '12');
  assert.equal(g.w, '12');
  assert.equal(g.g, '12');
  assert.deepEqual(await invariants(c), []);
});

test('nightly check: clean passes; tampering halts trading, alerts, and blocks resume until fixed', async () => {
  const { tickers } = await freshSeason(c);
  const p = await addPlayer(c, 'tamper');
  await trade(c, p, tickers[0], 'buy', '1000');
  assert.deepEqual(await asService<any>(c, 'select public.server_invariant_check() r').then((x) => x.r),
    { ok: true, violation_count: 0, trading_halted: false, engine_enabled: false });

  await c.query(`update public.wallets set cash = cash + 1 where user_id = $1`, [p]);
  await c.query(`update public.holdings set coins = coins + 5 where user_id = $1`, [p]);
  const r = await asService<any>(c, 'select public.server_invariant_check() r').then((x) => x.r);
  assert.equal(r.ok, false);
  assert.equal(r.trading_halted, true);
  const checks = (await invariants(c)).map((v: any) => v.check).sort();
  assert.deepEqual(checks, ['closed_economy', 'coin_conservation', 'holding_vs_ledger', 'wallet_vs_ledger']);
  assert.equal((await c.query(`select count(*) n from xtal_private.admin_alerts where kind = 'invariant_violation'`)).rows[0].n, '1');
  assert.equal(await tradeError(c, p, tickers[0], 'buy', '100'), 'TRADING_HALTED');
  assert.equal((await c.query('select xtal_private.admin_set_trading_halted(false) r')).rows[0].r.ok, false);

  await c.query(`update public.wallets set cash = cash - 1 where user_id = $1`, [p]);
  await c.query(`update public.holdings set coins = coins - 5 where user_id = $1`, [p]);
  assert.equal((await c.query('select xtal_private.admin_set_trading_halted(false) r')).rows[0].r.ok, true);
  await trade(c, p, tickers[0], 'buy', '100');
});

test('pool tampering is detected against the ledger', async () => {
  const { tickers } = await freshSeason(c);
  await c.query(`update public.pools set cash = cash + 10 where ticker_id = $1`, [tickers[2]]);
  const checks = (await invariants(c)).map((v: any) => v.check).sort();
  assert.deepEqual(checks, ['closed_economy', 'pool_vs_ledger']);
});
