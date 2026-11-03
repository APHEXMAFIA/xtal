// Engine maintenance and retune of 3 Nov 2026 (migrations 20261103180000_engine_retire_event_wrappers and
// 20261103190000_engine_daytime_events; docs/ENGINE_SPEC.md section 17). Disposable stack only.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import type pg from 'pg';
import { addPlayer, asUser, closeAll, connect, freshSeason, invariants } from './helpers.ts';

let c: pg.Client;
before(async () => { c = await connect(); });
after(closeAll);

const SECRET = 'ab'.repeat(32);
const q1 = async (sql: string, params: unknown[] = []) => (await c.query(sql, params)).rows[0];
const cfg = (sets: string) => c.query(`update xtal_private.engine_config set ${sets}`);
const dayStep = async (iso: string) => BigInt((await q1(`select floor(extract(epoch from timestamptz '${iso}') / 15)::bigint s`)).s);
const PROD_TIERS = [[40, 20, 60], [32, 60, 150], [20, 150, 250], [8, 250, 400]];
const OLD_EVENTS = `events_per_coin = 1, events_min = 3, events_max = 6, event_warn_minutes = 4,
  event_kinds = '[[40,8,25,3000,5000,0],[12,8,20,3000,5000,100],[48,20,90,1000,2500,45]]'`;

async function world(n = 4) {
  const w = await freshSeason(c, n);
  await c.query(`update xtal_private.engine_secret set secret = decode($1, 'hex')`, [SECRET]);
  await cfg('engine_enabled = true');
  const ids = w.tickers.map(Number).sort((a, b) => a - b);
  return { ...w, ids, live: `array[${ids.join(',')}]::bigint[]` };
}
// A zero-sum, ledgered engine-style transfer (as production moves money), to set up a skewed market.
const transfer = (season: string, step: number, ids: number[], deltas: number[]) =>
  c.query(`select xtal_private.engine_apply($1, $2, 0::smallint, 'engine', $3::bigint[], $4::bigint[])`, [season, step, ids, deltas]);
const runSteps = (season: string, live: string, from: bigint, to: bigint) =>
  c.query(`select sum(xtal_private.engine_step($1, s, false, decode('${SECRET}', 'hex'), ${live}))::int n
             from generate_series($2::bigint, $3::bigint) s`, [season, from.toString(), to.toString()]);
// Every engine ledger row with the pool's cash just before it (running sum over the pool's whole history).
const jumpBps = (season: string) => c.query(`
  with h as (select l.step_no, l.jump_idx, l.ticker_id, l.type, l.pool_cash_delta d,
                    sum(l.pool_cash_delta) over (partition by l.ticker_id order by l.id) - l.pool_cash_delta as before
               from public.ledger l where l.ticker_id is not null and l.season_id = $1)
  select step_no::text, jump_idx, ticker_id::int t, d::bigint, before::bigint, abs(d) * 10000.0 / before as bps
    from h where type = 'engine' and step_no > 1`, [season]);

test('retired: engine entry points no longer reference the LOSI event; advance_market waits at most 1 s for a lock; defaults are production values', async () => {
  const r = await q1(`select count(*) filter (where p.prosrc ~ '(losi_event_|_before_losi_event)')::int refs,
                             count(*)::int n from pg_proc p join pg_namespace s on s.oid = p.pronamespace
                       where s.nspname = 'xtal_private' and p.proname in ('engine_step', 'engine_catchup', 'advance_market')`);
  assert.deepEqual([r.refs, r.n], [0, 3]);
  assert.equal((await q1(`select count(*)::int n from pg_proc where proname like '%_before_losi_event'`)).n, 0);
  // Nothing can start or step a one-time event any more (it would announce itself and move nothing).
  assert.equal((await q1(`select count(*)::int n from pg_proc where proname in
                            ('admin_start_losi_timed_event', 'losi_event_advance', 'losi_event_price', 'losi_event_live')`)).n, 0);
  assert.deepEqual((await q1(`select proconfig from pg_proc where oid = 'xtal_private.advance_market(boolean)'::regprocedure`)).proconfig.sort(),
                   ['lock_timeout=1s', 'search_path=""'].sort());
  // wipe() rebuilds engine_config from defaults: they must be what production runs.
  await world();
  const d = await q1(`select tiers, poll_quiet_ms, events_per_coin, events_min, events_max, event_warn_minutes, swing_catchup_cap_bps from xtal_private.engine_config`);
  assert.deepEqual(d.tiers, PROD_TIERS);
  assert.deepEqual([d.poll_quiet_ms, d.events_per_coin, d.events_min, d.events_max, d.event_warn_minutes, d.swing_catchup_cap_bps], [15000, 2, 5, 8, 5, 500]);
  const sw = await q1(`select swing_relative, swing_event_anchor, swing_flow_neutral from xtal_private.engine_config`);
  assert.deepEqual([sw.swing_relative, sw.swing_event_anchor, sw.swing_flow_neutral], [true, true, false]);
  // the expired event's history stays readable and inert
  assert.equal((await q1(`select xtal_private.losi_event_notice() is null as v`)).v, true);
});

