// get_chart: bounded, real-price chart windows for the open season.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import type pg from 'pg';
import { addPlayer, asUser, closeAll, connect, freshSeason, trade } from './helpers.ts';

let c: pg.Client;
let seasonTickers: string[];
let player: string;
before(async () => { c = await connect(); });
after(closeAll);
beforeEach(async () => {
  ({ tickers: seasonTickers } = await freshSeason(c, 3));
  player = await addPlayer(c, 'charter');
});

const chart = (minutes: number, ticker = seasonTickers[0]) =>
  asUser(c, player, async () => (await c.query('select public.get_chart($1, $2) c', [ticker, minutes])).rows[0].c);
const livePrice = async (ticker: string) =>
  (await c.query('select div(cash::numeric * 100000000, coins)::text p from public.pools where ticker_id = $1', [ticker])).rows[0].p;

// Spread n synthetic price changes for one ticker evenly over the last `spanMinutes`, via real trades.
async function history(n: number, spanMinutes: number) {
  for (let i = 0; i < n; i++) await trade(c, player, seasonTickers[0], i % 2 ? 'sell' : 'buy', i % 2 ? '1900' : '200');
  await c.query(`with r as (select version, row_number() over (order by version) - 1 i, count(*) over () n
                              from xtal_private.price_ticks where ticker_id = $1)
                 update xtal_private.price_ticks pt
                    set created_at = now() - make_interval(mins => $2) + (r.i::double precision / r.n) * make_interval(mins => $2)
                   from r where r.version = pt.version`, [seasonTickers[0], spanMinutes]);
}

test('each window is bounded, version-ordered, real prices only, and ends at the live price', async () => {
  await c.query(`update public.config set value = 0 where key = 'TRADE_MIN_INTERVAL_MS'`);
  await history(600, 60 * 24 * 7);
  const prices = new Set((await c.query(
    'select div(cash::numeric * 100000000, coins)::text p from xtal_private.price_ticks where ticker_id = $1', [seasonTickers[0]])).rows.map((r) => r.p));
  for (const m of [10, 30, 60, 1440, 10080]) {
    const r = await chart(m);
    assert.equal(r.minutes, m);
    assert.ok(r.points.length <= 242, `${m}: ${r.points.length} points`);
    const versions = r.points.map((p: any) => BigInt(p.version));
    for (let i = 1; i < versions.length; i++) assert.ok(versions[i] > versions[i - 1], `${m}: versions increase`);
    for (const p of r.points) assert.ok(prices.has(p.price_e8), `${m}: ${p.price_e8} is a real recorded price`);
    if (r.points.length) assert.equal(r.points.at(-1).price_e8, await livePrice(seasonTickers[0]));
  }
  // A week of history in the 10080-minute window is capped by bucketing (600 changes -> at most 242 points).
  assert.ok((await chart(10080)).points.length < 600);
});

test('a quiet window starts flat at the price in effect when it opened', async () => {
  await trade(c, player, seasonTickers[0], 'buy', '500');
  await c.query(`update xtal_private.price_ticks set created_at = now() - interval '3 hours' where ticker_id = $1`, [seasonTickers[0]]);
  const r = await chart(60);
  assert.equal(r.points.length, 1);
  assert.equal(r.points[0].price_e8, await livePrice(seasonTickers[0]));
  assert.equal(new Date(r.points[0].t).getTime(), new Date(r.from).getTime());
});

test('rejects bad windows, other seasons, signed-out callers and non-players', async () => {
  await assert.rejects(chart(15), /INVALID_RANGE/);
  await assert.rejects(chart(60, '999999'), /TICKER_UNAVAILABLE/);
  await assert.rejects(asUser(c, null, () => c.query('select public.get_chart($1, 60)', [seasonTickers[0]])), /permission denied/);
  const stranger = '00000000-0000-0000-0000-0000000000ab';
  // No account or no live session: the launch gate refuses before any player check.
  await assert.rejects(asUser(c, stranger, () => c.query('select public.get_chart($1, 60)', [seasonTickers[0]])), /SEASON_CLOSED/);
});

test('each point carries the high and low of its sample, only when they differ from its price', async () => {
  await c.query(`update public.config set value = 0 where key = 'TRADE_MIN_INTERVAL_MS'`);
  await history(120, 60); // a change every 30 s: several in each 6-minute sample
  const r = await chart(1440);
  const real = new Map((await c.query(
    `select floor(extract(epoch from created_at) / 360)::text b,
            max(div(cash::numeric * 100000000, coins))::text high, min(div(cash::numeric * 100000000, coins))::text low
       from xtal_private.price_ticks where ticker_id = $1 and created_at >= $2 group by 1`,
    [seasonTickers[0], r.from])).rows.map((row) => [row.b, row]));
  let extremes = 0;
  // The first point can be the price held when the window opened, which is not a sample of its own.
  for (const p of r.points.filter((q: any) => Date.parse(q.t) > Date.parse(r.from))) {
    const sample = real.get(String(Math.floor(Date.parse(p.t) / 360000)))!;
    assert.equal(p.high_e8 ?? p.price_e8, sample.high);
    assert.equal(p.low_e8 ?? p.price_e8, sample.low);
    assert.notEqual(p.high_e8, p.price_e8);
    assert.notEqual(p.low_e8, p.price_e8);
    if (p.high_e8 || p.low_e8) extremes++;
  }
  assert.ok(extremes > 3, `${extremes} samples had a high or low beyond their last price`);
});
