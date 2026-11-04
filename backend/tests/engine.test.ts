// Market engine v2 (docs/ENGINE_SPEC.md section 12, tests 1-16). LOCAL Supabase only.
// The engine reads only the real clock; tests move the stored step baseline (market_state.last_step_no)
// to create gaps, and call engine_step directly where a test needs many steps.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import type pg from 'pg';
import { addPlayer, asUser, closeAll, connect, freshSeason, invariants, trade, wipe } from './helpers.ts';

let c: pg.Client;
before(async () => { c = await connect(); });
after(closeAll);

const SECRET = 'ab'.repeat(32);
const q1 = async (sql: string, params: unknown[] = []) => (await c.query(sql, params)).rows[0];
const curStep = async () => BigInt((await q1(`select floor(extract(epoch from now()) / step_seconds)::bigint s from xtal_private.engine_config`)).s);
const setLast = (s: bigint) => c.query('update xtal_private.market_state set last_step_no = $1', [s.toString()]);
const engineCfg = (sets: string) => c.query(`update xtal_private.engine_config set ${sets}`);
// The configured catch-up cap (swings): 2000 bps before 3 Nov 2026, 500 since (20261104051836_engine_daytime_events).
const catchupCap = async () => Number((await q1('select swing_catchup_cap_bps v from xtal_private.engine_config')).v);
const market = (user: string, since: string | null = null, k = c) =>
  asUser(k, user, async () => (await k.query('select public.get_market($1) m', [since])).rows[0].m);
const engineRows = async (kind = 'engine') =>
  (await c.query(`select step_no::text, jump_idx, ticker_id::text, pool_cash_delta::text d from public.ledger
                   where type = $1 order by id`, [kind])).rows;

// Fresh open season, engine ON, fixed secret, players with plenty of cash, no trade spacing.
async function world(nTickers = 4, players = 3) {
  const w = await freshSeason(c, nTickers);
  await c.query(`update xtal_private.engine_secret set secret = decode($1, 'hex')`, [SECRET]);
  await c.query(`update public.config set value = case key when 'START_BALANCE' then 1000000 else value end`);
  const users: string[] = [];
  for (let i = 0; i < players; i++) users.push(await addPlayer(c, `eng_${i}_${Math.floor(Math.random() * 1e6)}`.slice(0, 20)));
  await engineCfg('engine_enabled = true');
  const live = `(select array_agg(ticker_id order by ticker_id) from public.pools where season_id = ${w.seasonId})`;
  return { ...w, users, live };
}
const runSteps = (seasonId: string, live: string, from: bigint, to: bigint, ah = false) =>
  c.query(`select sum(xtal_private.engine_step($1, s, $4, (select secret from xtal_private.engine_secret where season_id = $1), ${live}))::int n
             from generate_series($2::bigint, $3::bigint) s`, [seasonId, from.toString(), to.toString(), ah]);

test('1. same secret and step give the same moves on two fresh databases', async () => {
  const capture = async () => {
    const w = await world(4, 0);
    await runSteps(w.seasonId, w.live, 1000000n, 1000300n);
    return engineRows();
  };
  const a = await capture();
  const b = await capture();
  assert.ok(a.length > 100, `${a.length} moves`);
  assert.deepEqual(a, b);
});

test('2. 100,000 steps with trades in between: invariants (a)-(d) hold, pools stay positive', async () => {
  const w = await world(4, 6);
  await setLast(10n ** 15n); // keep advance_market (inside trades) out of the way of the direct steps
  let base = 2000000n;
  for (let chunk = 0; chunk < 10; chunk++) {
    await c.query(`do $$
      declare s bigint; u uuid; t bigint; h bigint; v jsonb;
              secret bytea := (select secret from xtal_private.engine_secret where season_id = ${w.seasonId});
              live bigint[] := ${w.live};
      begin
        perform setseed(${(chunk + 1) / 20});
        for s in ${base} .. ${base + 9999n} loop
          perform xtal_private.engine_step(${w.seasonId}, s, (s % 7 = 0), secret, live);
          if s % 10 = 0 then
            select user_id into u from public.profiles order by random() limit 1;
            t := live[1 + floor(random() * array_length(live, 1))::int];
            perform set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated',
              'session_id', (select id from auth.sessions where user_id = u limit 1))::text, true);
            select coins into h from public.holdings where user_id = u and ticker_id = t;
            begin
              if coalesce(h, 0) > 0 and random() < 0.5 then
                perform public.execute_trade(t, 'sell', greatest(1, (h * random())::bigint));
              else
                perform public.execute_trade(t, 'buy', 100 + floor(random() * 2000)::bigint);
              end if;
            exception when sqlstate 'XT400' then null;   -- business rejections (limits) are expected
            end;
          end if;
          if s % 1000 = 0 then
            v := xtal_private.check_invariants();
            if jsonb_array_length(v) > 0 then raise exception 'invariants at step %: %', s, v; end if;
          end if;
        end loop;
      end $$`);
    base += 10000n;
  }
  assert.deepEqual(await invariants(c), []);
  const stats = await q1(`select count(*) filter (where type = 'engine')::int moves, count(*) filter (where type in ('buy','sell'))::int trades,
                                (select bool_and(cash > 0 and coins > 0) from public.pools) positive from public.ledger`);
  assert.ok(stats.moves > 10000 && stats.trades > 1000, JSON.stringify(stats));
  assert.equal(stats.positive, true);
});