test('donors never move more than max_jump_bps, even when one coin holds most of the cash', async () => {
  const w = await world();
  const seed = Number((await q1(`select seed_cash from public.pools where ticker_id = $1`, [w.ids[0]])).seed_cash);
  // A at 2.2x, the other three at 0.6x: A's cash (2.2 S) exceeds its donors' (1.8 S), so d/S > g for a big jump.
  const up = Math.round(seed * 1.2), each = Math.floor(up / 3);
  await transfer(w.seasonId, 1, w.ids, [up, -each, -each, -(up - 2 * each)]);
  const base = await dayStep('2026-11-10 08:00 America/Los_Angeles');
  await cfg('p_jump_bps = 5000, tempo_enabled = false, events_enabled = false');   // many moves, many big ones
  await runSteps(w.seasonId, w.live, base, base + 2999n);
  const rows = (await jumpBps(w.seasonId)).rows;
  assert.ok(rows.length > 2000, `${rows.length} rows`);
  const max = Math.max(...rows.map((r) => Number(r.bps)));
  assert.ok(max <= 400.0001, `largest move of any pool in one jump: ${max.toFixed(2)} bps`);
  assert.ok(rows.some((r) => r.t === w.ids[0] && Number(r.bps) > 300), 'A still makes big moves');
  assert.deepEqual(await invariants(c), []);
});

test('a coin at its band edge no longer freezes the other coins in that direction', async () => {
  const w = await world();
  const [b, ...rest] = w.ids;
  const lim = Number((await q1(`select rot_limit from public.pools where ticker_id = $1`, [b])).rot_limit);
  const each = Math.floor(lim / 3);
  // B sits exactly on its lower band edge; the others hold its cash.
  await transfer(w.seasonId, 1, [b, ...rest], [-lim, each, each, lim - 2 * each]);
  assert.equal(Number((await q1(`select rot_net + rot_limit v from public.pools where ticker_id = $1`, [b])).v), 0);
  const base = await dayStep('2026-11-10 08:00 America/Los_Angeles');
  await cfg('events_enabled = false');
  await runSteps(w.seasonId, w.live, base, base + 1999n);
  // movers are the rows with the largest |delta| of each jump
  const ups = await q1(`select count(*)::int n from (
      select distinct on (step_no, jump_idx) ticker_id, pool_cash_delta d from public.ledger
       where season_id = $1 and type = 'engine' and step_no > 2 order by step_no, jump_idx, abs(pool_cash_delta) desc) m
     where m.ticker_id <> $2 and m.d > 0`, [w.seasonId, b]);
  assert.ok(ups.n > 50, `upward moves of the other coins while B is at its edge: ${ups.n}`);
  const bp = await q1(`select rot_net::bigint r, rot_limit::bigint l from public.pools where ticker_id = $1`, [b]);
  assert.ok(Number(bp.r) >= -Number(bp.l), 'B stays inside its band');
  assert.deepEqual(await invariants(c), []);
});

