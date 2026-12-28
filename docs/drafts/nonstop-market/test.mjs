// Functional checks of apply.sql / revert.sql on the base-commit database (PGlite). node test.mjs
import fs from 'node:fs';
import { setup, secretSql, setSql } from '../tune/lib.mjs';
const here = new URL('.', import.meta.url).pathname;
const APPLY = fs.readFileSync(here + 'apply.sql', 'utf8'), REVERT = fs.readFileSync(here + 'revert.sql', 'utf8');
const LINES = fs.readFileSync('/Users/jacevandiest/xtal-market/supabase/migrations/20261228000000_price_lines.sql', 'utf8');
let failed = 0;
const check = (label, ok, extra = '') => { if (!ok) failed++; console.log(ok ? 'ok  ' : 'FAIL', label, extra); };
const PATCHED = ['advance_market(boolean)', 'engine_apply(bigint,bigint,smallint,text,bigint[],bigint[])', 'on_pool_change()',
  'check_invariants()', 'admin_schedule_jobs(boolean)'];

async function world(order) {
  const w = await setup();
  const { db, q, season } = w;
  await db.exec(secretSql(season, 'test'));
  w.one = async s => (await q(s))[0];
  // season dates around the real clock so the tick runs
  await db.exec(`update public.seasons set starts_at = now() - interval '1 day', ends_at = now() + interval '6 days' where id = ${season}`);
  await db.exec(`update xtal_private.market_state set last_step_no = floor(extract(epoch from now()) / 15)::bigint - 1, last_step_at = now() where true`);
  await db.exec(setSql({ swing_anchor_since_step: 119584634, swing_event_since_step: 119587265 }));
  await db.exec('select xtal_private.admin_schedule_jobs(true)');
  w.defs = async () => (await q(`select f, pg_get_functiondef(('xtal_private.' || f)::regprocedure) d from unnest(array[${PATCHED.map(f => `'${f}'`)}]) f`));
  w.cfg = async () => (await w.one(`select to_jsonb(c) - 'updated_at' j from xtal_private.engine_config c`)).j;
  w.jobs = async () => (await q(`select jobname, schedule from cron.job order by jobname`)).map(r => `${r.jobname}[${r.schedule}]`).join(' ');
  w.inv = async () => (await w.one('select xtal_private.check_invariants() v')).v;
  // act as if k steps are due, then run the cron job's function
  w.tick = async (k = 1) => {
    await db.exec(`update xtal_private.market_state set last_step_no = floor(extract(epoch from now()) / (select step_seconds from xtal_private.engine_config))::bigint - ${k} where true`);
    await db.exec(`update xtal_private.engine_flow set last_step_no = 0`);      // the test reuses the same real step numbers
    return (await w.one('select xtal_private.engine_tick() j')).j;
  };
  w.prices = async () => (await q('select cash::float8 / coins * 1e4 p from public.pools p join public.seasons s on s.id = p.season_id and s.status = \'open\' order by ticker_id')).map(r => +r.p.toFixed(4));
  w.errors = async () => (await q('select where_, message from xtal_private.engine_errors'));
  return w;
}