test('3. every jump <= max_jump_bps (swing pull may lift a tier move to it) and every catch-up <= swing_catchup_cap_bps, from actual cash', async () => {
  const w = await world(4, 0);
  await runSteps(w.seasonId, w.live, 3000000n, 3005000n);          // active hours
  await runSteps(w.seasonId, w.live, 3010000n, 3012000n, true);    // after hours
  for (let i = 0; i < 25; i++) {                                    // 25 catch-ups after long gaps
    await setLast((await curStep()) - 2000n - BigInt(i));
    await c.query(`update xtal_private.market_state set last_step_no = last_step_no`); // no-op, keeps intent explicit
    await c.query(`select xtal_private.engine_catchup($1, $2, 2000, (select secret from xtal_private.engine_secret where season_id = $1), ${w.live})`,
      [w.seasonId, (9000000n + BigInt(i)).toString()]);
  }
  // cash before each row = running sum of all earlier pool cash deltas for that ticker (seed, trades, engine)
  const r = await q1(`with h as (
      select type, step_no, jump_idx, abs(pool_cash_delta) d,
             nullif(sum(pool_cash_delta) over (partition by ticker_id order by id) - pool_cash_delta, 0) as before
        from public.ledger where ticker_id is not null)
    select max(d * 10000.0 / before) filter (where type = 'engine' and step_no < 3010000) active_max,
           max(d * 10000.0 / before) filter (where type = 'engine' and step_no >= 3010000) ah_max,
           max(d * 10000.0 / before) filter (where type = 'engine_catchup') catchup_max,
           count(*) filter (where type = 'engine_catchup') catchup_rows from h`);
  assert.ok(Number(r.active_max) <= 400, `active ${r.active_max}`);
  assert.ok(Number(r.ah_max) <= 120, `after hours ${r.ah_max}`);
  assert.ok(Number(r.catchup_max) <= await catchupCap(), `catch-up ${r.catchup_max}`);
  assert.ok(Number(r.catchup_rows) > 0);
});

test('4. rounding: every step is exactly zero-sum for 10,000 random pool sizes, tiny pools included', async () => {
  const w = await world(4, 0);
  await c.query(`do $$
    declare i int; secret bytea := (select secret from xtal_private.engine_secret where season_id = ${w.seasonId});
            live bigint[] := ${w.live};
    begin
      perform setseed(0.3);
      for i in 1 .. 10000 loop
        update public.pools set cash = case when random() < 0.3 then 1 + floor(random() * 500)::bigint
                                            else 1 + floor(power(10, 2 + random() * 9))::bigint end,
                                rot_net = 0, rot_limit = 999999999999
         where season_id = ${w.seasonId};
        perform xtal_private.engine_step(${w.seasonId}, 4000000 + i, false, secret, live);
      end loop;
    end $$`);
  const bad = await q1(`select count(*)::int n from (select step_no from public.ledger where type = 'engine'
                         group by step_no having sum(pool_cash_delta) <> 0) x`);
  const moves = await q1(`select count(distinct step_no)::int n from public.ledger where type = 'engine'`);
  assert.equal(bad.n, 0);
  assert.ok(moves.n > 3000, `${moves.n} steps moved`);
  await wipe(c); // pool sizes were forced, so this world's ledger no longer reconciles by design
});