test('events (new defaults): 5-8 a day, at most two per coin in opposite halves, never overlapping, 5-minute warning, inside 08:00-21:00', async () => {
  const w = await world();
  const d0 = Number((await q1(`select xtal_private.engine_la_day($1, 15) d`, [String(await dayStep('2026-11-04 12:00 America/Los_Angeles'))])).d);
  const ev = (await c.query(`select d, e.ticker_id::int t, e.kind, e.warn_step::bigint w, e.start_step::bigint s, e.end_step::bigint e, e.total_bps, e.up,
                                    to_char(to_timestamp(e.start_step * 15) at time zone 'America/Los_Angeles', 'HH24:MI') st,
                                    to_char(to_timestamp(e.end_step * 15) at time zone 'America/Los_Angeles', 'HH24:MI') en
                               from generate_series($2::int, $2::int + 59) d,
                                    lateral xtal_private.engine_day_events(decode('${SECRET}', 'hex'), $1, d, ${w.live}) e`, [w.seasonId, d0])).rows;
  const byDay = new Map<number, typeof ev>();
  for (const e of ev) byDay.set(e.d, [...(byDay.get(e.d) ?? []), e]);
  assert.equal(byDay.size, 60);
  for (const [d, list] of byDay) {
    assert.ok(list.length >= 5 && list.length <= 8, `day ${d}: ${list.length}`);
    const per = new Map<number, typeof ev>();
    for (const e of list) per.set(e.t, [...(per.get(e.t) ?? []), e]);
    for (const [t, mine] of per) {
      assert.ok(mine.length <= 2, `day ${d} coin ${t}: ${mine.length}`);
      if (mine.length === 2) {
        const [a, b] = mine.sort((x, y) => Number(x.s - y.s));
        assert.ok(BigInt(b.w) >= BigInt(a.e), `day ${d} coin ${t}: second warning starts after the first event ends`);
        assert.ok(a.st < '14:30' && b.st >= '14:30', `opposite halves: ${a.st} / ${b.st}`);
      }
    }
    for (const e of list) {
      assert.equal(BigInt(e.s) - BigInt(e.w), 20n, '5-minute warning');
      assert.ok(e.st >= '08:00' && e.en <= '21:00', `window ${e.st}-${e.en}`);
      const minutes = Number(BigInt(e.e) - BigInt(e.s)) / 4;
      if (e.kind === 0) assert.ok(minutes >= 18 && minutes <= 35 && e.total_bps >= 2500 && e.total_bps <= 4000 && !e.up, JSON.stringify(e));
      else if (e.kind === 1) assert.ok(minutes >= 18 && minutes <= 35 && e.total_bps >= 2500 && e.total_bps <= 4000 && e.up, JSON.stringify(e));
      else assert.ok(minutes >= 30 && minutes <= 90 && e.total_bps >= 1500 && e.total_bps <= 3000, JSON.stringify(e));
    }
  }
  const avg = ev.length / 60;
  assert.ok(avg > 5.8 && avg < 7.2, `average ${avg.toFixed(2)} a day`);
  const upShare = ev.filter((e) => e.up).length / ev.length;
  assert.ok(upShare > 0.38 && upShare < 0.55, `share of events going up ${upShare.toFixed(2)}`);
});

test('events_per_coin = 1 with the old settings reproduces the previous scheduler exactly (365 days, three secrets)', async () => {
  const w = await world();
  // The previous definition (engine v4 + glide filter), installed under another name for comparison.
  await c.query(`create schema if not exists xtal_test`);
  await c.query(OLD_DAY_EVENTS);
  await cfg(OLD_EVENTS);
  for (const secret of ['ab'.repeat(32), 'cd'.repeat(32), '0123456789abcdef'.repeat(4)]) {
    const diff = await q1(`
      with a as (select d, e.* from generate_series(20000, 20364) d, lateral xtal_private.engine_day_events(decode($2, 'hex'), $1, d, ${w.live}) e),
           b as (select d, e.* from generate_series(20000, 20364) d, lateral xtal_test.engine_day_events_v4(decode($2, 'hex'), $1, d, ${w.live}) e)
      select (select count(*) from (select * from a except all select * from b) x)::int + (select count(*) from (select * from b except all select * from a) y)::int n,
             (select count(*) from a)::int total`, [w.seasonId, secret]);
    assert.equal(diff.n, 0, `secret ${secret.slice(0, 4)}: ${diff.n} differing rows of ${diff.total}`);
    assert.ok(diff.total > 1000);
  }
  await c.query(`drop function xtal_test.engine_day_events_v4(bytea, bigint, integer, bigint[])`);
});

