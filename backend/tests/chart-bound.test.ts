import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import type pg from 'pg';
import { addPlayer, asUser, closeAll, connect, freshSeason, trade } from './helpers.ts';
let c: pg.Client;
before(async () => { c = await connect(); });
after(closeAll);
// get_chart returns at most 242 points: up to 241 time buckets overlap a window, plus the starting point. The 60-minute
// window reaches 242 when both partial end buckets hold a change (a real-clock test with 600 changes only hit this sometimes).
test('worst case: every bucket non-empty, both end buckets non-empty, start point present', async () => {
  const { tickers } = await freshSeason(c, 3);
  const u = await addPlayer(c, 'bound_x');
  await c.query(`update public.config set value = 0 where key = 'TRADE_MIN_INTERVAL_MS'`);
  const out: Record<string, number> = {};
  for (const [m, b] of [[60, 15], [1440, 360], [10080, 2520]] as const) {
    await c.query(`delete from xtal_private.price_ticks where ticker_id = $1 and source <> 'seed'`, [tickers[0]]);
    for (let i = 0; i < 250; i++) await trade(c, u, tickers[0], i % 2 ? 'sell' : 'buy', i % 2 ? '1900' : '200');
    // target times, ascending: before the window, 1 s into it, the middle of every full bucket, 1 s before now
    const times = (await c.query(`
      with p as (select extract(epoch from now()) n, extract(epoch from now()) - $1::int * 60 f)
      select to_timestamp(t) as t from (
        select f - 5 as t from p union all select f + 1 from p
        union all select (g + 0.5) * $2::int from p, generate_series(floor(f / $2::int)::bigint + 1, floor(n / $2::int)::bigint - 1) g
        union all select n - 1 from p) x order by t`, [m, b])).rows.map((r) => r.t.toISOString ? r.t.toISOString() : r.t);
    assert.ok(times.length < 250, `${times.length} target ticks`);
    await c.query(`delete from xtal_private.price_ticks pt using (select version, row_number() over (order by version) i
                     from xtal_private.price_ticks where ticker_id = $1 and source <> 'seed') r
                   where r.version = pt.version and r.i > $2`, [tickers[0], times.length]);
    await c.query(`with r as (select version, row_number() over (order by version) i from xtal_private.price_ticks
                              where ticker_id = $1 and source <> 'seed'),
                        t as (select row_number() over (order by x) i, x from unnest($2::timestamptz[]) x)
                   update xtal_private.price_ticks pt set created_at = t.x from r join t on t.i = r.i where r.version = pt.version`,
      [tickers[0], times]);
    const r = await asUser(c, u, async () => (await c.query('select public.get_chart($1, $2) c', [tickers[0], m])).rows[0].c);
    out[String(m)] = r.points.length;
  }
  // Every tick is in the past (a real chart never has future ticks), so this is the true worst case.
  assert.ok(Object.values(out).every((n) => n >= 240 && n <= 242), JSON.stringify(out));
  assert.ok(Object.values(out).some((n) => n >= 241), 'the construction reaches the bucket-count limit: ' + JSON.stringify(out));
});