test('5. overflow: a pool at 10^12 - 1 cash steps without error; above the cap is rejected', async () => {
  const w = await world(4, 0);
  const first = (await q1(`select min(ticker_id)::text t from public.pools`)).t;
  await c.query(`update public.pools set cash = 999999999999, rot_limit = 999999999999 where ticker_id = $1`, [first]);
  const n = (await runSteps(w.seasonId, w.live, 5000000n, 5000400n)).rows[0].n;
  assert.ok(n > 0);
  await assert.rejects(c.query(`update public.pools set cash = 1000000000000 where ticker_id = $1`, [first]), /pools_cash_cap/);
  await wipe(c);
});

test('6. gaps: 30 s and 4 min replay steps; 5 min 30 s, 1 h and 3 days apply exactly one capped catch-up', async () => {
  // 15-second steps (engine v3): the quiet gap is 20 steps = 5 minutes
  for (const [label, gap] of [['30s', 2n], ['4m', 16n], ['5m30s', 22n], ['1h', 240n], ['3d', 17280n]] as const) {
    const w = await world(4, 1);
    await engineCfg('p_jump_bps = 5000');
    const cur = await curStep();
    await setLast(cur - gap);
    const m = await market(w.users[0], null);
    const eng = await engineRows('engine');
    const cu = await engineRows('engine_catchup');
    if (gap <= 20n) {
      assert.equal(cu.length, 0, label);
      assert.ok(eng.every((r) => BigInt(r.step_no) > cur - gap && BigInt(r.step_no) <= cur), label);
      assert.equal(m.catchup, null, label);
    } else {
      assert.equal(eng.length, 0, label);
      const state = (await q1('select last_catchup c from xtal_private.market_state')).c;
      if (cu.length === 0) {
        // The spec's safe skip (about 0.5% of 3-day catch-ups, see test 18): no pool could absorb the rounding remainder
        // within its cap, so nothing moves. The baseline still advances (checked below) and the market is unchanged.
        assert.equal(state, null, `${label}: a skipped catch-up leaves no catch-up record`);
      } else {
        assert.ok(cu.length >= 2 && cu.every((r) => BigInt(r.step_no) === cur), label);
        assert.equal(state.step_no, cur.toString(), label);
        const cap = await catchupCap();
        assert.ok(state.moves.every((x: any) => Math.abs(x.bps) <= cap), `${label} ${JSON.stringify(state.moves)}`);
      }
    }
    assert.equal((await q1('select last_step_no::text s from xtal_private.market_state')).s, cur.toString(), label);
    assert.deepEqual(await invariants(c), [], label);
  }
});

test('7. 50 get_market calls in a row after a gap: exactly one catch-up', async () => {
  const w = await world(4, 1);
  await setLast((await curStep()) - 600n);
  let seen = 0;
  for (let i = 0; i < 50; i++) if ((await market(w.users[0], '0')).catchup) seen++;
  const groups = await q1(`select count(distinct step_no)::int n from public.ledger where type = 'engine_catchup'`);
  assert.equal(groups.n, 1);
  assert.ok(seen >= 1);
});

test('8. after-hours selection across the DST change (Nov 1 2026, repeated 1 AM)', async () => {
  const ah = async (iso: string) => (await q1(
    `select xtal_private.engine_after_hours(floor(extract(epoch from $1::timestamptz) / 30)::bigint, 30, 22, 7) a`, [iso])).a;
  assert.equal(await ah('2026-10-31T13:59:00Z'), true);   // 06:59 PDT
  assert.equal(await ah('2026-10-31T14:00:00Z'), false);  // 07:00 PDT
  assert.equal(await ah('2026-11-01T04:59:30Z'), false);  // Oct 31 21:59 PDT
  assert.equal(await ah('2026-11-01T05:00:00Z'), true);   // Oct 31 22:00 PDT
  assert.equal(await ah('2026-11-01T08:30:00Z'), true);   // first 01:30 (PDT)
  assert.equal(await ah('2026-11-01T09:30:00Z'), true);   // repeated 01:30 (PST)
  assert.equal(await ah('2026-11-01T14:59:30Z'), true);   // 06:59 PST
  assert.equal(await ah('2026-11-01T15:00:00Z'), false);  // 07:00 PST
  assert.equal(await ah('2026-11-02T05:59:30Z'), false);  // Nov 1 21:59 PST
  assert.equal(await ah('2026-11-02T06:00:00Z'), true);   // Nov 1 22:00 PST
  // The repeated hour is still after-hours, and only every 4th step can fire: 01:00-02:00 PDT plus PST = 2 h.
  const n = await q1(`select count(*) filter (where xtal_private.engine_after_hours(s, 30, 22, 7) and s % 4 = 0)::int eligible,
                             count(*)::int steps
                        from generate_series(floor(extract(epoch from '2026-11-01T08:00:00Z'::timestamptz) / 30)::bigint,
                                             floor(extract(epoch from '2026-11-01T10:00:00Z'::timestamptz) / 30)::bigint - 1) s`);
  assert.deepEqual(n, { eligible: 60, steps: 240 });
});