test('the new events stay under the 25%/5-minute price-band trigger: an event coin\'s 5-minute move is < 25% in at least 95% of events', async () => {
  const w = await world();
  const d0 = Number((await q1(`select xtal_private.engine_la_day($1, 15) d`, [String(await dayStep('2026-11-11 12:00 America/Los_Angeles'))])).d);
  const ev = (await c.query(`select e.ticker_id::int t, e.start_step::bigint s, e.end_step::bigint e
                               from generate_series($2::int, $2::int + 5) d,
                                    lateral xtal_private.engine_day_events(decode('${SECRET}', 'hex'), $1, d, ${w.live}) e order by e.start_step`,
                             [w.seasonId, d0])).rows;
  assert.ok(ev.length >= 30);
  // Events on different coins overlap: run every step of the union of their windows exactly once.
  const ranges = ev.map((e) => [BigInt(e.s) - 20n, BigInt(e.e) + 20n] as [bigint, bigint]).sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const merged: [bigint, bigint][] = [];
  for (const r of ranges) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1] + 1n) { if (r[1] > last[1]) last[1] = r[1]; } else merged.push([r[0], r[1]]);
  }
  for (const [a, b] of merged) await runSteps(w.seasonId, w.live, a, b);
  let over = 0;
  for (const e of ev) {
    // pool cash after each step (engine moves never change coin counts, so price is proportional to cash)
    const r = await q1(`
      with steps as (select s from generate_series($2::bigint - 20, $3::bigint + 20) s),
           cash as (select st.s, (select sum(l.pool_cash_delta) from public.ledger l where l.ticker_id = $1 and (l.step_no is null or l.step_no <= st.s)) c from steps st)
      select max(abs(b.c::numeric / a.c - 1)) m from cash a join cash b on b.s = a.s + 20`, [e.t, String(e.s), String(e.e)]);
    if (Number(r.m) >= 0.25) over++;
  }
  assert.ok(over / ev.length <= 0.05, `${over} of ${ev.length} events moved 25% or more within 5 minutes`);
  assert.deepEqual(await invariants(c), []);
});

test('a pending catch-up does not reroll as time passes, even across a 4-hour swing-round boundary', async () => {
  const w = await world();
  // 40 polls from 07:55 to 08:05 UTC: the window crosses the 08:00 UTC round boundary.
  const gap0 = 1744n;   // the 436-minute production gap
  const last = (await dayStep('2026-11-13 07:55+00')) - gap0;
  const moves: number[][] = [];
  for (let i = 0n; i < 40n; i++) {
    await c.query('begin');
    await c.query(`select xtal_private.engine_catchup($1, $2, $3, decode('${SECRET}', 'hex'), ${w.live})`,
      [w.seasonId, String(last + gap0 + i), String(gap0 + i)]);
    moves.push((await c.query(`select ticker_id, cash::float8 / seed_cash - 1 m from public.pools where season_id = $1 order by 1`, [w.seasonId])).rows.map((r) => Number(r.m)));
    await c.query('rollback');
  }
  for (let k = 0; k < w.ids.length; k++) {
    const col = moves.map((m) => m[k]);
    const spread = Math.max(...col) - Math.min(...col);
    assert.ok(spread < 0.01, `coin ${k}: catch-up varies by ${(spread * 100).toFixed(2)} points over 40 steps of waiting`);
  }
});

test('swing_flow_neutral: player buying stays in the coin instead of being moved out by the engine (off by default)', async () => {
  const run = async (neutral: boolean) => {
    const w = await world();
    await c.query(`update public.config set value = 1000000 where key = 'START_BALANCE'`);
    const buyers = [await addPlayer(c, `fn_a_${neutral}`), await addPlayer(c, `fn_b_${neutral}`), await addPlayer(c, `fn_c_${neutral}`)];
    // swing_relative already leaves a buy made before a round alone; switch it off to measure flow-neutral by itself
    await cfg(`events_enabled = false, swing_relative = false, swing_flow_neutral = ${neutral}`);
    const coin = w.ids[0];
    for (const b of buyers) for (let i = 0; i < 2; i++) {
      await asUser(c, b, async () => c.query(`select public.execute_trade($1, 'buy', 5000)`, [coin]));
    }
    const before = await q1(`select cash::bigint c, rot_net::bigint r from public.pools where ticker_id = $1`, [coin]);
    const base = await dayStep('2026-11-13 08:00 America/Los_Angeles');
    await runSteps(w.seasonId, w.live, base, base + 959n);   // 4 hours of daytime steps
    const after = await q1(`select rot_net::bigint r from public.pools where ticker_id = $1`, [coin]);
    assert.deepEqual(await invariants(c), []);
    return { inflow: Number(before.c) - 100000, moved: Number(after.r) - Number(before.r) };
  };
  assert.equal((await q1(`select swing_flow_neutral v from xtal_private.engine_config`)).v, false, 'off by default');
  const off = await run(false), on = await run(true);
  // Same secret, same steps: the only difference is how position is measured.
  assert.ok(off.moved < on.moved, `engine moved ${off.moved} (cash basis) vs ${on.moved} (flow-neutral) of a ${off.inflow} inflow`);
  assert.ok(on.moved - off.moved > 0.3 * off.inflow, `flow-neutral keeps at least 30% more of the inflow: ${on.moved - off.moved} of ${off.inflow}`);
});

