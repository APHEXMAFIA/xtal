// Engine simulation, LOCAL stack only: runs the real engine_step for a simulated week (no trades) and prints
// what players would see. Wipes the local database.
//   cd backend && npx tsx scripts/engine-sim.ts [days=7] [tickers=8] [seed-label]
import { closeAll, connect, freshSeason } from '../tests/helpers.ts';

const days = Number(process.argv[2] ?? 7);
const nTickers = Number(process.argv[3] ?? 8);

async function main() {
  const c = await connect();
  const { seasonId, tickers } = await freshSeason(c, nTickers);
  // In a tight loop no wall-clock time passes, so the 2 h / 6 h trend averages never move and the chop-day trend
  // follower would lean one way forever. Neutralise it for the simulation (live, real time makes it symmetric).
  await c.query(`update xtal_private.engine_config set engine_enabled = true, p_bias_bps = 5000`);
  const cfg = (await c.query(`select step_seconds, ah_every_steps, ah_start_hour, ah_end_hour from xtal_private.engine_config`)).rows[0];
  const ss = cfg.step_seconds as number;
  // Monday 2026-11-02 00:00 Los Angeles
  const start = Number((await c.query(`select floor(extract(epoch from timestamptz '2026-11-02 00:00 America/Los_Angeles') / $1)::bigint s`, [ss])).rows[0].s);
  const steps = (days * 86400) / ss;
  // plain tables in a scratch schema (dropped at the start of the next run), so a failed report can be re-run
  await c.query(`drop schema if exists engine_sim cascade; create schema engine_sim;
    create table engine_sim.sim (step bigint, ticker_id bigint, cash bigint, coins bigint);
    create table engine_sim.sim_ev as select * from xtal_private.engine_day_events('\\x00'::bytea, 0, 0, '{}') limit 0;
    set search_path = engine_sim, public;`);
  const t0 = Date.now();
  await c.query(`do $$
    declare s bigint; secret bytea := (select secret from xtal_private.engine_secret where season_id = ${seasonId});
            live bigint[] := array[${tickers.join(',')}]::bigint[]; ah boolean; d integer; last_day integer := -1;
    begin
      for s in ${start} .. ${start + steps - 1} loop
        d := xtal_private.engine_la_day(s, ${ss});
        if d <> last_day then
          insert into sim_ev select * from xtal_private.engine_day_events(secret, ${seasonId}, d, live);
          last_day := d;
        end if;
        ah := xtal_private.engine_after_hours(s, ${ss}, ${cfg.ah_start_hour}, ${cfg.ah_end_hour});
        if not (ah and s % ${cfg.ah_every_steps} <> 0) then
          perform xtal_private.engine_step(${seasonId}, s, ah, secret, live);
        end if;
        if s % 4 = 0 then insert into sim select s, ticker_id, cash, coins from public.pools where ticker_id = any (live); end if;
      end loop;
    end $$`);
  const secs = ((Date.now() - t0) / 1000).toFixed(0);

  const inv = (await c.query(`select xtal_private.check_invariants() v`)).rows[0].v;
  const moves = (await c.query(`select count(*)::int n from public.ledger where season_id = $1 and type = 'engine' and pool_cash_delta <> 0`, [seasonId])).rows[0].n;
  // price per minute sample (every 4 steps = 1 min); stats per coin per day
  const daily = (await c.query(`
    with p as (select step, ticker_id, cash::float8 / coins as px,
                      xtal_private.engine_la_day(step, ${ss}) d from sim),
         h as (select a.ticker_id, a.d, a.px / b.px - 1 r
                 from p a join p b on b.ticker_id = a.ticker_id and b.step = a.step - ${3600 / ss})
    select d, round((avg(open_close) * 100)::numeric, 1) avg_day_change, round((max(abs(open_close)) * 100)::numeric, 1) max_day_change,
           round((max(hi / lo - 1) * 100)::numeric, 1) max_day_range,
           (select round((max(r) * 100)::numeric, 1) from h where h.d = x.d) max_1h_rise,
           (select round((min(r) * 100)::numeric, 1) from h where h.d = x.d) max_1h_drop,
           (select count(distinct ticker_id) from h where h.d = x.d and abs(r) >= 0.15) coins_15pct_hour
      from (select ticker_id, d, max(px) hi, min(px) lo,
                   (array_agg(px order by step desc))[1] / (array_agg(px order by step))[1] - 1 open_close
              from p group by ticker_id, d) x
     group by d order by d`)).rows;
  const ev = (await c.query(`select xtal_private.engine_la_day(start_step, ${ss}) d, count(*)::int n,
      string_agg(case when up then '+' else '-' end || round(total_bps / 100.0) || '% ' || ((end_step - start_step) * ${ss} / 60) || 'm', ', ') list
      from sim_ev group by 1 order by 1`)).rows;
  const realized = (await c.query(`
      select e.ticker_id, e.up, e.total_bps, round(((b.cash::float8 / a.cash - 1) * 10000)::numeric) realized
        from sim_ev e
        join lateral (select cash from sim where ticker_id = e.ticker_id and step <= e.start_step order by step desc limit 1) a on true
        join lateral (select cash from sim where ticker_id = e.ticker_id and step <= e.end_step order by step desc limit 1) b on true`)).rows;
  const band = (await c.query(`select ticker_id, round(case when rot_net >= 0 then rot_net * 100.0 / nullif(rot_up_limit, 0) else rot_net * 100.0 / nullif(rot_limit, 0) end) pct_of_band, round(((cash::float8 / seed_cash - 1) * 100)::numeric) pct_from_seed from public.pools where season_id = $1 order by ticker_id`, [seasonId])).rows;

  console.log(`simulated ${days} days, ${nTickers} coins, ${steps} steps in ${secs}s; engine moves: ${moves} (${(moves / days / nTickers).toFixed(0)} per coin per day); invariants: ${JSON.stringify(inv)}`);
  console.log('\nper LA day (% change of coin prices):');
  console.table(daily);
  console.log('events per day:');
  console.table(ev);
  const hit = realized.filter((r) => (r.up ? r.realized > 0 : r.realized < 0)).length;
  const ratio = realized.map((r) => Math.abs(Number(r.realized)) / r.total_bps).sort((a, b) => a - b);
  console.log(`events: ${realized.length}; moved the planned way: ${hit}; realized/planned size: median ${ratio[Math.floor(ratio.length / 2)]?.toFixed(2)}, min ${ratio[0]?.toFixed(2)}, max ${ratio.at(-1)?.toFixed(2)}`);
  console.log('\nend of week, engine drift as % of band and price vs seed:');
  console.table(band);
  await closeAll();
}
main().catch(async (e) => { console.error(e); await closeAll(); process.exit(1); });
