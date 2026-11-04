// Engine v3 (migration 20261030020000): daily moods, crash/moon events, variable tempo, 15-second steps.
// LOCAL stack only. Steps are driven directly with engine_step (as in engine.test.ts) at chosen step numbers.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import type pg from 'pg';
import { createClient } from '@supabase/supabase-js';
import { addCode, addPlayer, admit, asUser, closeAll, connect, freshSeason, invariants, local } from './helpers.ts';

let c: pg.Client;
before(async () => { c = await connect(); });
after(closeAll);

const SECRET = 'cd'.repeat(32);
const q1 = async (sql: string, params: unknown[] = []) => (await c.query(sql, params)).rows[0];
const cfg = (sets: string) => c.query(`update xtal_private.engine_config set ${sets}`);
// Monday 2026-11-02 00:00 Los Angeles, in 15-second steps
const MON = async () => BigInt((await q1(`select floor(extract(epoch from timestamptz '2026-11-02 00:00 America/Los_Angeles') / 15)::bigint s`)).s);

async function world(n = 8) {
  const w = await freshSeason(c, n);
  await c.query(`update xtal_private.engine_secret set secret = decode($1, 'hex')`, [SECRET]);
  await cfg('engine_enabled = true');
  const live = `(select array_agg(ticker_id order by ticker_id) from public.pools where season_id = ${w.seasonId})`;
  const ids = w.tickers.map(Number).sort((a, b) => a - b);
  return { ...w, live, ids };
}
// In chunks of 100 steps: every step rewrites the pool rows, and one huge statement (or transaction) would pile up
// row versions it cannot clean, slowing each later step. Live, each step is its own short transaction.
async function run(seasonId: string, live: string, from: bigint, to: bigint, ah = false) {
  for (let a = from; a <= to; a += 100n) {
    const b = a + 99n < to ? a + 99n : to;
    await c.query(`select sum(xtal_private.engine_step($1, s, $4, decode('${SECRET}', 'hex'), ${live}))::int n
                     from generate_series($2::bigint, $3::bigint) s`, [seasonId, a.toString(), b.toString(), ah]);
  }
}
const events = async (seasonId: string, live: string, day: number) =>
  (await c.query(`select ticker_id::int t, kind, warn_step::text w, start_step::text s, end_step::text e, total_bps, up
                    from xtal_private.engine_day_events(decode('${SECRET}', 'hex'), $1, $2, ${live})`, [seasonId, day])).rows;
const dayOf = async (step: bigint) => (await q1(`select xtal_private.engine_la_day($1, 15) d`, [step.toString()])).d as number;
// the mover in each (step, jump) is the row with the largest |delta| (it equals the sum of its donors)
const moverRows = (seasonId: string) => c.query(`
  select distinct on (step_no, jump_idx) step_no, ticker_id::int t, pool_cash_delta::bigint d
    from public.ledger where season_id = $1 and type = 'engine' order by step_no, jump_idx, abs(pool_cash_delta) desc`, [seasonId]);

test('v3 config: 15 s steps, 5-minute quiet gap, wider band; bad event/mood/tempo settings are refused', async () => {
  await world(4);
  const r = await q1(`select step_seconds, p_jump_bps, ah_every_steps, quiet_gap_steps, band_bps, events_min, events_max from xtal_private.engine_config`);
  assert.deepEqual([r.step_seconds, r.p_jump_bps, r.ah_every_steps, r.quiet_gap_steps, r.band_bps, r.events_min, r.events_max], [15, 1500, 8, 20, 6500, 5, 8]);   // events 5-8 since 3 Nov 2026
  for (const bad of [`event_kinds = '[[50,4,10,800,9000]]'`, `event_kinds = '[[50,10,4,800,1800]]'`, `event_kinds = '[]'`,
                     `mood_weights = '[1,2]'`, `tempo_weights = '[0,1,1]'`, `events_min = 7, events_max = 6`,
                     `band_bps = 9000`, `event_start_hour = 21, event_end_hour = 8`]) {
    await assert.rejects(cfg(bad), /check|violates/, bad);
  }
});