test('9. clock backwards: a baseline in the future does nothing and raises nothing', async () => {
  const w = await world(4, 1);
  const future = (await curStep()) + 1000n;
  await setLast(future);
  await market(w.users[0], null);
  await trade(c, w.users[0], w.tickers[0], 'buy', '500');
  assert.equal((await engineRows()).length, 0);
  assert.equal((await q1('select last_step_no::text s from xtal_private.market_state')).s, future.toString());
  assert.equal((await q1('select count(*)::int n from xtal_private.engine_errors')).n, 0);
});

test('10. 50 simultaneous get_market calls at a due step: the step is applied exactly once', async () => {
  const w = await world(4, 1);
  await engineCfg('p_jump_bps = 5000');
  const conns = await Promise.all(Array.from({ length: 50 }, () => connect()));
  for (let attempt = 0; attempt < 3; attempt++) {
    const cur = await curStep();
    await setLast(cur - 1n);
    await Promise.all(conns.map((k) => market(w.users[0], null, k)));
    const r = await q1(`select count(*)::int rows, count(distinct (jump_idx, ticker_id))::int distinct_rows
                          from public.ledger where type = 'engine' and step_no = $1`, [cur.toString()]);
    assert.equal(r.rows, r.distinct_rows);
    if (r.rows > 0) break; // a step that fired; with p_jump 50% x 4 tickers this is almost always attempt 0
  }
  assert.equal((await q1('select count(*)::int n from xtal_private.engine_errors')).n, 0);
  assert.deepEqual(await invariants(c), []);
});

test('11. trades racing steps: 10,000 mixed operations, no deadlocks, every step once, invariants hold', async () => {
  const w = await world(4, 20);
  await engineCfg(`p_jump_bps = 5000, ah_p_jump_bps = 5000, ah_every_steps = 1, step_seconds = 5`); // same odds day and night // 5-second steps so many come due during the run
  await setLast(BigInt(Math.floor(Date.now() / 1000 / 5)) - 1n);
  const conns = await Promise.all(Array.from({ length: 20 }, () => connect()));
  const failures: string[] = [];
  let trades = 0, reads = 0;
  await Promise.all(conns.map(async (k, i) => {
    for (let n = 0; n < 500; n++) {
      await new Promise((r) => setTimeout(r, 80)); // spread 10,000 operations over ~40 s so several steps come due
      try {
        if (n % 3 === 0) { await market(w.users[i], null, k); reads++; }
        else {
          const t = w.tickers[(i + n) % w.tickers.length];
          await asUser(k, w.users[i], () => k.query(`select public.execute_trade($1, $2, $3)`, [t, 'buy', 100 + (n % 7) * 50]));
          trades++;
        }
      } catch (e: any) {
        if (!/^[A-Z_]+$/.test(e.message)) failures.push(e.message); // business codes (limits) are fine
      }
    }
  }));
  assert.deepEqual(failures.filter((m) => /deadlock/i.test(m)), []);
  assert.deepEqual(failures, []);
  assert.ok(trades > 5000 && reads > 3000, `${trades} trades, ${reads} reads`);
  const dup = await q1(`select count(*)::int n from (select step_no, jump_idx, ticker_id from public.ledger
                          where type = 'engine' group by 1, 2, 3 having count(*) > 1) x`);
  assert.equal(dup.n, 0);
  const steps = (await q1(`select count(distinct step_no)::int n from public.ledger where type = 'engine'`)).n;
  assert.ok(steps > 3, `${steps} steps moved`);
  assert.equal((await q1('select count(*)::int n from xtal_private.engine_errors')).n, 0);
  assert.deepEqual(await invariants(c), []);
  await engineCfg('step_seconds = 15');
});

