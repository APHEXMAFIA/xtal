// Swing simulation, DISPOSABLE stack only (same guard as the tests): runs the real engine_step for N simulated
// days with no trades and prints what the market would do. Wipes the disposable database.
//   cd backend && XTAL_DISPOSABLE_DB=<id> XTAL_SUPABASE_WORKDIR=<dir> npx tsx scripts/sim-swings.ts [days=30] [tickers=4] [csv]
import { writeFileSync } from 'node:fs';
import { closeAll, connect, freshSeason } from '../tests/helpers.ts';

const days = Number(process.argv[2] ?? 30);
const nTickers = Number(process.argv[3] ?? 4);
const csv = process.argv[4] && process.argv[4] !== '-' ? process.argv[4] : undefined;
const override = process.argv[5];
const sample = Number(process.env.SIM_SAMPLE ?? 240);   // record prices every N steps (1 = every step)   // e.g. "swing_sigma = 0.9, swing_gain_down = 2.5"

async function main() {
  const c = await connect();
  const { seasonId, tickers } = await freshSeason(c, nTickers);
  if (override) {
    // "key = value, key = value" over engine_config columns only; values are bound, never pasted into SQL.
    const cols = new Set((await c.query(`select column_name from information_schema.columns
                                          where table_schema = 'xtal_private' and table_name = 'engine_config'`)).rows.map((r) => r.column_name));
    const pairs = override.split(/,(?![^\[]*\])/).map((kv) => kv.split('=').map((x) => x.trim())).filter((kv) => kv[0]);
    for (const [k, v] of pairs) {
      if (!cols.has(k) || v === undefined) throw new Error(`override: unknown engine_config column or missing value: ${k}`);
      const cast = (v.startsWith('[') || v.startsWith("'[")) ? '::jsonb' : /^(true|false)$/.test(v) ? '::boolean' : '::numeric';
      await c.query(`update xtal_private.engine_config set ${k} = $1${cast}`, [v.replace(/^'|'$/g, '')]);
    }
  }
  const cfg = (await c.query(`select step_seconds, ah_every_steps, ah_start_hour, ah_end_hour from xtal_private.engine_config`)).rows[0];
  const ss = cfg.step_seconds as number;
  const start = Number((await c.query(`select floor(extract(epoch from timestamptz '2026-11-02 08:00 America/Los_Angeles') / $1)::bigint s`, [ss])).rows[0].s);
  const steps = (days * 86400) / ss;
  await c.query(`drop schema if exists engine_sim cascade; create schema engine_sim;
    create table engine_sim.sim (step bigint, ticker_id bigint, cash bigint, coins bigint, seed bigint);
    create table engine_sim.sim_ev as select * from xtal_private.engine_day_events('\\x00'::bytea, 0, 0, '{}') limit 0;`);
  const t0 = Date.now();
  // events depend only on the secret and the day, so they are listed up front
  await c.query(`insert into engine_sim.sim_ev select e.* from generate_series(xtal_private.engine_la_day(${start}, ${ss}), xtal_private.engine_la_day(${start + steps}, ${ss})) d,
      lateral xtal_private.engine_day_events((select secret from xtal_private.engine_secret where season_id = ${seasonId}), ${seasonId}, d,
        array[${tickers.join(',')}]::bigint[]) e`);
  // chunks of 240 steps (one hour), each its own statement: one huge transaction piles up row versions and crawls
  const chunk = 240;
  for (let from = start; from < start + steps; from += chunk) {
    const to = Math.min(from + chunk, start + steps) - 1;
    await c.query(`do $$
      declare s bigint; secret bytea := (select secret from xtal_private.engine_secret where season_id = ${seasonId});
              live bigint[] := array[${tickers.join(',')}]::bigint[]; ah boolean;
      begin
        for s in ${from} .. ${to} loop
          ah := xtal_private.engine_after_hours(s, ${ss}, ${cfg.ah_start_hour}, ${cfg.ah_end_hour});
          if not (ah and s % ${cfg.ah_every_steps} <> 0) then
            perform xtal_private.engine_step(${seasonId}, s, ah, secret, live);
          end if;
          if ${sample} <> 240 and s % ${sample} = 0 then
            insert into engine_sim.sim select s, ticker_id, cash, coins, seed_cash from public.pools where ticker_id = any (live);
          end if;
        end loop;
        insert into engine_sim.sim select ${to}, ticker_id, cash, coins, seed_cash from public.pools where ticker_id = any (live) and ${sample} = 240;
      end $$`);
    if (((from - start) / chunk) % 24 === 23) process.stderr.write(`day ${Math.round((from - start + chunk) / 5760)}/${days}\n`);
  }
  const secs = ((Date.now() - t0) / 1000).toFixed(0);

  const inv = (await c.query(`select xtal_private.check_invariants() v`)).rows[0].v;
  const moves = (await c.query(`select count(*)::int n from public.ledger where season_id = $1 and type = 'engine' and pool_cash_delta <> 0`, [seasonId])).rows[0].n;
  console.log(`${days} days, ${nTickers} coins, ${secs}s, ${moves} engine ledger rows, invariants ${JSON.stringify(inv)}`);

  // price multiple of start (price = cash / coins; start price = seed / coins at start, coins constant without trades)
  const per = (await c.query(`
    with p as (select step, ticker_id, cash::float8 / seed as m from engine_sim.sim)
    select ticker_id, round(min(m)::numeric, 2) lo, round(max(m)::numeric, 2) hi,
           round((100.0 * count(*) filter (where m >= 1.5) / count(*))::numeric, 1) pct_ge_1_5,
           round((100.0 * count(*) filter (where m >= 1.15) / count(*))::numeric, 1) pct_up,
           round((100.0 * count(*) filter (where m <= 0.87) / count(*))::numeric, 1) pct_down,
           round((100.0 * count(*) filter (where m <= 0.6) / count(*))::numeric, 1) pct_le_0_6,
           round(avg(m)::numeric, 2) mean_mult
      from p group by 1 order by 1`)).rows;
  console.table(per);
  const rising = (await c.query(`
    with p as (select step, ticker_id, cash::float8 / seed as m from engine_sim.sim),
         w as (select a.ticker_id, a.m / b.m - 1 r from p a join p b on b.ticker_id = a.ticker_id and b.step = a.step - ${6 * 3600 / ss})
    select ticker_id, round(100.0 * count(*) filter (where r > 0.02) / count(*), 1) pct_rising_6h,
           round(100.0 * count(*) filter (where r < -0.02) / count(*), 1) pct_falling_6h from w group by 1 order by 1`)).rows;
  console.log('share of 6-hour windows rising (> +2%) / falling (< -2%):'); console.table(rising);
  if (sample === 1) {
    // the player price-band rule: a trade pauses the coin 3 min when its price is 25%+ away from 5 min (20 steps) earlier
    const band = (await c.query(`
      with p as (select step, ticker_id, cash::float8 / seed as m from engine_sim.sim),
           w as (select a.step, a.ticker_id, abs(a.m / b.m - 1) ch from p a join p b on b.ticker_id = a.ticker_id and b.step = a.step - 20),
           f as (select step, ticker_id, ch >= 0.25 hot, ch >= 0.25 and not coalesce(lag(ch >= 0.25) over (partition by ticker_id order by step), false) starts from w)
      select count(*) steps, count(*) filter (where hot) hot_steps, count(*) filter (where starts) episodes,
             round(100.0 * count(*) filter (where hot) / count(*), 2) pct_time_hot,
             round(count(*) filter (where starts)::numeric / (${days} * ${nTickers}), 2) episodes_per_coin_day from f`)).rows[0];
    console.log('price-band exposure (|5-min change| >= 25%):', JSON.stringify(band));
  }
  const pairs = (await c.query(`
    with p as (select step, count(*) filter (where cash::float8 / seed >= 1.8) hi from engine_sim.sim group by 1)
    select round(100.0 * count(*) filter (where hi >= 2) / count(*), 2) pct_two_coins_ge_1_8 from p`)).rows[0];
  console.log('two coins at >=1.8x at once:', pairs.pct_two_coins_ge_1_8, '% of hours');
  // hourly swings
  const day = (await c.query(`
    with p as (select step, ticker_id, cash::float8 / seed as m, xtal_private.engine_la_day(step, ${ss}) d from engine_sim.sim)
    select round(avg(rng)::numeric, 2) avg_daily_range, round(max(rng)::numeric, 2) max_daily_range
      from (select ticker_id, d, max(m) / min(m) rng from p group by 1, 2) x`)).rows[0];
  console.log('daily high/low ratio: avg', day.avg_daily_range, 'max', day.max_daily_range);
  const legs = (await c.query(`
    with b as (select generate_series(0, ${Math.floor(days * 24 * 60 / 240)}) i),
         r as (select distinct xtal_private.engine_swing_round((select secret from xtal_private.engine_secret where season_id = ${seasonId}), ${seasonId},
                 (${start} + i * 240 * 60 / ${ss})::bigint) rd from b)
    select count(*) rounds, round(avg(case when t.mult > 1 then 1 else 0 end)::numeric, 3) share_targets_up,
           round(avg(t.mult)::numeric, 2) mean_target, round(min(t.mult)::numeric, 2) min_target, round(max(t.mult)::numeric, 2) max_target
      from r cross join lateral xtal_private.engine_swing_targets(
             (select secret from xtal_private.engine_secret where season_id = ${seasonId}), ${seasonId}, r.rd, array[${tickers.join(',')}]::bigint[]) t`)).rows[0];
  console.log('rounds:', legs.rounds, 'share of targets above 1x:', legs.share_targets_up, 'mean/min/max target:', legs.mean_target, legs.min_target, legs.max_target);
  const ev = (await c.query(`
    select kind, up, count(*)::int n, round(avg(total_bps)::numeric / 100, 1) avg_pct from engine_sim.sim_ev group by 1, 2 order by 1, 2`)).rows;
  console.log('events over', days, 'days (kind index, up):'); console.table(ev);
  if (csv) {
    const rows = (await c.query(`select step, ticker_id, round((cash::float8 / seed)::numeric, 4) m from engine_sim.sim order by step, ticker_id`)).rows;
    writeFileSync(csv, 'step,ticker_id,multiple\n' + rows.map((r) => `${r.step},${r.ticker_id},${r.m}`).join('\n'), { mode: 0o600 });
    console.log('wrote', csv);
  }
  await c.query('drop schema if exists engine_sim cascade');
  await closeAll();
}
main().catch((e) => { console.error(e); process.exit(1); });