test('events (v3/v4 settings, events_per_coin = 1): deterministic, 3-6 a day, at most one per coin, daytime only, 4-minute warning, DST day included', async () => {
  const w = await world(8);
  // The settings before 3 Nov 2026; the newer defaults (2 per coin) are covered in engine-retune.test.ts.
  await cfg(`events_per_coin = 1, events_min = 3, events_max = 6, event_warn_minutes = 4,
             event_kinds = '[[40,8,25,3000,5000,0],[12,8,20,3000,5000,100],[48,20,90,1000,2500,45]]'`);
  const mon = await MON();
  const d0 = await dayOf(mon);
  let total = 0;
  for (let d = d0 - 7; d < d0 + 23; d++) {   // includes Sunday Nov 1 2026 (DST ends)
    const ev = await events(w.seasonId, w.live, d);
    assert.deepEqual(ev, await events(w.seasonId, w.live, d), 'same secret, same day: same events');
    assert.ok(ev.length >= 3 && ev.length <= 6, `day ${d}: ${ev.length}`);
    assert.equal(new Set(ev.map((e) => e.t)).size, ev.length, 'one event per coin per day');
    for (const e of ev) {
      const t = await q1(`select to_char(to_timestamp($1::bigint * 15) at time zone 'America/Los_Angeles', 'HH24:MI') s,
                                 to_char(to_timestamp($2::bigint * 15) at time zone 'America/Los_Angeles', 'HH24:MI') e,
                                 xtal_private.engine_la_day($1, 15) dd`, [e.s, e.e]);
      assert.equal(t.dd, d, 'starts on its own day');
      assert.ok(t.s >= '08:00' && t.e <= '21:00', `window ${t.s}-${t.e}`);
      assert.equal(BigInt(e.s) - BigInt(e.w), 16n, '4-minute warning');
      const minutes = Number(BigInt(e.e) - BigInt(e.s)) / 4;
      // v4 kinds: crash (always down), spike (always up), run (either way)
      if (e.kind === 0) assert.ok(minutes >= 8 && minutes <= 25 && e.total_bps >= 3000 && e.total_bps <= 5000 && e.up === false, JSON.stringify(e));
      else if (e.kind === 1) assert.ok(minutes >= 8 && minutes <= 20 && e.total_bps >= 3000 && e.total_bps <= 5000 && e.up === true, JSON.stringify(e));
      else assert.ok(minutes >= 20 && minutes <= 90 && e.total_bps >= 1000 && e.total_bps <= 2500, JSON.stringify(e));
    }
    total += ev.length;
  }
  assert.ok(total / 30 > 3.8 && total / 30 < 5.2, `average ${total / 30} a day`);
  // a different season secret gives a different schedule
  const before = await events(w.seasonId, w.live, d0);
  await c.query(`update xtal_private.engine_secret set secret = decode($1, 'hex')`, ['ef'.repeat(32)]);
  const other = (await c.query(`select ticker_id::int t, start_step::text s from xtal_private.engine_day_events(decode($2, 'hex'), $1, $3, ${w.live})`,
    [w.seasonId, 'ef'.repeat(32), d0])).rows;
  assert.notDeepEqual(other, before.map((e) => ({ t: e.t, s: e.s })));
  // only coins of this season, never with only one coin
  const one = await c.query(`select * from xtal_private.engine_day_events(decode('${SECRET}', 'hex'), $1, $2, array[${w.ids[0]}]::bigint[])`, [w.seasonId, d0]);
  assert.ok(one.rows.length <= 1);
});

