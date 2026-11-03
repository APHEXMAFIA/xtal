// Engine v4 (migration 20261101130000): asymmetric band, swing rounds and targets, directional events.
// Disposable stack only. Steps are driven directly with engine_step at chosen step numbers.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import type pg from 'pg';
import { closeAll, connect, freshSeason, invariants } from './helpers.ts';

let c: pg.Client;
before(async () => { c = await connect(); });
after(closeAll);

const SECRET = 'ab'.repeat(32);
const q1 = async (sql: string, params: unknown[] = []) => (await c.query(sql, params)).rows[0];
const cfg = (sets: string) => c.query(`update xtal_private.engine_config set ${sets}`);
const MON = async () => BigInt((await q1(`select floor(extract(epoch from timestamptz '2026-11-02 00:00 America/Los_Angeles') / 15)::bigint s`)).s);

async function world(n = 4) {
  const w = await freshSeason(c, n);
  await c.query(`update xtal_private.engine_secret set secret = decode($1, 'hex')`, [SECRET]);
  await cfg('engine_enabled = true');
  const live = `(select array_agg(ticker_id order by ticker_id) from public.pools where season_id = ${w.seasonId})`;
  return { ...w, live, ids: w.tickers.map(Number).sort((a, b) => a - b) };
}
async function run(seasonId: string, live: string, from: bigint, to: bigint, ah = false) {
  for (let a = from; a <= to; a += 100n) {
    const b = a + 99n < to ? a + 99n : to;
    await c.query(`select sum(xtal_private.engine_step($1, s, $4, decode('${SECRET}', 'hex'), ${live}))::int n
                     from generate_series($2::bigint, $3::bigint) s`, [seasonId, a.toString(), b.toString(), ah]);
  }
}
const mults = async (seasonId: string) =>
  (await c.query(`select ticker_id::int t, cash::float8 / seed_cash m from public.pools where season_id = $1 order by ticker_id`, [seasonId])).rows;

test('config and pools: asymmetric band, new defaults, bad event kinds refused, old five-number kinds still valid', async () => {
  const w = await world();
  const r = await q1(`select band_bps, band_up_bps, swings_enabled, event_max_total_bps from xtal_private.engine_config`);
  assert.deepEqual([r.band_bps, r.band_up_bps, r.swings_enabled, r.event_max_total_bps], [6500, 13000, true, 5000]);
  const p = await q1(`select rot_limit::text d, rot_up_limit::text u, seed_cash::text s from public.pools where season_id = $1 limit 1`, [w.seasonId]);
  assert.equal(BigInt(p.d) * 10000n, BigInt(p.s) * 6500n);
  assert.equal(BigInt(p.u) * 10000n, BigInt(p.s) * 13000n);
  for (const bad of [`event_kinds = '[[1,2,3,4,5,101]]'`, `event_kinds = '[[1,2,3,4,5,-1]]'`, `event_kinds = '[[1,2,3,4,5,6,7]]'`,
                     `event_kinds = '[[1,2,3,4,6000]]'`, `swing_new_round_pct = 0`, `band_up_bps = 40000`]) {
    await assert.rejects(cfg(bad), bad);
  }
  await cfg(`event_kinds = '[[50,4,10,800,1800],[50,20,60,1500,3000]]'`);   // the old five-number form
  await cfg(`event_kinds = '[[40,8,25,3000,5000,0],[12,8,20,3000,5000,100],[48,20,90,1000,2500,45]]'`);
});

test('the band is asymmetric: pushing a pool up to the up limit passes, one more cent is refused; down stops at the old limit', async () => {
  const w = await world();
  const id = w.ids[0];
  const p = await q1(`select rot_limit::text d, rot_up_limit::text u from public.pools where ticker_id = $1`, [id]);
  await c.query('begin');
  await c.query(`update public.pools set rot_net = $2::bigint, cash = seed_cash + $2::bigint where ticker_id = $1`, [id, p.u]);
  await c.query('rollback');
  await assert.rejects(c.query(`update public.pools set rot_net = rot_up_limit + 1 where ticker_id = $1`, [id]));
  await assert.rejects(c.query(`update public.pools set rot_net = -rot_limit - 1 where ticker_id = $1`, [id]));
  assert.deepEqual(await invariants(c), []);
});

