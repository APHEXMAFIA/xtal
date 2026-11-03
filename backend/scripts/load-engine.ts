// LOCAL ONLY load test for the market engine (ENGINE_SPEC section 12, tests 19-20).
//   npx tsx scripts/load-engine.ts CLIENTS MINUTES
// Simulates CLIENTS players on the polling schedule (5 s focused / 10 s unfocused, 0-1 s jitter), each
// trading about once every 2 minutes, through a 15-connection pool (like the Data API's pool). Reports
// calls per second, p50/p95 latency of get_market and trades, engine transactions and rows written.
// Then measures one catch-up after a 3-day gap. Refuses any non-local database.
import pg from 'pg';
import { addPlayer, closeAll, connect, freshSeason, local, sessionOf } from '../tests/helpers.ts';

const CLIENTS = Number(process.argv[2] ?? 30);
const MINUTES = Number(process.argv[3] ?? 10);
local(); // throws unless the stack is on 127.0.0.1

const setup = await connect();
const { tickers } = await freshSeason(setup, 4);
await setup.query(`update public.config set value = case key when 'START_BALANCE' then 1000000
                                                          when 'TRADE_MIN_INTERVAL_MS' then 2000 else value end`);
const users: string[] = [];
for (let i = 0; i < CLIENTS; i++) users.push(await addPlayer(setup, `load_${i}`));
await setup.query(`update xtal_private.engine_config set engine_enabled = true`);
// Step length from the live config (15 s since engine v3; this script assumed 30 s before 3 Nov 2026).
const STEP_S = Number((await setup.query(`select step_seconds from xtal_private.engine_config`)).rows[0].step_seconds);
await setup.query(`update xtal_private.market_state set last_step_no = floor(extract(epoch from now()) / $1)::bigint`, [STEP_S]);

const pool = new pg.Pool({ connectionString: local().DB_URL, max: 15 });
async function asPlayer<T>(user: string, sql: string, params: unknown[]): Promise<T> {
  const k = await pool.connect();
  try {
    await k.query('begin');
    // The launch gate requires the JWT's session_id to be a live auth.sessions row, as for a real sign-in.
    await k.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: user, role: 'authenticated', session_id: sessionOf(user) })]);
    await k.query('set local role authenticated');
    const r = await k.query(sql, params);
    await k.query('commit');
    return r.rows[0] as T;
  } catch (e) {
    await k.query('rollback').catch(() => {});
    throw e;
  } finally {
    k.release();
  }
}

const before = (await setup.query(`select (select count(*) from public.ledger)::int ledger,
  (select count(*) from xtal_private.price_ticks)::int ticks,
  (select count(distinct step_no) from public.ledger where type = 'engine')::int steps,
  (select count(distinct step_no) from public.ledger where type = 'engine_catchup')::int catchups`)).rows[0];
const lat = { market: [] as number[], trade: [] as number[] };
let calls = 0, errors = 0, rejected = 0;
const end = Date.now() + MINUTES * 60_000;

await Promise.all(users.map(async (u, i) => {
  let since: string | null = null;
  const focused = i % 3 !== 0; // a third of the clients sit in an unfocused but visible tab
  await new Promise((r) => setTimeout(r, Math.random() * 5000));
  while (Date.now() < end) {
    const t0 = performance.now();
    try {
      const r: { m: any } = await asPlayer<{ m: any }>(u, 'select public.get_market($1) m', [since]);
      since = r.m.version;
      lat.market.push(performance.now() - t0);
    } catch { errors++; }
    calls++;
    if (Math.random() < (focused ? 5 : 10) / 120) { // about one trade per 2 minutes
      const t1 = performance.now();
      try {
        await asPlayer(u, 'select public.execute_trade($1, $2, $3)', [tickers[i % tickers.length], 'buy', 100 + Math.floor(Math.random() * 900)]);
        lat.trade.push(performance.now() - t1);
      } catch (e: any) { if (/^[A-Z_]+$/.test(e.message)) rejected++; else errors++; }
      calls++;
    }
    await new Promise((r) => setTimeout(r, (focused ? 5000 : 10000) + Math.random() * 1000));
  }
}));

const after = (await setup.query(`select (select count(*) from public.ledger)::int ledger,
  (select count(*) from xtal_private.price_ticks)::int ticks,
  (select count(distinct step_no) from public.ledger where type = 'engine')::int steps,
  (select count(distinct step_no) from public.ledger where type = 'engine_catchup')::int catchups,
  xtal_private.check_invariants() inv, (select count(*) from xtal_private.engine_errors)::int engine_errors`)).rows[0];
const pct = (a: number[], q: number) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(q * (s.length - 1))].toFixed(1) : '-'; };
const secs = MINUTES * 60;
console.log(JSON.stringify({
  label: `local, ${CLIENTS} clients, ${MINUTES} min, pool of 15 connections`,
  calls_per_second: +(calls / secs).toFixed(2),
  get_market: { n: lat.market.length, p50_ms: pct(lat.market, 0.5), p95_ms: pct(lat.market, 0.95) },
  trade: { n: lat.trade.length, p50_ms: pct(lat.trade, 0.5), p95_ms: pct(lat.trade, 0.95), business_rejections: rejected },
  errors,
  engine_steps_that_moved: after.steps - before.steps,
  steps_possible: Math.floor(secs / STEP_S),
  catchups: after.catchups - before.catchups,
  rows_written: { ledger: after.ledger - before.ledger, price_ticks: after.ticks - before.ticks },
  engine_errors: after.engine_errors,
  invariants: after.inv,
}, null, 2));

// Test 20: one catch-up after a 3-day gap.
// A 3-day gap in steps of the configured length.
await setup.query(`update xtal_private.market_state set last_step_no = floor(extract(epoch from now()) / $1)::bigint - $2`, [STEP_S, Math.round(3 * 86400 / STEP_S)]);
const t0 = performance.now();
const r = await asPlayer<{ m: any }>(users[0], 'select public.get_market($1) m', ['0']);
console.log(JSON.stringify({ label: 'local, catch-up after a 3-day gap', get_market_ms: +(performance.now() - t0).toFixed(1),
  catchup_moves: r.m.catchup?.moves }, null, 2));

await pool.end();
await closeAll();