test('swing_relative: targets no longer pull a crashed coin back to its start or a pumped one down to it', async () => {
  const w = await world();
  const seed = Number((await q1(`select seed_cash from public.pools where ticker_id = $1`, [w.ids[0]])).seed_cash);
  // A at 0.5x, B at 1.8x, the others pay the difference (zero-sum engine-style transfer)
  const a = -Math.round(seed * 0.5), b = Math.round(seed * 0.8), rest = -(a + b);
  await transfer(w.seasonId, 1, w.ids, [a, b, Math.floor(rest / 2), rest - Math.floor(rest / 2)]);
  const pull = async (fn: string) => (await c.query(`
      select t.ticker_id::int t, avg(ln(t.mult / (p.cash::float8 / p.seed_cash))) l
        from generate_series(3000, 3299) r, lateral xtal_private.${fn} t join public.pools p on p.ticker_id = t.ticker_id
       group by 1 order by 1`)).rows.map((x) => Number(x.l));
  await cfg('swing_relative = false, swing_event_anchor = false');
  const abs = await pull(`engine_swing_targets(decode('${SECRET}', 'hex'), ${w.seasonId}, r, ${w.live})`);
  const off = await pull(`engine_round_targets(decode('${SECRET}', 'hex'), ${w.seasonId}, r, 0, ${w.live})`);
  assert.deepEqual(off.map((x) => x.toFixed(9)), abs.map((x) => x.toFixed(9)), 'with both options off the targets are exactly the v4 ones');
  assert.ok(abs[0] > 0.4 && abs[1] < -0.4, `absolute targets pull A up ${abs[0].toFixed(2)} and B down ${abs[1].toFixed(2)}`);
  await cfg('swing_relative = true');
  const rel = await pull(`engine_round_targets(decode('${SECRET}', 'hex'), ${w.seasonId}, r, 0, ${w.live})`);
  assert.ok(Math.abs(rel[0]) < 0.15 && Math.abs(rel[1]) < 0.15, `relative targets: A ${rel[0].toFixed(2)}, B ${rel[1].toFixed(2)}`);
  assert.equal((await q1(`select count(distinct round)::int n from xtal_private.engine_round_anchor where season_id = $1`, [w.seasonId])).n, 300);
  assert.deepEqual(await invariants(c), []);
});