test('events: direction follows the kind (crash always down, spike always up), crashes outnumber spikes (3 Nov 2026 kinds: 30/20/50)', async () => {
  const w = await world();
  const d0 = (await q1(`select xtal_private.engine_la_day($1, 15) d`, [(await MON()).toString()])).d as number;
  const rows = (await c.query(`select e.kind, e.up, count(*)::int n
      from generate_series($1::int, $1::int + 399) d,
           lateral xtal_private.engine_day_events(decode('${SECRET}', 'hex'), $2, d, ${w.live}) e group by 1, 2 order by 1, 2`, [d0, w.seasonId])).rows;
  const n = (kind: number, up: boolean) => rows.find((r) => r.kind === kind && r.up === up)?.n ?? 0;
  assert.equal(n(0, true), 0, 'a crash never goes up');
  assert.equal(n(1, false), 0, 'a spike never goes down');
  const crashes = n(0, false), spikes = n(1, true);
  assert.ok(crashes > 1.2 * spikes && crashes < 2 * spikes && spikes > 0, `${crashes} crashes vs ${spikes} spikes in 400 days (weights 30:20)`);
  const runs = rows.filter((r) => r.kind === 2);
  const up = runs.filter((r) => r.up).reduce((a, r) => a + r.n, 0), tot = runs.reduce((a, r) => a + r.n, 0);
  assert.ok(up / tot > 0.43 && up / tot < 0.57, `runs go up ${(up / tot).toFixed(2)} (configured 50%)`);
});

test('rounds and targets: deterministic, targets add up to the seed cash (others pay), inside the band, rounds last 1-8 blocks', async () => {
  const w = await world();
  const sec = `decode('${SECRET}', 'hex')`;
  const base = await MON();
  const tgt = async (round: bigint) => (await c.query(`select ticker_id::int t, mult from xtal_private.engine_swing_targets(${sec}, $1, $2, ${w.live}) order by 1`, [w.seasonId, round.toString()])).rows;
  const a = await tgt(77n), b = await tgt(77n);
  assert.deepEqual(a, b, 'same secret and round: same targets');
  assert.notDeepEqual(a, await tgt(78n));
  let ups = 0, total = 0, lo = 9, hi = 0;
  for (let r = 1000n; r < 1400n; r++) {
    const t = await tgt(r);
    const sum = t.reduce((s, x) => s + Number(x.mult), 0);
    const clamped = t.some((x) => Number(x.mult) <= 0.4 + 1e-9 || Number(x.mult) >= 2.25 - 1e-9);
    if (!clamped) assert.ok(Math.abs(sum - t.length) < 1e-6, `unclamped targets add up to the seed cash: ${sum}`);
    for (const x of t) { total++; if (Number(x.mult) > 1) ups++; lo = Math.min(lo, Number(x.mult)); hi = Math.max(hi, Number(x.mult)); }
  }
  assert.ok(lo >= 0.4 - 1e-9 && hi <= 2.25 + 1e-9, `targets ${lo}..${hi}`);
  assert.ok(hi > 1.6 && lo < 0.6, `targets use the range: ${lo}..${hi}`);
  // rounds: the round of a step is one of the previous 8 blocks, and it only changes at a block boundary
  const blk = 240 * 60 / 15;
  let longest = 0, changes = 0, prev: string | null = null, run = 0;
  for (let i = 0; i < 2000; i++) {
    const step = base + BigInt(i * blk);
    const rd = (await q1(`select xtal_private.engine_swing_round(${sec}, $1, $2) r`, [w.seasonId, step.toString()])).r as string;
    const mid = (await q1(`select xtal_private.engine_swing_round(${sec}, $1, $2) r`, [w.seasonId, (step + BigInt(blk - 1)).toString()])).r as string;
    assert.equal(rd, mid, 'round does not change inside a block');
    if (rd !== prev) { changes++; run = 1; prev = rd; } else run++;
    longest = Math.max(longest, run);
  }
  assert.ok(longest <= 8, `longest round ${longest} blocks`);
  assert.ok(changes > 700 && changes < 1300, `${changes} round changes in 2000 blocks (expect ~1000)`);
});

