// Leaderboard trade counts and server-side sort; catch-up marking on chart history. LOCAL only.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import type pg from 'pg';
import { addPlayer, asUser, closeAll, connect, freshSeason, trade } from './helpers.ts';

let c: pg.Client;
let tickers: string[];
before(async () => { c = await connect(); });
after(closeAll);
beforeEach(async () => { ({ tickers } = await freshSeason(c, 3)); });

const board = (user: string, season: string | null, sort?: string) =>
  asUser(c, user, async () => (await c.query(
    sort === undefined ? 'select * from public.get_leaderboard($1)' : 'select * from public.get_leaderboard($1, $2)',
    sort === undefined ? [season] : [season, sort])).rows);

test('trade counts: completed buys + sells per player; sort=trades ranks with shared ties; default sort unchanged', async () => {
  const [ann, bea, cal, dov] = [await addPlayer(c, 'lb_ann'), await addPlayer(c, 'lb_bea'), await addPlayer(c, 'lb_cal'), await addPlayer(c, 'lb_dov')];
  for (const amt of ['500', '600', '700']) await trade(c, ann, tickers[0], 'buy', amt);
  await trade(c, bea, tickers[1], 'buy', '800');
  await trade(c, cal, tickers[2], 'buy', '900');
  // a rejected trade doesn't count
  await assert.rejects(trade(c, dov, tickers[0], 'buy', '1'), /BELOW_MINIMUM/);
  await c.query('select xtal_private.refresh_leaderboard()');

  const byTrades = await board(dov, null, 'trades');
  assert.deepEqual(byTrades.map((r) => [r.username, String(r.rank), r.trades]),
    [['lb_ann', '1', '3'], ['lb_bea', '2', '1'], ['lb_cal', '2', '1'], ['lb_dov', '4', '0']]);
  assert.deepEqual(byTrades.map((r) => r.is_you), [false, false, false, true]);
  assert.deepEqual(Object.keys(byTrades[0]).sort(), ['is_you', 'pct_return_bps', 'rank', 'trades', 'username']);

  const byReturn = await board(dov, null);
  const explicit = await board(dov, null, 'return');
  assert.deepEqual(byReturn, explicit);
  const standings = (await c.query(`select username, rank::text from xtal_private.season_standings((select id from public.seasons where status = 'open')) order by rank, username`)).rows;
  assert.deepEqual(byReturn.map((r) => [r.username, String(r.rank)]), standings.map((s) => [s.username, s.rank]));
  assert.ok(byReturn.every((r, i) => i === 0 || Number(r.rank) >= Number(byReturn[i - 1].rank)));
});

test('suspended accounts are excluded from both sorts; closed seasons count only that season; bad sort and anon refused', async () => {
  const [ann, bea] = [await addPlayer(c, 'lc_ann'), await addPlayer(c, 'lc_bea')];
  await trade(c, ann, tickers[0], 'buy', '500');
  await trade(c, bea, tickers[1], 'buy', '500');
  await trade(c, bea, tickers[1], 'buy', '500');
  await c.query(`update public.profiles set suspended_at = now() where user_id = $1`, [bea]);
  await c.query('select xtal_private.refresh_leaderboard()');
  assert.deepEqual((await board(ann, null, 'trades')).map((r) => r.username), ['lc_ann']);
  await c.query(`update public.profiles set suspended_at = null where user_id = $1`, [bea]);

  const s1 = (await c.query(`select id::text from public.seasons where status = 'open'`)).rows[0].id;
  await c.query(`update public.seasons set starts_at = now() - interval '2 hours', ends_at = now() - interval '1 second' where status = 'open'`);
  assert.equal((await c.query(`select xtal_private.run_job('season_clock') r`)).rows[0].r.action, 'reset');
  const live = (await c.query('select min(id)::text id from public.tickers where season_id = (select id from public.seasons where status = $1)', ['open'])).rows[0].id;
  await trade(c, ann, live, 'buy', '500'); // a new-season trade must not count toward season 1
  const closed = await board(ann, s1, 'trades');
  assert.deepEqual(closed.map((r) => [r.username, String(r.rank), r.trades]), [['lc_bea', '1', '2'], ['lc_ann', '2', '1']]);

  await assert.rejects(board(ann, null, 'wealth'), /INVALID_SORT/);
  await assert.rejects(board(ann, null, ''), /INVALID_SORT/);
  await assert.rejects(asUser(c, null, () => c.query(`select * from public.get_leaderboard(null, 'trades')`)), /permission denied/);
});

test('chart history marks catch-up buckets; ordinary trade points stay unmarked', async () => {
  const u = await addPlayer(c, 'chart_cu');
  await trade(c, u, tickers[0], 'buy', '500');
  // Put the seed and the trade a few minutes in the past so they land in their own 15 s chart buckets.
  await c.query(`update xtal_private.price_ticks set created_at = now() - case source when 'seed' then interval '10 minutes'
                                                                                     else interval '5 minutes' end
                  where ticker_id = $1`, [tickers[0]]);
  await c.query(`update xtal_private.engine_config set engine_enabled = true`);
  const m = (since: string | null) => asUser(c, u, async () => (await c.query('select public.get_market($1) m', [since])).rows[0].m);
  const v0 = (await m(null)).version;
  await c.query(`update xtal_private.market_state set last_step_no = floor(extract(epoch from now()) / 30)::bigint - 600`);
  const after = await m(v0);
  assert.ok(after.catchup, 'a catch-up happened');
  const chart = await asUser(c, u, async () => (await c.query('select public.get_chart($1, 60) c', [tickers[0]])).rows[0].c);
  const marked = chart.points.filter((p: any) => p.catchup);
  const unmarked = chart.points.filter((p: any) => !p.catchup);
  assert.equal(marked.length, 1, JSON.stringify(chart.points));
  assert.equal(unmarked.length, 2, JSON.stringify(chart.points)); // seed + trade
  assert.ok(chart.points.every((p: any) => typeof p.catchup === 'boolean'));
  assert.equal(chart.points.at(-1).price_e8,
    (await c.query('select div(cash::numeric * 100000000, coins)::text p from public.pools where ticker_id = $1', [tickers[0]])).rows[0].p);
  // the live tick for the same move carries the same flag
  assert.ok(after.ticks.some((t: any) => t.ticker_id === tickers[0] && t.catchup));
});