test('swing_event_anchor: a finished crash or spike moves its coin\'s target by its planned size relative to the other coins; targets still add up', async () => {
  const w = await world();
  await cfg('swing_relative = false, swing_event_anchor = true');
  const d0 = Number((await q1(`select xtal_private.engine_la_day($1, 15) d`, [String(await dayStep('2026-11-14 12:00 America/Los_Angeles'))])).d);
  const evs = (await c.query(`select e.* from generate_series($2::int, $2::int + 20) d,
      lateral xtal_private.engine_day_events(decode('${SECRET}', 'hex'), $1, d, ${w.live}) e order by e.start_step`, [w.seasonId, d0])).rows;
  const seed = Number((await q1(`select seed_cash from public.pools where ticker_id = $1`, [w.ids[0]])).seed_cash);
  let checked = 0;
  for (const e of evs) {
    const after = BigInt(e.end_step) + 1n;
    const round = BigInt((await q1(`select xtal_private.engine_swing_round(decode('${SECRET}', 'hex'), $1, $2) r`, [w.seasonId, String(after)])).r);
    if (BigInt(e.start_step) < round * 960n) continue;            // the event began before this round
    const base = new Map((await c.query(`select ticker_id::int t, mult from xtal_private.engine_swing_targets(decode('${SECRET}', 'hex'), $1, $2, ${w.live})`, [w.seasonId, String(round)])).rows.map((r) => [r.t, Number(r.mult)]));
    const moved = new Map((await c.query(`select ticker_id::int t, mult from xtal_private.engine_round_targets(decode('${SECRET}', 'hex'), $1, $2, $3, ${w.live})`, [w.seasonId, String(round), String(after)])).rows.map((r) => [r.t, Number(r.mult)]));
    // every finished event of each coin in this round (rounds can span days)
    const done = (await c.query(`select e.ticker_id::int t, e.up, e.total_bps from generate_series(xtal_private.engine_la_day($2::bigint * 960, 15), xtal_private.engine_la_day($3::bigint, 15)) d,
        lateral xtal_private.engine_day_events(decode('${SECRET}', 'hex'), $1, d, ${w.live}) e
       where e.start_step >= $2::bigint * 960 and e.end_step <= $3::bigint`, [w.seasonId, String(round), String(after)])).rows;
    const planned = (t: number) => done.filter((x) => x.t === t).reduce((f, x) => f * (x.up ? 1 + x.total_bps / 10000 : 1 - x.total_bps / 10000), 1);
    const inside = (m: number) => m > 0.41 && m < 2.24;
    if (![...moved.values()].every(inside) || ![...base.values()].every(inside)) continue;   // a clamp at the band margin
    // every coin's target is its plain target times its own events, times one common factor that keeps the total
    const scales = w.ids.map((t) => moved.get(t)! / (base.get(t)! * planned(t)));
    assert.ok(Math.max(...scales) / Math.min(...scales) - 1 < 1e-6, `event ${JSON.stringify(e)}: scales ${scales.map((s) => s.toFixed(4))}`);
    // absolute targets keep the v4 targets' own total (clamping at the band can leave it off the seed cash)
    const total = w.ids.reduce((s, t) => s + moved.get(t)! * seed, 0);
    const v4total = w.ids.reduce((s, t) => s + base.get(t)! * seed, 0);
    assert.ok(Math.abs(total / v4total - 1) < 1e-6, `targets add up to the v4 total: ${total} vs ${v4total}`);
    checked++;
  }
  assert.ok(checked >= 3, `${checked} events checked`);
});

test('switching the options on mid-round: earlier rounds stay exactly v4 (clamped ones too); moving the event cutoff leaves relative rounds alone', async () => {
  const w = await world();
  const seed = Number((await q1(`select seed_cash from public.pools where ticker_id = $1`, [w.ids[0]])).seed_cash);
  await transfer(w.seasonId, 1, w.ids, [Math.round(seed * 0.6), -Math.round(seed * 0.5), Math.round(seed * 0.3), -Math.round(seed * 0.4)]);
  const S = 3161 * 960 + 100;                       // switched on 25 minutes into round 3161
  await cfg(`swing_relative = true, swing_event_anchor = true, swing_anchor_since_step = ${S}, swing_event_since_step = ${S}`);
  const r = (await q1(`
      with r as (select g rnd from generate_series(3000, 3161) g),
           v4 as (select r.rnd, t.* from r, xtal_private.engine_swing_targets(decode('${SECRET}', 'hex'), $1, r.rnd, ${w.live}) t),
           now_ as (select r.rnd, t.* from r, xtal_private.engine_round_targets(decode('${SECRET}', 'hex'), $1, r.rnd,
                                                                               least(r.rnd * 960 + 959, ${S}), ${w.live}) t),
           tot as (select rnd, sum(mult) s from v4 group by rnd)
      select count(distinct v4.rnd) filter (where abs(v4.mult - now_.mult) > 1e-12)::int changed,
             (select count(*) from tot where abs(s - 4) > 1e-9)::int clamped
        from v4 join now_ using (rnd, ticker_id)`, [w.seasonId]));
  assert.equal(r.changed, 0, 'rounds that began before the switch keep the v4 targets');
  assert.ok(r.clamped > 0, `some of those rounds have v4 targets that do not add up to the seed (${r.clamped}), so the check is not vacuous`);
  // A round after the switch is relative. Moving only the event cutoff (A4, an event-settings change) keeps it relative.
  const R = 3200, at = R * 960 + 1;
  const targets = async () => (await c.query(`select ticker_id::int t, mult from xtal_private.engine_round_targets(decode('${SECRET}', 'hex'), $1, $2, $3, ${w.live}) order by 1`,
                                             [w.seasonId, R, at])).rows.map((x) => Number(x.mult));
  const absolute = (await c.query(`select mult from xtal_private.engine_swing_targets(decode('${SECRET}', 'hex'), $1, $2, ${w.live}) order by ticker_id`,
                                  [w.seasonId, R])).rows.map((x) => Number(x.mult));
  const before = await targets();
  assert.ok(before.some((m, i) => Math.abs(m - absolute[i]) > 1e-6), 'the round after the switch uses relative targets');
  await cfg(`swing_event_since_step = ${at + 100}`);
  assert.deepEqual((await targets()).map((m) => m.toFixed(12)), before.map((m) => m.toFixed(12)));
  assert.deepEqual(await invariants(c), []);
});

