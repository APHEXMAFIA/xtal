// Profiler (docs/PERF.md): replays every player read the site makes (app/api/xtal/*), as real signed-in players with live
// sessions, on the LOCAL perf dataset (perf-seed.mts). For each function: client-side wall time per call (mean, p50,
// p95, max) and, from pg_stat_statements with track = all (local only), the inner statements that cost the most.
// get_market calls are split by whether that call ran an engine step. Trades run and are rolled back.
// Usage (from backend/): PERF_DB=<clone of perf_base> npx tsx scripts/perf-profile.ts <label> [calls per function]
// Note: track = all inflates nested-call-heavy functions; confirm any inner-statement finding with a warm loop.
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import pg from 'pg';
import { local } from '../tests/helpers.ts';

const label = process.argv[2] ?? 'run';
const N = Number(process.argv[3] ?? 150);
const OUT = process.env.PERF_OUT ?? '.';

const db = process.env.PERF_DB ?? 'postgres';
const url = local().DB_URL.replace(/\/postgres$/, `/${db}`);
const c = new pg.Client({ connectionString: url });
const su = new pg.Client({ connectionString: url.replace(/\/\/postgres:/, '//supabase_admin:') });
await c.connect(); await su.connect();
await su.query(`alter system set pg_stat_statements.track = 'all'`);
await su.query(`select pg_reload_conf()`);
await new Promise((r) => setTimeout(r, 500));

// Production's steady state: the engine baseline is current (no catch-up on the first call).
await c.query(`update xtal_private.market_state set last_step_no = floor(extract(epoch from now()) / 15)::bigint, last_step_at = now()`);
const players = (await c.query(`select s.user_id::text u, s.id::text sid from auth.sessions s join public.profiles p using (user_id)
                                 where p.suspended_at is null order by s.user_id`)).rows as { u: string; sid: string }[];
const season = (await c.query(`select id::text id from public.seasons where status = 'open'`)).rows[0].id as string;
const tickers = (await c.query(`select ticker_id::text t from public.pools where season_id = $1 order by 1`, [season])).rows.map((r: any) => r.t as string);
const pick = <T,>(a: T[]) => a[Math.floor(Math.random() * a.length)];
const version = async () => BigInt((await c.query(`select version from xtal_private.market_state`)).rows[0].version);
const lastStep = async () => BigInt((await c.query(`select last_step_no from xtal_private.market_state`)).rows[0].last_step_no);

async function call(p: { u: string; sid: string }, sql: string, args: unknown[], rollback = false) {
  await c.query('begin');
  await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: p.u, role: 'authenticated', session_id: p.sid })]);
  await c.query('set local role authenticated');
  const t = process.hrtime.bigint();
  let err: string | null = null;
  try { await c.query(sql, args); } catch (e: any) { err = e.message; }
  const ms = Number(process.hrtime.bigint() - t) / 1e6;
  await c.query(err || rollback ? 'rollback' : 'commit');
  return { ms, err };
}
const stats = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const at = (q: number) => s[Math.min(s.length - 1, Math.floor(q * s.length))];
  return { n: s.length, mean: +(s.reduce((a, b) => a + b, 0) / Math.max(1, s.length)).toFixed(3), p50: +at(0.5)?.toFixed(3), p95: +at(0.95)?.toFixed(3), max: +s[s.length - 1]?.toFixed(3) };
};
async function inner() {
  return (await su.query(`select calls, round(total_exec_time::numeric, 2)::float total_ms, round(mean_exec_time::numeric, 4)::float mean_ms, rows,
                                 shared_blks_hit blks, regexp_replace(left(query, 260), '\\s+', ' ', 'g') q
                            from pg_stat_statements
                           where dbid = (select oid from pg_database where datname = current_database())
                             and query !~* '^(begin|commit|rollback|set local|select set_config|select pg_stat_statements_reset)'
                           order by total_exec_time desc limit 14`)).rows;
}