test('12. reset during heavy polling: no partial state, no engine moves in the closed season', async () => {
  const w = await world(4, 10);
  await engineCfg(`p_jump_bps = 5000, ah_p_jump_bps = 5000, ah_every_steps = 1, step_seconds = 5`); // same odds day and night
  await setLast(BigInt(Math.floor(Date.now() / 1000 / 5)) - 1n);
  await c.query(`update public.seasons set starts_at = now() - interval '1 hour', ends_at = now() + interval '3 seconds' where status = 'open'`);
  const conns = await Promise.all(Array.from({ length: 10 }, () => connect()));
  let stop = false;
  const pollers = conns.map(async (k, i) => {
    while (!stop) {
      try { await market(w.users[i], null, k); } catch { /* the new season may not include a brand-new wallet yet */ }
    }
  });
  await new Promise((r) => setTimeout(r, 3500));
  const reset = (await q1(`select xtal_private.run_job('season_clock') r`)).r;
  await new Promise((r) => setTimeout(r, 6000));
  stop = true;
  await Promise.all(pollers);
  assert.equal(reset.action, 'reset');
  const old = await q1(`select id::text, closed_at from public.seasons where status = 'closed'`);
  const late = await q1(`select count(*)::int n from public.ledger where season_id = $1 and type = 'engine' and created_at > $2`, [old.id, old.closed_at]);
  assert.equal(late.n, 0);
  assert.equal((await q1(`select count(*)::int n from public.seasons where status = 'open'`)).n, 1);
  assert.equal((await q1(`select count(*)::int n from xtal_private.engine_errors`)).n, 0);
  assert.deepEqual(await invariants(c), []);
  await engineCfg('step_seconds = 15');
});

test('13. kill switch off for 2 hours, then on: no catch-up burst', async () => {
  const w = await world(4, 1);
  await engineCfg('engine_enabled = false');
  const cur = await curStep();
  await setLast(cur - 240n);
  await market(w.users[0], null);
  assert.equal((await q1('select last_step_no::text s from xtal_private.market_state')).s, cur.toString());
  await engineCfg('engine_enabled = true');
  await market(w.users[0], null);
  await setLast(cur - 1n); // one step of "time" passes with the engine back on
  await market(w.users[0], null);
  assert.equal((await engineRows('engine_catchup')).length, 0);
  assert.ok((await engineRows('engine')).every((r) => BigInt(r.step_no) === cur));
});

test('14. trading halted: the engine is a no-op and trades are rejected', async () => {
  const w = await world(4, 1);
  await c.query(`update public.config set value = 1 where key = 'TRADING_HALTED'`);
  const cur = await curStep();
  await setLast(cur - 5n);
  await market(w.users[0], null);
  assert.equal((await engineRows()).length, 0);
  assert.equal((await q1('select last_step_no::text s from xtal_private.market_state')).s, cur.toString());
  await assert.rejects(trade(c, w.users[0], w.tickers[0], 'buy', '500'), /TRADING_HALTED/);
  await c.query(`update public.config set value = 0 where key = 'TRADING_HALTED'`);
});

test('15. an exception inside engine_step: reads still work, logged once, trades still execute', async () => {
  const w = await world(4, 1);
  const original = (await q1(`select pg_get_functiondef('xtal_private.engine_step(bigint,bigint,boolean,bytea,bigint[])'::regprocedure) d`)).d;
  await c.query(`create or replace function xtal_private.engine_step(p_season bigint, p_step bigint, p_after_hours boolean,
                   p_secret bytea, p_live bigint[]) returns integer language plpgsql set search_path = '' as $$
                 begin raise exception 'injected engine failure'; end $$`);
  try {
    // 16 steps (4 minutes): below the 20-step catch-up gap, and long enough to include an after-hours step
    // (one in 8), so the failing engine_step is reached at any time of day
    const cur = await curStep();
    await setLast(cur - 16n);
    const m = await market(w.users[0], null);
    assert.equal(m.changed, true);
    await setLast(cur - 16n);
    await market(w.users[0], null);
    const r = await trade(c, w.users[0], w.tickers[0], 'buy', '500');
    assert.ok(r.receipt_id);
    const errs = (await c.query('select where_, message from xtal_private.engine_errors')).rows;
    assert.equal(errs.length, 1);
    assert.match(errs[0].message, /injected engine failure/);
  } finally {
    await c.query(original);
  }
  assert.deepEqual(await invariants(c), []);
});

test('16. reconcile catches a hand-corrupted rot_net, halts trading and turns the engine off', async () => {
  const w = await world(4, 1);
  await setLast((await curStep()) - 3n);
  await market(w.users[0], null);
  await c.query(`update public.pools set rot_net = rot_net + 1 where ticker_id = $1`, [w.tickers[0]]);
  const r = (await q1(`select xtal_private.run_invariant_check() r`)).r;
  assert.equal(r.ok, false);
  assert.equal(r.trading_halted, true);
  assert.equal(r.engine_enabled, false);
  const alert = await q1(`select detail from xtal_private.admin_alerts where kind = 'invariant_violation' order by id desc limit 1`);
  assert.ok(JSON.stringify(alert.detail).includes('rot_net_vs_ledger'));
  await wipe(c);
});