test('events move the coin the planned way by about the planned size; the rest of the market funds it; money conserved', async () => {
  const w = await world(8);
  const mon = await MON();
  let checked = 0;
  for (let d = (await dayOf(mon)); checked < 12; d++) {
    for (const e of await events(w.seasonId, w.live, d)) {
      await c.query('begin');
      await cfg('moods_enabled = false, tempo_enabled = false, p_jump_bps = 0'); // only the event moves
      const p0 = await q1(`select cash from public.pools where ticker_id = $1`, [e.t]);
      await run(w.seasonId, w.live, BigInt(e.w), BigInt(e.e) - 1n);
      const p1 = await q1(`select cash from public.pools where ticker_id = $1`, [e.t]);
      const realized = Number(p1.cash) / Number(p0.cash) - 1;
      const planned = e.total_bps / 10000;
      assert.equal(realized > 0, e.up, `direction ${JSON.stringify(e)} realized ${realized}`);
      assert.ok(Math.abs(realized) > planned * 0.4 && Math.abs(realized) < planned * 1.8, `size: planned ${planned}, realized ${realized.toFixed(3)}`);
      const others = await q1(`select count(*) filter (where step_no between $1 and $2) n from public.ledger where type = 'engine' and ticker_id <> $3`, [e.w, e.e, e.t]);
      assert.ok(Number(others.n) > 0, 'other coins fund the move');
      assert.deepEqual(await invariants(c), []);
      await c.query('rollback');
      checked++;
    }
  }
});

test('moods: bull days lean up, bear days lean down, chop follows the trend; the lean is capped', async () => {
  const mon = await MON();
  const lean = async (weights: string) => {
    const v = await world(8);
    await cfg(`swings_enabled = false, events_enabled = false, tempo_enabled = false, p_jump_bps = 5000, mood_weights = '${weights}', mood_bias_bps = 1500`);
    await run(v.seasonId, v.live, mon + 40n * 240n, mon + 40n * 240n + 1599n); // 10:00-16:40, about 6,400 moves
    const m = (await moverRows(v.seasonId)).rows;
    return m.filter((r) => BigInt(r.d) > 0n).length / m.length;
  };
  const bull = await lean('[100,0.001,0.001]'), bear = await lean('[0.001,100,0.001]');
  const w = await world(8);
  assert.ok(bull > 0.55, `bull share of up moves ${bull}`);
  assert.ok(bear < 0.45, `bear share of up moves ${bear}`);
  const m = await q1(`select max(abs(xtal_private.engine_mood(decode('${SECRET}', 'hex'), $1, d, t))) mx,
                             count(*) filter (where xtal_private.engine_mood(decode('${SECRET}', 'hex'), $1, d, t) is null)::float / count(*) chop
                        from generate_series(9000, 9400) d, unnest(array[${w.ids.join(',')}]) t`, [w.seasonId]);
  assert.ok(Number(m.mx) <= 0.05, `lean ${m.mx} within mood_bias_bps 500`);
  assert.ok(m.chop > 0.33 && m.chop < 0.47, `chop share ${m.chop}`);
  await cfg('moods_enabled = false');
  assert.equal((await q1(`select xtal_private.engine_mood(decode('${SECRET}', 'hex'), $1, 9000, $2) m`, [w.seasonId, w.ids[0]])).m, null);
});

test('tempo: calm about every 3.5 min, normal about every 100 s, busy about every 25 s; player trades make a coin busy', async () => {
  const mon = await MON();
  const perHour = async (weights: string) => {
    const v = await world(8);
    await cfg(`events_enabled = false, moods_enabled = false, tempo_weights = '${weights}'`);
    await run(v.seasonId, v.live, mon + 40n * 240n, mon + 40n * 240n + 959n); // 4 hours of steps
    return (await moverRows(v.seasonId)).rows.length / 8 / 4;
  };
  const calm = await perHour('[100,0.001,0.001]'), normal = await perHour('[0.001,100,0.001]'), busy = await perHour('[0.001,0.001,100]');
  const w = await world(8);
  assert.ok(calm > 11 && calm < 23, `calm ${calm}/h (expect ~17)`);
  assert.ok(normal > 27 && normal < 45, `normal ${normal}/h (expect ~36)`);
  assert.ok(busy > 115 && busy < 175, `busy ${busy}/h (expect ~144)`);
  // three player trades on a coin within 5 minutes: busy odds for that coin at the current step
  await cfg(`tempo_weights = '[100,0.001,0.001]'`);
  await c.query(`update public.config set value = 0 where key = 'TRADE_MIN_INTERVAL_MS'`);
  const t = w.ids[2];
  const step = BigInt((await q1(`select floor(extract(epoch from now()) / 15)::bigint s`)).s);
  const fire = async () => (await q1(`select xtal_private.engine_fire_bps(decode('${SECRET}', 'hex'), $1, $2, $3) b`, [w.seasonId, step.toString(), t])).b;
  assert.equal(await fire(), 700, 'calm before trades');
  for (let i = 0; i < 3; i++) {
    const u = await addPlayer(c, `tempo_${i}_${Math.floor(Math.random() * 1e5)}`);
    await asUser(c, u, () => c.query(`select public.execute_trade($1, 'buy', 500, null)`, [t]));
  }
  assert.equal(await fire(), 6000, 'busy after 3 trades in 5 minutes');
});