test('swings: coins move toward their targets and the rest pays; band, cash > 0, invariants hold over several days', async () => {
  const w = await world();
  const mon = await MON();
  const sec = `decode('${SECRET}', 'hex')`;
  await cfg('events_enabled = false');
  const step0 = mon + 32n * 240n;   // 08:00 Monday
  const round = (await q1(`select xtal_private.engine_swing_round(${sec}, $1, $2) r`, [w.seasonId, step0.toString()])).r as string;
  const targets = (await c.query(`select ticker_id::int t, mult from xtal_private.engine_swing_targets(${sec}, $1, $2, ${w.live}) order by 1`, [w.seasonId, round])).rows;
  await run(w.seasonId, w.live, step0, step0 + BigInt(4 * 60 * 3) - 1n);   // three daytime hours
  const after = await mults(w.seasonId);
  // distance to target shrank on average (a coin is allowed to overshoot a little; use the sum of |log gap|)
  const gapBefore = targets.reduce((s, t) => s + Math.abs(Math.log(Number(t.mult))), 0);
  const gapAfter = targets.reduce((s, t) => s + Math.abs(Math.log(Number(t.mult) / Number(after.find((a) => a.t === t.t)!.m))), 0);
  assert.ok(gapAfter < gapBefore, `distance to targets ${gapBefore.toFixed(3)} -> ${gapAfter.toFixed(3)}`);
  assert.deepEqual(await invariants(c), []);
  const band = await q1(`select bool_and(rot_net between -rot_limit and rot_up_limit) ok, min(cash) low from public.pools where season_id = $1`, [w.seasonId]);
  assert.ok(band.ok && Number(band.low) > 0, JSON.stringify(band));
  const total = await q1(`select sum(cash)::text s, sum(seed_cash)::text d from public.pools where season_id = $1`, [w.seasonId]);
  assert.equal(total.s, total.d, 'no trades: engine moves keep total pool cash constant');
});

test('swings off gives the daily-mood engine back (kill switch); catch-up uses the old 3% cap', async () => {
  const w = await world();
  await cfg('swings_enabled = false, events_enabled = false');
  const mon = await MON();
  await run(w.seasonId, w.live, mon + 40n * 240n, mon + 40n * 240n + 799n);
  assert.deepEqual(await invariants(c), []);
  await c.query(`select xtal_private.engine_catchup($1, $2, 2000, decode('${SECRET}', 'hex'), ${w.live})`, [w.seasonId, (mon + 90000n).toString()]);
  const m = (await c.query(`select abs(pool_cash_delta)::float8 d, cash::float8 c from public.ledger l join public.pools p on p.ticker_id = l.ticker_id
                             where l.type = 'engine_catchup'`)).rows;
  for (const r of m) assert.ok(r.d <= r.c * 0.0306, `catch-up move ${r.d} of ${r.c}`);
});

test('catch-up with swings: zero-sum, within the swing cap and band, deterministic per (secret, step)', async () => {
  const w = await world();
  const mon = await MON();
  const step = (mon + 123456n).toString();
  const go = async () => {
    await c.query('begin');
    await c.query(`select xtal_private.engine_catchup($1, $2, 5000, decode('${SECRET}', 'hex'), ${w.live})`, [w.seasonId, step]);
    const rows = (await c.query(`select l.ticker_id::int t, l.pool_cash_delta::text d, (p.cash - l.pool_cash_delta)::text before
                                   from public.ledger l join public.pools p on p.ticker_id = l.ticker_id
                                  where l.type = 'engine_catchup' order by l.ticker_id`)).rows;
    const sum = rows.reduce((s, r) => s + BigInt(r.d), 0n);
    await c.query('rollback');
    return { rows, sum };
  };
  const a = await go(), b = await go();
  assert.deepEqual(a.rows, b.rows);
  assert.equal(a.sum, 0n);
  // the configured cap applies to each pool's cash before the move (this bound was 20x the pool before 3 Nov 2026)
  const cap = BigInt((await q1(`select swing_catchup_cap_bps v from xtal_private.engine_config`)).v);
  for (const r of a.rows) {
    const d = BigInt(r.d) < 0n ? -BigInt(r.d) : BigInt(r.d);
    assert.ok(d <= (BigInt(r.before) * cap) / 10000n, `catch-up move ${r.d} of ${r.before} (cap ${cap} bps)`);
  }
});