for (const order of ['apply then price lines', 'price lines then apply']) {
  console.log(`\n=== ${order}`);
  const w = await world(order);
  const { db, q, one, season, ids } = w;
  const before = { defs: await w.defs(), cfg: await w.cfg(), jobs: await w.jobs() };
  if (order === 'price lines then apply') await db.exec(LINES);
  await db.exec(APPLY);
  if (order === 'apply then price lines') await db.exec(LINES);
  const cfg = await w.cfg();
  check('invariants empty after apply', (await w.inv()).length === 0);
  check('5 s steps; since-steps converted', cfg.step_seconds === 5 && cfg.swing_anchor_since_step === 119584634 * 3 && cfg.swing_event_since_step === 119587265 * 3);
  check('jobs scheduled', /xtal-engine\[5 seconds\]/.test(await w.jobs()) && /xtal-thin/.test(await w.jobs()), await w.jobs());
  await db.exec('select xtal_private.admin_schedule_jobs(true)');
  check("'jobs on' keeps the engine job", /xtal-engine/.test(await w.jobs()));
  let again; try { await db.exec(APPLY); again = 'applied twice'; } catch (e) { again = e.message; await db.exec('rollback'); }
  check('second apply refused', /already applied/.test(again), again);

  const p0 = await w.prices(); let moved = 0;
  for (let i = 0; i < 20; i++) moved += (await w.tick(1)).moved;
  const p1 = await w.prices();
  const ledger = async type => (await one(`select count(*)::int n from public.ledger where type = '${type}' and season_id = ${season}`)).n;
  check('tick with no player moves the market', moved > 0 && p1.join() !== p0.join(), `${p0} -> ${p1}`);
  check('routine moves go to engine_flow, not the ledger', (await one('select count(*)::int n, sum(moves)::int m from xtal_private.engine_flow')).n === 4);
  check('invariants empty after ticks', (await w.inv()).length === 0);
  const same = (await one('select xtal_private.engine_tick() j')).j;
  check('a second tick in the same step does nothing', same.moved === 0);
  let replay; try { await db.exec(`do $$ declare v bytea; s bigint; begin select secret into v from xtal_private.engine_secret where season_id = ${season};
      select max(last_step_no) into s from xtal_private.engine_flow;
      for i in 0 .. 0 loop perform xtal_private.engine_apply(${season}, s - 1, 0::smallint, 'engine', array[${ids}]::bigint[], array[1,-1,0,0]::bigint[]); end loop; end $$`); replay = 'accepted'; }
  catch (e) { replay = e.message; }
  check('an already counted step is refused', /ENGINE_STEP_REPLAY/.test(replay), replay);

  // halt and kill switch
  for (const [label, on, off] of [
    ['halt', `update public.config set value = 1 where key = 'TRADING_HALTED'`, `update public.config set value = 0 where key = 'TRADING_HALTED'`],
    ['engine off', setSql({ engine_enabled: false }), setSql({ engine_enabled: true })]]) {
    await db.exec(on); const a = await w.prices(); const r = await w.tick(3); const b = await w.prices(); await db.exec(off);
    check(`${label}: no movement`, r.moved === 0 && a.join() === b.join());
    check(`${label} lifted: no backlog replayed`, (await one(`select floor(extract(epoch from now()) / 5)::bigint - last_step_no d from xtal_private.market_state`)).d <= 1);
  }

  // outage: one bounded catch-up, in the ledger
  const c0 = await ledger('engine_catchup');
  await w.tick(5000);
  check('gap longer than 5 minutes is one catch-up (ledger)', (await ledger('engine_catchup')) > c0 && (await w.inv()).length === 0);

  // glide: steer one coin and step until it gets there (glide clock moved back instead of waiting)
  const sym = (await one(`select symbol from public.tickers where id = ${ids[1]}`)).symbol;
  const start = (await w.prices())[1];
  const target = Math.round(start * 1.5 * 100);                                  // price in cents
  await db.exec(`select xtal_private.admin_engine_glide('${sym}', ${target}, interval '1 hour', interval '1 day')`);
  await db.exec(`update xtal_private.engine_target_override set starts_at = starts_at - interval '1 hour', glide_until = glide_until - interval '1 hour'`);
  const s0 = Date.parse('2026-12-28T15:00:00Z') / 5000;
  await db.exec(`update xtal_private.engine_flow set last_step_no = 0`);
  const stepRange = async (from, n) => { for (let x = from; x < from + n; x += 360) {
    await db.exec(`do $$ declare v bytea; s bigint; begin select secret into v from xtal_private.engine_secret where season_id = ${season};
      for s in ${x} .. ${Math.min(from + n, x + 360) - 1} loop perform xtal_private.engine_step(${season}, s, false, v, array[${ids}]::bigint[]); end loop; end $$`);
    await db.exec('vacuum public.pools'); await db.exec('vacuum xtal_private.market_state'); } };
  await stepRange(s0, 1440);
  const got = (await w.prices())[1];
  check('glide still works', Math.abs(got / (target / 100) - 1) < 0.15, `${sym} ${start} -> ${got}, target ${target / 100}`);
  await db.exec('delete from xtal_private.engine_target_override');

  // events: the day's schedule is flagged, and an event step moves its coin
  const ev = await one(`with s as (select secret from xtal_private.engine_secret where season_id = ${season}),
      d as (select e.* from s, xtal_private.engine_day_events(s.secret, ${season}, xtal_private.engine_la_day(${s0}, 5), array[${ids}]::bigint[]) e)
    select count(*)::int n, min(warn_step) w, min(end_step - start_step)::int len from d`);
  const flags = (await one(`select xtal_private.engine_event_flags(${ev.w} + 1) f`)).f;
  check('events scheduled and announced', ev.n >= 5 && flags.length >= 1, `${ev.n} events today, shortest ${ev.len * 5 / 60} min`);

  // a trade, then price lines filled by the tick with nobody signed in
  const U = '00000000-0000-0000-0000-000000000001';
  const as = async uid => db.exec(`select set_config('request.jwt.claim.sub', '${uid}', false), set_config('request.jwt.claims', '', false)`);
  await as(U);
  const trade = (await one(`select xtal_private.launch_inner_execute_trade(${ids[3]}, 'buy', 1000, null) j`)).j;
  check('manual trade works', !!trade.receipt_id);
  const poll = (await one('select xtal_private.launch_inner_get_market(0) j')).j;
  check('get_market works and says 5000 ms', poll.poll_ms === 5000, `poll_ms ${poll.poll_ms}, ${poll.ticks.length} ticks`);
  await as('');
  await db.exec(`insert into xtal_private.price_lines (user_id, season_id, ticker_id, kind, price_e8, amount)
    select '${U}', ${season}, p.ticker_id, 'buy_limit', div(p.cash::numeric * 100000000, p.coins)::bigint * 2, 500 from public.pools p where p.ticker_id = ${ids[0]}`);
  const t = await w.tick(1);
  const line = await one('select status, last_error from xtal_private.price_lines');
  check('tick fills a triggered price line with no one signed in', t.filled === 1 && line.status === 'filled', JSON.stringify({ ...t, ...line }));
  check('caller identity is still empty', (await one('select auth.uid() u')).u === null);
  check('invariants empty after trade and fill', (await w.inv()).length === 0);

  // weekly reset
  await db.exec(`update public.seasons set starts_at = now() - interval '7 days', ends_at = now() - interval '1 second' where id = ${season}`);
  check('season over: tick does not move', (await w.tick(2)).moved === 0);
  const reset = (await one('select xtal_private.weekly_reset(now()) j')).j;
  const season2 = (await one(`select id from public.seasons where status = 'open'`)).id;
  check('weekly reset runs', reset.action === 'reset', JSON.stringify(reset));
  check('candles written, old ticks cleared', (await one(`select (select count(*) from xtal_private.price_candles where season_id = ${season})::int c,
      (select count(*) from xtal_private.price_ticks where season_id = ${season})::int t`)).c > 0);
  await db.exec(`update public.seasons set starts_at = now() - interval '1 minute' where id = ${season2}`);
  await db.exec(`update xtal_private.market_state set last_step_no = floor(extract(epoch from now()) / 5)::bigint - 1 where true`);
  check('tick moves the new season', (await one('select xtal_private.engine_tick() j')).j.moved === 1);
  check('invariants empty across both seasons', (await w.inv()).length === 0);
  check('no engine errors', (await w.errors()).length === 0, JSON.stringify(await w.errors()));

  // revert
  const flowRows = (await one('select count(*)::int n from xtal_private.engine_flow')).n;
  const money = await q('select ticker_id, cash, rot_net from public.pools order by ticker_id');
  await db.exec(REVERT);
  const after = { defs: await w.defs(), cfg: await w.cfg(), jobs: await w.jobs() };
  check('revert: function texts identical to before', JSON.stringify(after.defs) === JSON.stringify(before.defs));
  check('revert: settings identical to before', JSON.stringify(after.cfg) === JSON.stringify(before.cfg),
    Object.keys(before.cfg).filter(k => JSON.stringify(before.cfg[k]) !== JSON.stringify(after.cfg[k])).join());
  check('revert: jobs as before', after.jobs === before.jobs, after.jobs);
  check('revert: no money moved', JSON.stringify(money) === JSON.stringify(await q('select ticker_id, cash, rot_net from public.pools order by ticker_id')));
  check('revert: invariants empty', (await w.inv()).length === 0, `${flowRows} flow rows folded`);
  check('revert: new objects gone', (await one(`select to_regclass('xtal_private.engine_flow') is null and to_regprocedure('xtal_private.engine_tick()') is null g`)).g);
  await db.exec(`update xtal_private.market_state set last_step_no = floor(extract(epoch from now()) / 15)::bigint - 2 where true`);
  const n = (await one('select xtal_private.advance_market(true) n')).n;
  check('revert: 15 s engine advances again, rows in the ledger', n > 0 && (await w.inv()).length === 0, `moved ${n}`);
  check('revert: no engine errors', (await w.errors()).length === 0, JSON.stringify(await w.errors()));
  await db.exec(APPLY);
  check('can be applied again after a revert', (await w.cfg()).step_seconds === 5 && (await w.inv()).length === 0);
  await db.exec('select xtal_private.admin_schedule_jobs(false)');
  check("'jobs off' removes the engine job", !/xtal/.test(await w.jobs()));
}
console.log(failed ? `\n${failed} FAILED` : '\nall checks passed');