test('with the anchors on, events are undone in the next hour much less than with them off (same secret, same steps)', async () => {
  const run = async (on: boolean) => {
    const w = await world();
    await cfg(`swing_relative = ${on}, swing_event_anchor = ${on}`);
    const d0 = Number((await q1(`select xtal_private.engine_la_day($1, 15) d`, [String(await dayStep('2026-11-16 12:00 America/Los_Angeles'))])).d);
    const ev = (await c.query(`select e.ticker_id::int t, e.start_step::bigint s, e.end_step::bigint e from generate_series($2::int, $2::int + 5) d,
        lateral xtal_private.engine_day_events(decode('${SECRET}', 'hex'), $1, d, ${w.live}) e order by e.start_step`, [w.seasonId, d0])).rows;
    const ranges = ev.map((e) => [BigInt(e.s) - 20n, BigInt(e.e) + 240n] as [bigint, bigint]).sort((a, b) => (a[0] < b[0] ? -1 : 1));
    const merged: [bigint, bigint][] = [];
    for (const r of ranges) { const l = merged[merged.length - 1]; if (l && r[0] <= l[1] + 1n) { if (r[1] > l[1]) l[1] = r[1]; } else merged.push([r[0], r[1]]); }
    for (const [a, b] of merged) await runSteps(w.seasonId, w.live, a, b);
    const cashAt = async (t: number, s: bigint) => Number((await q1(`select sum(pool_cash_delta)::float8 v from public.ledger where ticker_id = $1 and (step_no is null or step_no <= $2)`, [t, String(s)])).v);
    const xs: number[] = [], ys: number[] = [];
    for (const e of ev) {
      const p0 = await cashAt(e.t, BigInt(e.s) - 1n), p1 = await cashAt(e.t, BigInt(e.e)), p2 = await cashAt(e.t, BigInt(e.e) + 240n);
      xs.push(p1 / p0 - 1); ys.push(p2 / p1 - 1);
    }
    assert.deepEqual(await invariants(c), []);
    const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
    const mx = mean(xs), my = mean(ys);
    return { n: xs.length, corr: xs.reduce((a, x, i) => a + (x - mx) * (ys[i] - my), 0) / Math.sqrt(xs.reduce((a, x) => a + (x - mx) ** 2, 0) * ys.reduce((a, y) => a + (y - my) ** 2, 0)) };
  };
  const off = await run(false), on = await run(true);
  console.log(`   event vs next-hour correlation: anchors off ${off.corr.toFixed(2)}, on ${on.corr.toFixed(2)} (${on.n} events)`);
  assert.ok(on.n >= 30, `${on.n} events`);
  assert.ok(on.corr > off.corr + 0.1, `anchors should reduce the reversal: off ${off.corr.toFixed(2)}, on ${on.corr.toFixed(2)}`);
});

