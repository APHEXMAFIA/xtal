// One-time price glide (migration 20261103030000). Disposable stack only. A coin that ran up is walked back to a
// chosen price by the engine's own swing steps; hours are simulated by moving the glide's clock back.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import type pg from 'pg';
import { asUser, addPlayer, closeAll, connect, freshSeason, invariants } from './helpers.ts';

let c: pg.Client;
before(async () => { c = await connect(); });
after(closeAll);

const SECRET = 'cd'.repeat(32);
const q1 = async (sql: string, params: unknown[] = []) => (await c.query(sql, params)).rows[0];
const price = async (t: number) => Number((await q1(`select cash::numeric * 1e6 / coins as p from public.pools where ticker_id = $1`, [t])).p);

async function world() {
  const w = await freshSeason(c, 4);
  await c.query(`update xtal_private.engine_secret set secret = decode($1, 'hex')`, [SECRET]);
  await c.query(`update xtal_private.engine_config set engine_enabled = true`);
  const ids = w.tickers.map(Number).sort((a, b) => a - b);
  const live = `array[${ids.join(',')}]::bigint[]`;
  const [a, ...rest] = ids;
  const sym = (await q1(`select symbol, start_price from public.tickers where id = $1`, [a]));
  // Coin A runs up to 1.8x its seed cash, paid by the others (a zero-sum engine-style move, as in production).
  const seed = Number((await q1(`select seed_cash from public.pools where ticker_id = $1`, [a])).seed_cash);
  const up = Math.round(seed * 0.8), each = Math.floor(up / 3);
  await c.query(`select xtal_private.engine_apply($1, 1, 0::smallint, 'engine', $2::bigint[], $3::bigint[])`,
    [w.seasonId, [a, ...rest], [up, -each, -each, -(up - 2 * each)]]);
  return { ...w, ids, live, a, symbol: sym.symbol as string, start: Number(sym.start_price) };
}
// Runs `hours` simulated hours of daytime engine steps, one hour (240 steps) per glide-clock tick.
async function simulate(w: Awaited<ReturnType<typeof world>>, fromHour: number, hours: number, base: bigint) {
  const path: number[] = [];
  for (let h = fromHour; h < fromHour + hours; h++) {
    await c.query(`update xtal_private.engine_target_override set starts_at = now() - make_interval(hours => $1),
                     glide_until = now() - make_interval(hours => $1) + interval '24 hours',
                     hold_until = now() - make_interval(hours => $1) + interval '48 hours'`, [h]);
    const from = base + BigInt(h * 240);
    await c.query(`select sum(xtal_private.engine_step($1, s, false, decode('${SECRET}', 'hex'), ${w.live}))
                     from generate_series($2::bigint, $3::bigint) s`, [w.seasonId, from.toString(), (from + 239n).toString()]);
    path.push(await price(w.a));
  }
  return path;
}
const MON = async () => BigInt((await q1(`select floor(extract(epoch from timestamptz '2026-11-09 08:00 America/Los_Angeles') / 15)::bigint s`)).s);

test('a glide walks the coin from 1.8x back to its start price over 24 hours, gradually; books balance throughout', async () => {
  const w = await world();
  const startPx = await price(w.a);
  assert.ok(startPx > w.start * 1.7, `coin ran up first: ${startPx}`);
  const r = await q1(`select xtal_private.admin_engine_glide($1, $2, interval '24 hours', interval '24 hours') r`, [w.symbol, w.start]);
  assert.equal(Number(r.r.from_mult).toFixed(1), '1.8');
  const others0 = Number((await q1(`select sum(cash) s from public.pools where ticker_id <> $1 and season_id = $2`, [w.a, w.seasonId])).s);
  const path = await simulate(w, 0, 30, await MON());
  console.log('   price by hour (start ' + startPx.toFixed(0) + ', target ' + w.start + '):', path.map((p) => (p / w.start).toFixed(2)).join(' '));
  // lands near the target and stays there through the hold
  for (const p of path.slice(25)) assert.ok(Math.abs(p / w.start - 1) < 0.15, `held near target: ${(p / w.start).toFixed(2)}`);
  // gradual: no simulated hour falls more than 20%, and the 6-hour averages keep going down until the glide ends
  const all = [startPx, ...path];
  for (let i = 1; i < all.length; i++) assert.ok(all[i] / all[i - 1] > 0.8, `hour ${i}: ${(all[i] / all[i - 1]).toFixed(2)}`);
  const avg = (s: number[]) => s.reduce((x, y) => x + y, 0) / s.length;
  const blocks = [0, 6, 12, 18].map((h) => avg(path.slice(h, h + 6)));
  for (let i = 1; i < blocks.length; i++) assert.ok(blocks[i] < blocks[i - 1], `6-hour averages fall: ${blocks.map((b) => (b / w.start).toFixed(2))}`);
  // the cash it gave up went to the other coins; nothing created or lost
  const others1 = Number((await q1(`select sum(cash) s from public.pools where ticker_id <> $1 and season_id = $2`, [w.a, w.seasonId])).s);
  assert.ok(others1 > others0, 'other coins received the cash');
  assert.deepEqual(await invariants(c), []);
  const band = await q1(`select bool_and(rot_net between -rot_limit and rot_up_limit) ok from public.pools where season_id = $1`, [w.seasonId]);
  assert.ok(band.ok);
});