test('trending flags: warning before an event (direction hidden), active during it, nothing after; get_market carries them', async () => {
  const w = await world(8);
  const mon = await MON();
  const [e] = await events(w.seasonId, w.live, await dayOf(mon));
  const flags = async (s: bigint) => (await q1(`select xtal_private.engine_event_flags($1) f`, [s.toString()])).f as Array<Record<string, string>>;
  const warn = (await flags(BigInt(e.w))).find((f) => f.ticker_id === String(e.t))!;
  assert.equal(warn.phase, 'warning');
  assert.deepEqual(Object.keys(warn).sort(), ['phase', 'ticker_id', 'until'], 'no direction or size is revealed');
  assert.equal(new Date(warn.until).getTime(), Number(e.s) * 15000);
  assert.equal((await flags(BigInt(e.s))).find((f) => f.ticker_id === String(e.t))!.phase, 'active');
  assert.equal((await flags(BigInt(e.e))).find((f) => f.ticker_id === String(e.t)), undefined);
  assert.equal((await flags(BigInt(e.w) - 1n)).find((f) => f.ticker_id === String(e.t)), undefined);
  // halted or engine off: no flags
  await cfg('engine_enabled = false');
  assert.deepEqual(await flags(BigInt(e.s)), []);
  await cfg('engine_enabled = true');
  // through the real Data API as a signed-in player: 'events' is present (an array) in both answer shapes
  const { API_URL, ANON_KEY, SERVICE_ROLE_KEY } = local();
  const admin = createClient(API_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false } });
  const code = await addCode(c);
  const created = await admin.auth.admin.createUser({ email: 'v3flags@xtal.local', password: 'v3-flags-pass', email_confirm: true, user_metadata: { username: 'v3flags', invite_code: code } });
  await admit(c, created.data.user!.id); // admitted from the launch queue, as after opening
  const api = createClient(API_URL, ANON_KEY, { auth: { persistSession: false } });
  await api.auth.signInWithPassword({ email: 'v3flags@xtal.local', password: 'v3-flags-pass' });
  const first = await api.rpc('get_market', { p_since: null });
  assert.equal(first.error, null);
  assert.ok(Array.isArray(first.data.events));
  const again = await api.rpc('get_market', { p_since: first.data.version });
  assert.equal(again.data.changed, false);
  assert.ok(Array.isArray(again.data.events));
  assert.equal((await api.schema('xtal_private' as never).rpc('engine_day_events', {})).error !== null, true, 'schedule is not reachable by players');
});

test('a simulated busy day with everything on: conservation, band, cash > 0, and one step stays cheap', async () => {
  const w = await world(8);
  const mon = await MON();
  await run(w.seasonId, w.live, mon + 32n * 240n, mon + 32n * 240n + BigInt(4 * 60 * 14 - 1)); // 08:00-22:00 Monday
  assert.deepEqual(await invariants(c), []);
  const band = await q1(`select max(case when rot_net >= 0 then rot_net::numeric / rot_up_limit else -rot_net::numeric / rot_limit end) worst, min(cash) low from public.pools where season_id = $1`, [w.seasonId]);
  assert.ok(Number(band.worst) <= 1 && Number(band.low) > 0, JSON.stringify(band));
  const t0 = performance.now();
  await run(w.seasonId, w.live, mon + 32n * 240n + 4000n, mon + 32n * 240n + 4039n);
  const perStep = (performance.now() - t0) / 40;
  assert.ok(perStep < 25, `${perStep.toFixed(1)} ms per step for 8 coins`);
  console.log(`   one engine step for 8 coins: ${perStep.toFixed(1)} ms`);
});