type Case = { name: string; sql: string; args: () => Promise<unknown[]> | unknown[]; n?: number; rollback?: boolean; pre?: () => Promise<unknown> };
const cases: Case[] = [
  { name: 'get_market(since=current)', sql: 'select public.get_market($1)', args: async () => [String(await version())], n: N * 2 },
  { name: 'get_market(since=current-20)', sql: 'select public.get_market($1)', args: async () => [String((await version()) - 20n)] },
  { name: 'get_market(null)', sql: 'select public.get_market($1)', args: () => [null] },
  { name: 'get_market(one step due)', sql: 'select public.get_market($1)', args: async () => [String(await version())], n: 60,
    pre: () => c.query(`update xtal_private.market_state set last_step_no = floor(extract(epoch from now()) / 15)::bigint - 1`) },
  { name: 'get_chart(60)', sql: 'select public.get_chart($1, $2)', args: () => [pick(tickers), 60] },
  { name: 'get_chart(1440)', sql: 'select public.get_chart($1, $2)', args: () => [pick(tickers), 1440] },
  { name: 'get_chart(10080)', sql: 'select public.get_chart($1, $2)', args: () => [pick(tickers), 10080] },
  { name: 'get_ticks(after=current-500)', sql: 'select public.get_ticks($1, $2, 2000)', args: async () => [pick(tickers), String((await version()) - 500n)] },
  { name: 'get_snapshot()', sql: 'select public.get_snapshot()', args: () => [] },
  { name: 'get_leaderboard(null)', sql: 'select * from public.get_leaderboard($1)', args: () => [null] },
  { name: 'get_leaderboard(season,return)', sql: 'select * from public.get_leaderboard($1, $2)', args: () => [season, 'return'] },
  { name: 'get_leaderboard(season,trades)', sql: 'select * from public.get_leaderboard($1, $2)', args: () => [season, 'trades'] },
  { name: 'get_cash_leaderboard()', sql: 'select public.get_cash_leaderboard()', args: () => [] },
  { name: 'get_seasons()', sql: 'select * from public.get_seasons()', args: () => [] },
  { name: 'get_profile()', sql: 'select public.get_profile()', args: () => [] },
  { name: 'player_notices()', sql: 'select public.player_notices()', args: () => [] },
  { name: 'launch_queue_status()', sql: 'select public.launch_queue_status()', args: () => [] },
  { name: 'get_my_trades(season,50)', sql: 'select * from public.get_my_trades($1, 50)', args: () => [season] },
  { name: 'get_friends()', sql: 'select public.get_friends()', args: () => [] },
  { name: 'get_comeback()', sql: 'select public.get_comeback()', args: () => [] },
  { name: 'quote_trade(buy 10 XT)', sql: 'select public.quote_trade($1, $2, $3)', args: () => [pick(tickers), 'buy', '1000'] },
  { name: 'execute_trade_once(buy 1 XT)', sql: 'select public.execute_trade_once($1, $2, $3, $4, 0)', args: () => [randomUUID(), pick(tickers), 'buy', '100'],
    pre: () => c.query(`update xtal_private.market_state set last_step_no = floor(extract(epoch from now()) / 15)::bigint`) },
];

const report: any = { label, at: new Date().toISOString(), calls_per_case: N, results: [] as any[] };
for (const k of cases) {
  // warm-up (plan caches, buffers), not measured
  for (let i = 0; i < 5; i++) await call(pick(players), k.sql, await k.args(), k.rollback);
  await su.query('select pg_stat_statements_reset()');
  const all: number[] = [], stepped: number[] = [], quiet: number[] = [];
  const errs = new Map<string, number>();
  for (let i = 0; i < (k.n ?? N); i++) {
    if (k.pre) await k.pre();
    const before = k.name.startsWith('get_market') ? await lastStep() : 0n;
    const r = await call(pick(players), k.sql, await k.args(), k.rollback);
    if (r.err) { errs.set(r.err, (errs.get(r.err) ?? 0) + 1); continue; }
    all.push(r.ms);
    if (k.name.startsWith('get_market')) ((await lastStep()) !== before ? stepped : quiet).push(r.ms);
  }
  const res = { name: k.name, all: stats(all), ...(k.name.startsWith('get_market') ? { quiet: stats(quiet), stepped: stats(stepped) } : {}),
                errors: Object.fromEntries(errs), inner: await inner() };
  report.results.push(res);
  console.log(`${k.name.padEnd(42)} mean ${res.all.mean} ms  p95 ${res.all.p95}  max ${res.all.max}` +
              (res.quiet ? `  | quiet ${res.quiet.mean} (n ${res.quiet.n})  stepped ${res.stepped?.mean} (n ${res.stepped?.n})` : '') +
              (errs.size ? `  errors ${JSON.stringify(Object.fromEntries(errs))}` : ''));
}
await su.query(`alter system reset pg_stat_statements.track`);
await su.query(`select pg_reload_conf()`);
writeFileSync(`${OUT}/report-${label}.json`, JSON.stringify(report, null, 1));
await c.end(); await su.end();