test('17. release jump sizes (migration 20261028234000): larger jumps, still capped, band and invariants hold over 6,000 steps', async () => {
  const w = await world(4, 0);
  await engineCfg('events_enabled = false, moods_enabled = false, tempo_enabled = false'); // the tier mechanism alone (v3 extras: engine-v3.test.ts)
  await c.query((await import('node:fs')).readFileSync(new URL('../../supabase/migrations/20261028234000_engine_jump_sizes.sql', import.meta.url), 'utf8'));
  const cfg = await q1('select p_jump_bps, tiers, max_jump_bps, band_bps from xtal_private.engine_config');
  assert.equal(cfg.p_jump_bps, 3000);
  assert.ok(cfg.max_jump_bps >= 400 && cfg.band_bps >= 3000); // v3 widened the band to 6500
  let base = 6000000n;
  for (let i = 0; i < 3; i++) { await runSteps(w.seasonId, w.live, base, base + 1999n); base += 2000n; }
  assert.deepEqual(await invariants(c), []);
  // One jump = the jumping pool plus the donors that fund it; its size is the largest relative change in that group.
  const r = await q1(`with h as (
      select type, step_no, jump_idx, abs(pool_cash_delta) d,
             nullif(sum(pool_cash_delta) over (partition by ticker_id order by id) - pool_cash_delta, 0) as before
        from public.ledger where ticker_id is not null and type in ('seed', 'engine')),
    j as (select max(d * 10000.0 / before) bps from h where type = 'engine' group by step_no, jump_idx)
    select max(bps) max_bps, avg(bps) avg_bps, count(*) filter (where bps >= 250) big, count(*) moves from j`);
  assert.ok(Number(r.moves) > 2000, `${r.moves} jumps`);
  assert.ok(Number(r.max_bps) <= 400, `max ${r.max_bps}`);
  assert.ok(Number(r.avg_bps) > 95 && Number(r.avg_bps) < 135, `avg ${r.avg_bps}`);   // previous tiers averaged about 57
  assert.ok(Number(r.big) / Number(r.moves) > 0.05, `${r.big}/${r.moves} jumps of 2.5%+`);
  const band = await q1(`select max(abs(rot_net)::numeric / nullif(rot_limit, 0)) worst from public.pools`);
  assert.ok(Number(band.worst) <= 1, `rot_net/rot_limit ${band.worst}`);
  await wipe(c);
});

test('18. catch-up is applied in at least 98% of random steps and gaps, and every applied one is zero-sum and within its cap', async () => {
  const w = await world(4, 0);
  const live = `(select array_agg(ticker_id order by ticker_id) from public.pools where season_id = ${w.seasonId})`;
  const base = Math.floor(Date.now() / 30000);
  let applied = 0, skipped = 0;
  const cap = await catchupCap();
  for (const gap of [11, 120, 8640]) {
    for (let i = 0; i < 200; i++) {
      await c.query('begin');
      const r = await c.query(`select xtal_private.engine_catchup($1, $2, $3, (select secret from xtal_private.engine_secret where season_id = $1), ${live}) n`,
        [w.seasonId, String(base + i * 7), String(gap)]);
      if (r.rows[0].n === 0) skipped++;
      else {
        applied++;
        const moves = (await c.query(`select pool_cash_delta d, (select cash from public.pools p where p.ticker_id = l.ticker_id) after
                                        from public.ledger l where type = 'engine_catchup' and step_no = $1`, [String(base + i * 7)])).rows;
        assert.equal(moves.reduce((a: bigint, m: any) => a + BigInt(m.d), 0n), 0n, 'zero-sum');
        for (const m of moves) assert.ok((BigInt(m.d) < 0n ? -BigInt(m.d) : BigInt(m.d)) <= ((BigInt(m.after) - BigInt(m.d)) * BigInt(cap)) / 10000n, `within the cap of the cash before the move: ${m.d} of ${m.after}`);   // the cap applies to cash BEFORE the move
      }
      await c.query('rollback');
    }
  }
  assert.ok(applied / (applied + skipped) >= 0.98, `${applied} applied, ${skipped} skipped`);
});