test('a trade completes in about a second while another session holds the engine lock, and the skipped advance is logged', async () => {
  const w = await world();
  await c.query(`update public.config set value = 1000000 where key = 'START_BALANCE'`);
  const p = await addPlayer(c, 'lock_waiter');
  const [holder, player] = await Promise.all([connect(), connect()]);
  await c.query(`update xtal_private.market_state set last_step_no = last_step_no - 5`);
  await holder.query('begin');
  await holder.query(`select pg_advisory_xact_lock(xtal_private.engine_lock_key())`);
  const t0 = Date.now();
  const r = await asUser(player, p, async () => (await player.query(`select public.execute_trade($1, 'buy', 500) r`, [w.ids[0]])).rows[0].r);
  const ms = Date.now() - t0;
  await holder.query('rollback');
  assert.ok(r.receipt_id, 'trade executed');
  assert.ok(ms >= 900 && ms < 4000, `trade took ${ms} ms`);
  const e = await q1(`select where_, message from xtal_private.engine_errors order by id desc limit 1`);
  assert.equal(e.where_, 'execute_trade');
  assert.match(e.message, /lock timeout/);
  assert.deepEqual(await invariants(c), []);
});

// engine_day_events as of 20261103030000_engine_target_glide (engine v4 + glide filter), renamed.
const OLD_DAY_EVENTS = `
CREATE OR REPLACE FUNCTION xtal_test.engine_day_events_v4(p_secret bytea, p_season bigint, p_day integer, p_live bigint[])
 RETURNS TABLE(ticker_id bigint, kind integer, warn_step bigint, start_step bigint, end_step bigint, total_bps integer, up boolean)
 LANGUAGE plpgsql STABLE SET search_path TO ''
AS $function$
declare
  c xtal_private.engine_config%rowtype;
  v_pool bigint[] := p_live; v_n integer; v_count integer; j integer; v_idx integer;
  v_weights jsonb; v_k jsonb; v_dur integer; v_lo integer; v_hi integer; v_min integer;
  v_start timestamptz;
begin
  select * into c from xtal_private.engine_config;
  v_n := coalesce(array_length(p_live, 1), 0);
  if not c.events_enabled or v_n = 0 then return; end if;
  select jsonb_agg(e.k -> 0 order by e.o) into v_weights from jsonb_array_elements(c.event_kinds) with ordinality e(k, o);
  v_count := c.events_min + floor(xtal_private.rand_u(p_secret, p_season, p_day, 0, 'ev_count')
                                  * (c.events_max - c.events_min + 1))::integer;
  v_count := least(v_count, v_n);
  for j in 1 .. v_count loop
    v_idx := 1 + floor(xtal_private.rand_u(p_secret, p_season, p_day, j, 'ev_ticker') * array_length(v_pool, 1))::integer;
    ticker_id := v_pool[v_idx];
    v_pool := v_pool[1:v_idx - 1] || v_pool[v_idx + 1:];
    kind := xtal_private.engine_pick(v_weights, xtal_private.rand_u(p_secret, p_season, p_day, j, 'ev_kind'));
    v_k := c.event_kinds -> kind;
    v_dur := (v_k ->> 1)::integer + floor(xtal_private.rand_u(p_secret, p_season, p_day, j, 'ev_dur')
                                          * ((v_k ->> 2)::integer - (v_k ->> 1)::integer + 1))::integer;
    total_bps := (v_k ->> 3)::integer + floor(xtal_private.rand_u(p_secret, p_season, p_day, j, 'ev_size')
                                              * ((v_k ->> 4)::integer - (v_k ->> 3)::integer + 1))::integer;
    up := xtal_private.rand_u(p_secret, p_season, p_day, j, 'ev_dir') < coalesce((v_k ->> 5)::numeric, 50) / 100.0;
    v_lo := c.event_start_hour * 60;
    v_hi := greatest(v_lo, c.event_end_hour * 60 - v_dur);
    v_min := v_lo + floor(xtal_private.rand_u(p_secret, p_season, p_day, j, 'ev_start') * (v_hi - v_lo + 1))::integer;
    v_start := ((date '2000-01-01' + p_day) + make_interval(mins => v_min)) at time zone 'America/Los_Angeles';
    start_step := ceil(extract(epoch from v_start) / c.step_seconds)::bigint;
    end_step := start_step + (v_dur * 60) / c.step_seconds;
    warn_step := start_step - (c.event_warn_minutes * 60) / c.step_seconds;
    if xtal_private.engine_override_mult(p_season, ticker_id) is null then return next; end if;
  end loop;
end $function$`;