test('after the hold the coin is normal again; stop ends it at once; targets match the plain engine', async () => {
  const w = await world();
  const plain = (await c.query(`select ticker_id, mult from xtal_private.engine_swing_targets(decode('${SECRET}', 'hex'), $1, 77, ${w.live}) order by 1`, [w.seasonId])).rows;
  await c.query(`select xtal_private.admin_engine_glide($1, $2, interval '24 hours', interval '24 hours')`, [w.symbol, w.start]);
  const during = (await c.query(`select ticker_id, mult from xtal_private.engine_swing_targets(decode('${SECRET}', 'hex'), $1, 77, ${w.live}) order by 1`, [w.seasonId])).rows;
  assert.notDeepEqual(during, plain, 'the glide changes the targets');
  const seedSum = (await q1(`select sum(seed_cash)::float8 s from public.pools where season_id = $1`, [w.seasonId])).s;
  const weighted = (await q1(`select sum(t.mult * p.seed_cash)::float8 s from xtal_private.engine_swing_targets(decode('${SECRET}', 'hex'), $1, 77, ${w.live}) t join public.pools p using (ticker_id)`, [w.seasonId])).s;
  assert.ok(Math.abs(weighted / seedSum - 1) < 0.02, `targets still add up to the seed cash: ${weighted / seedSum}`);
  await c.query(`update xtal_private.engine_target_override set starts_at = now() - interval '49 hours', glide_until = now() - interval '25 hours', hold_until = now() - interval '1 hour'`);
  const expired = (await c.query(`select ticker_id, mult from xtal_private.engine_swing_targets(decode('${SECRET}', 'hex'), $1, 77, ${w.live}) order by 1`, [w.seasonId])).rows;
  assert.deepEqual(expired, plain, 'after hold_until the targets are the plain ones');
  await c.query(`select xtal_private.admin_engine_glide($1, $2, interval '24 hours', interval '24 hours')`, [w.symbol, w.start]);
  assert.equal((await q1(`select xtal_private.admin_engine_glide_stop($1) r`, [w.symbol])).r, true);
  assert.equal((await q1(`select xtal_private.admin_engine_glide_stop($1) r`, [w.symbol])).r, false);
  assert.deepEqual((await c.query(`select ticker_id, mult from xtal_private.engine_swing_targets(decode('${SECRET}', 'hex'), $1, 77, ${w.live}) order by 1`, [w.seasonId])).rows, plain);
});

test('a gliding coin gets no crash or spike events; every other coin keeps exactly its events', async () => {
  const w = await world();
  const events = async () => (await c.query(`select d, e.ticker_id::int t, e.kind, e.start_step::text s, e.total_bps, e.up
      from generate_series(20000, 20199) d, lateral xtal_private.engine_day_events(decode('${SECRET}', 'hex'), $1, d, ${w.live}) e order by 1, 2, 4`, [w.seasonId])).rows;
  const plain = await events();
  assert.ok(plain.some((e) => e.t === w.a), 'the coin normally gets events');
  await c.query(`select xtal_private.admin_engine_glide($1, $2, interval '24 hours', interval '24 hours')`, [w.symbol, w.start]);
  const gliding = await events();
  assert.equal(gliding.filter((e) => e.t === w.a).length, 0);
  assert.deepEqual(gliding, plain.filter((e) => e.t !== w.a));
});

test('overnight catch-up also follows the glide target', async () => {
  const w = await world();
  await c.query(`select xtal_private.admin_engine_glide($1, $2, interval '24 hours', interval '24 hours')`, [w.symbol, w.start]);
  await c.query(`update xtal_private.engine_target_override set starts_at = now() - interval '12 hours', glide_until = now() + interval '12 hours'`);
  const before = await price(w.a);
  await c.query(`select xtal_private.engine_catchup($1, $2, 2400, decode('${SECRET}', 'hex'), ${w.live})`, [w.seasonId, ((await MON()) + 100000n).toString()]);
  const afterPx = await price(w.a);
  assert.ok(afterPx < before, `catch-up moved it toward the target: ${before.toFixed(0)} -> ${afterPx.toFixed(0)}`);
  assert.ok(afterPx > before * 0.79, 'within the catch-up cap');
  assert.deepEqual(await invariants(c), []);
});

test('bad input is refused; players cannot reach the glide controls or table', async () => {
  const w = await world();
  await assert.rejects(c.query(`select xtal_private.admin_engine_glide('NOPE', 100, interval '24 hours', interval '1 hour')`), /no coin/);
  await assert.rejects(c.query(`select xtal_private.admin_engine_glide($1, $2, interval '10 minutes', interval '1 hour')`, [w.symbol, w.start]), /glide must be/);
  await assert.rejects(c.query(`select xtal_private.admin_engine_glide($1, 0, interval '24 hours', interval '1 hour')`, [w.symbol]), /check/);
  const p = await addPlayer(c, 'glide_player');
  for (const sql of [`select xtal_private.admin_engine_glide('${w.symbol}', 100, interval '2 hours', interval '1 hour')`,
                     `select xtal_private.admin_engine_glide_stop('${w.symbol}')`, `select * from xtal_private.engine_target_override`]) {
    await assert.rejects(asUser(c, p, () => c.query(sql)), /permission denied/, sql);
    await assert.rejects(asUser(c, null, () => c.query(sql)), /permission denied/, sql);
  }
});
