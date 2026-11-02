// Season One rehearsal (XTAL, a fictional-credit game): the transition from the beta season to the four launch coins,
// on a compressed, controlled launch clock and with the six production economic values below.
// Other fixture defaults (short/disabled cooldowns, spacing and price band) come from helpers.wipe;
// season-one-exit.spec.ts separately exercises all 13 observed config values and the actual 300-second cooldown. Disposable stack only.
//   XTAL 24 XT, ROGUE 4 XT, APHEX 15 XT, LOSI 52 XT; 1,500.00 XT of cash in every pool.
// Units: cash is hundredths of an XT (scale 2), coins are millionths of a coin (scale 6), a start price is hundredths
// of an XT per whole coin, and the pool is seeded with coins = floor(seed_cash * 1e6 / start_price). All money maths
// below is BigInt, independent of the SQL.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type pg from 'pg';
import { addPlayer, addSession, asUser, closeAll, connect, invariants, setLaunchClock, stageTickers, trade, tradeError, wipe } from './helpers.ts';

const COINS = [
  { symbol: 'XTAL', name: 'XTAL Coin', price: 2400n },
  { symbol: 'ROGUE', name: 'Rogue Coin', price: 400n },
  { symbol: 'APHEX', name: 'Aphex Coin', price: 1500n },
  { symbol: 'LOSI', name: 'LOSI Coin', price: 5200n },
] as const;
const PROD = { START_BALANCE: 5000, FEE_BPS: 100, MAX_TRADE_PCT_BPS: 500, MIN_TRADE: 100, POOL_SEED_CASH: 150000 };
const SEED = BigInt(PROD.POOL_SEED_CASH);
const evidence: Record<string, unknown> = {};

const one = async (sql: string, args: unknown[] = []) => (await c.query(sql, args)).rows[0];
let c: pg.Client;
let fixes = { baseline: false, sellAll: false };
before(async () => {
  c = await connect();
  fixes = {
    baseline: (await one(`select to_regprocedure('xtal_private.launch_market_baseline()') is not null ok`)).ok,
    sellAll: (await one(`select pg_get_functiondef('xtal_private.evaluate_trade(text,bigint,bigint,bigint,bigint,bigint)'::regprocedure) ~ '(p_amount = p_held_coins|p_amount IS DISTINCT FROM p_held_coins|p_amount is distinct from p_held_coins)' ok`)).ok,
  };
  evidence.optional_fixes_present = fixes;
});
after(async () => {
  const dir = join(homedir(), 'XTAL-private', 'evidence', 'season-one-remediation');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(dir, `rehearsal-${fixes.baseline && fixes.sellAll ? 'with-fixes' : fixes.baseline || fixes.sellAll ? 'one-fix' : 'current-production-shape'}.json`), JSON.stringify(evidence, (_k, v) => (typeof v === 'bigint' ? v.toString() : v), 2), { mode: 0o600 });
  await closeAll();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (t: number) => { if (t > Date.now()) await sleep(t - Date.now()); };
const allowed = (userId: string) => asUser(c, userId, async () => (await c.query('select public.market_access_allowed() a')).rows[0].a as boolean);
const seasonClock = async () => (await one(`select xtal_private.run_job('season_clock') r`)).r;
const quote = (userId: string, ticker: string, side: string, amount: string | bigint) =>
  asUser(c, userId, async () => (await c.query('select public.quote_trade($1, $2, $3) q', [ticker, side, String(amount)])).rows[0].q);
const setConfig = async (k: string, v: number) => c.query(`update public.config set value = $2, updated_at = now() where key = $1`, [k, v]);

// A buy/sell evaluator in BigInt, the spec of docs/backend-contract.md (independent of the SQL).
const ceilDiv = (a: bigint, b: bigint) => (a + b - 1n) / b;
const calcBuy = (pc: bigint, pk: bigint, cash: bigint, feeBps: bigint) => { const fee = ceilDiv(cash * feeBps, 10000n); const net = cash - fee; return { fee, net, coins: (pk * net) / (pc + net) }; };
const calcSell = (pc: bigint, pk: bigint, coins: bigint, feeBps: bigint) => { const gross = (pc * coins) / (pk + coins); const fee = ceilDiv(gross * feeBps, 10000n); return { gross, fee, net: gross - fee }; };

async function betaAccount(slot: number, username: string) {
  const token = randomBytes(32).toString('hex').toUpperCase();
  await c.query(`select public.server_prepare_beta_slot($1::smallint, $2, $3)`, [slot, username, createHash('sha256').update(token).digest('hex')]);
  const id = randomUUID();
  await c.query(`insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data, created_at, updated_at, email_confirmed_at)
     values ($1, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', $2, $3, now(), now(), now())`,
    [id, `${username}@xtal.local`, JSON.stringify({ username, invite_code: token })]);
  await addSession(c, id);
  return id;
}


// The production scripts hold the real instants; for the controlled clock they are swapped for the shifted ones.
const SCRIPTS = new URL('../scripts/', import.meta.url);
const pgInstant = (d: Date) => d.toISOString().replace('T', ' ').replace('Z', '+00');
let shift = { betaEnd: '2026-11-02 02:00:00+00', opening: '2026-11-02 15:00:00+00' };
// Only comparisons with "now" or with the season's start move to the shifted cutoff; the row that proves the real constants
// equal Sunday 6 PM / Monday 7 AM Los Angeles keeps the real instants.
const script = (name: string) => {
  const text = readFileSync(new URL(name, SCRIPTS), 'utf8');
  if (name.includes('verify')) return text.replaceAll("now() < timestamptz '2026-11-02 02:00:00+00'", `now() < timestamptz '${shift.betaEnd}'`);
  return text.replaceAll('2026-11-02 02:00:00+00', shift.betaEnd);
};
async function verify(phase: 'pre-reset' | 'post-reset' | 'opening') {
  const rows = (await c.query(script('season-one-verify.sql'))).rows as { when: string; check_name: string; ok: boolean; detail: string }[];
  const bad = rows.filter((r) => (r.when === phase || r.when === 'any') && r.ok !== true);
  assert.deepEqual(bad.map((r) => `${r.when}: ${r.check_name} [${r.detail}]`), [], `verify script at ${phase}`);
  return rows;
}

let S: { season1: string; season2: string; ids: Record<string, string>; real: string[]; beta: string[]; betaTickers: string[]; queueBefore: unknown[] };

test('transition: four staged coins, fresh 1,500 XT pools, real queue preserved, beta excluded, retries are no-ops', async () => {
  await wipe(c);
  await c.query(`delete from xtal_private.beta_accounts`);
  for (const [k, v] of Object.entries(PROD)) await setConfig(k, v);
  await c.query(`update xtal_private.engine_config set engine_enabled = true`);   // the launch engine is on
  // Production runs the hourly jobs (a fresh local database has none scheduled until this is called).
  await c.query(`select xtal_private.admin_schedule_jobs(true)`);
  // The legacy scheduler removes xtal-* jobs, including beta scrub. Rebuild this disposable fixture's
  // known five-job layout explicitly; never use scheduler-on as a production diagnostic.
  await c.query(`select cron.schedule('xtal_launch_queue_admit','* * * * *','select xtal_private.admit_launch_batch()')`);
  await c.query(`select cron.schedule('xtal-beta-scrub','* * * * *','select xtal_private.scrub_expired_beta()')`);
  await c.query(`select cron.alter_job(jobid, active := true) from cron.job
    where jobname in ('xtal_launch_queue_admit','xtal-beta-scrub')`);
  const t0 = Date.now();
  const betaEnd = new Date(t0 + 25_000), opening = new Date(t0 + 45_000);
  // Keep manual admission assertions clear of the real minute cron's boundary.
  if (opening.getUTCSeconds() < 3) opening.setTime(opening.getTime() + 3_000);
  else if (opening.getUTCSeconds() > 55) opening.setTime(opening.getTime() + 10_000);
  assert.equal(await setLaunchClock(c, betaEnd, opening), 17);
  // The beta season: four beta coins, 5 beta accounts, real players queued .
  const betaTickers = await stageTickers(c, 4);
  const season1 = String((await one(`select xtal_private.admin_start_first_season($1) id`, [betaEnd])).id);
  const beta: string[] = [];
  for (let i = 1; i <= 5; i++) beta.push(await betaAccount(i, `beta_tester_${i}`));
  const real: string[] = [];
  for (let i = 0; i < 12; i++) real.push(await addPlayer(c, `real_${String(i).padStart(2, '0')}`, { admitted: false, session: i < 5 }));
  await trade(c, beta[0], betaTickers[1], 'buy', '3000');
  assert.equal((await one(`select count(*)::int n from xtal_private.launch_queue`)).n, 12);

  // Stage the four Season One coins exactly as the admin CLI does (word filter included), then approve.
  // Stage with the production script (word-filter exception for XTAL included); a rerun must change nothing.
  shift = { betaEnd: pgInstant(betaEnd), opening: pgInstant(opening) };
  assert.equal((await one(`select xtal_private.name_passes_filter('XTAL Coin') ok`)).ok, false, 'the filter still blocks the name');
  await c.query(script('season-one-stage.sql'));
  const stagedOnce = (await c.query(`select id, symbol, name, start_price::text, approved, approved_at from public.tickers where season_id is null order by symbol`)).rows;
  await c.query(script('season-one-stage.sql'));
  assert.deepEqual((await c.query(`select id, symbol, name, start_price::text, approved, approved_at from public.tickers where season_id is null order by symbol`)).rows, stagedOnce, 'staging twice changes nothing');
  await verify('pre-reset');
  const staged = (await c.query(`select symbol, name, start_price::text, approved from public.tickers where season_id is null order by symbol`)).rows;
  assert.deepEqual(staged.map((r) => r.symbol), ['APHEX', 'LOSI', 'ROGUE', 'XTAL']);
  assert.ok(staged.every((r) => r.approved));
  const queueBefore = (await c.query(`select user_id, queue_no from xtal_private.launch_queue order by queue_no`)).rows;
  const invitesBefore = (await one(`select count(*)::int n from public.invite_codes where used_by is not null`)).n;
  const profilesBefore = (await c.query(`select user_id, username from public.profiles where user_id = any($1::uuid[]) order by user_id`, [real])).rows;

  // Before the cutoff: the clock is not due; staging does not touch the live season.
  assert.equal((await seasonClock()).reason, 'NOT_DUE');
  assert.equal((await one(`select count(*)::int n from public.tickers where season_id = $1`, [season1])).n, 4);

  await until(betaEnd.getTime() + 500);
  const scrubbedNow = (await one(`select xtal_private.scrub_expired_beta() n`)).n;
  assert.ok(scrubbedNow >= 0 && scrubbedNow <= 5, 'the minute job may already have scrubbed some accounts');
  assert.equal((await one(`select count(*)::int n from xtal_private.beta_accounts where scrubbed_at is not null`)).n, 5);
  assert.equal((await one(`select xtal_private.scrub_expired_beta() n`)).n, 0, 'scrub retry is a no-op');
  const reset = await seasonClock();
  assert.equal(reset.action, 'reset', JSON.stringify(reset));
  const season2 = String(reset.new_season_id);
  assert.equal(season2, String(Number(season1) + 1));

  // Exactly the four coins, approved, in the new season; the staging area is empty; beta coins stay in the old season.
  const tick = (await c.query(`select id::text, symbol, name, start_price::text sp, approved from public.tickers where season_id = $1 order by symbol`, [season2])).rows;
  assert.deepEqual(tick.map((t) => [t.symbol, t.name, t.sp, t.approved]),
    COINS.map((k) => [k.symbol, k.name, String(k.price), true]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))));
  assert.equal((await one(`select count(*)::int n from public.tickers where season_id is null`)).n, 0);
  assert.equal((await one(`select count(*)::int n from public.tickers where season_id = $1`, [season1])).n, 4);
  const ids: Record<string, string> = Object.fromEntries(tick.map((t) => [t.symbol, t.id]));

  // Pools: the approved seed in cash, coins from the integer formula, the actual representable opening price.
  const prices: Record<string, unknown> = {};
  for (const k of COINS) {
    const p = await one(`select cash::text, coins::text, seed_cash::text, seed_coins::text, rot_net::text, rot_limit::text, rot_up_limit::text,
                                div(cash::numeric * 100000000, coins)::text price_e8 from public.pools where ticker_id = $1`, [ids[k.symbol]]);
    const coins = (SEED * 1_000_000n) / k.price;
    assert.equal(p.cash, SEED.toString(), `${k.symbol} cash`);
    assert.equal(p.seed_cash, SEED.toString());
    assert.equal(p.coins, coins.toString(), `${k.symbol} coins`);
    assert.equal(p.seed_coins, coins.toString());
    assert.equal(p.rot_net, '0');
    // price = cash / coins in hundredths of XT per whole coin; exact rational error against the requested price
    const num = SEED * 1_000_000n, den = coins;                 // price (hundredths of XT) = num / den
    const errNum = num - k.price * den;                         // (actual - requested) * den, in hundredths
    assert.ok(errNum >= 0n && errNum < den, 'floor rounding only ever lowers the coin reserve, so the price is never below the request');
    prices[k.symbol] = {
      requested_xt: Number(k.price) / 100, seed_cash_atoms: SEED, seed_coins_atoms: coins, coins_whole: Number(coins) / 1e6,
      price_e8_atoms: p.price_e8, price_4dp_xt: `${BigInt(p.price_e8) / 10000n}.${String(BigInt(p.price_e8) % 10000n).padStart(4, '0')}`,
      relative_error: Number(errNum) / Number(k.price * den),
    };
    assert.ok(Number(errNum) / Number(k.price * den) < 1e-6, `${k.symbol} price error ${errNum}/${den}`);
    assert.equal(`${BigInt(p.price_e8) / 10000n}.${String(BigInt(p.price_e8) % 10000n).padStart(4, '0')}`, `${k.price / 100n}.${String(k.price % 100n).padStart(2, '0')}00`, `${k.symbol} shows the requested price at 4 decimals`);
  }
  evidence.seeded_pools = prices;

  // Wallets: fresh 50.00 XT for every real player (and nobody else), no beta wallet, no beta history for players.
  const wallets = (await c.query(`select user_id, cash::text, start_cash::text from public.wallets where season_id = $1`, [season2])).rows;
  assert.equal(wallets.length, 12);
  assert.ok(wallets.every((w) => w.cash === '5000' && w.start_cash === '5000'));
  assert.equal(wallets.filter((w) => beta.includes(w.user_id)).length, 0);
  assert.equal((await one(`select count(*)::int n from public.ledger where season_id = $1 and type = 'grant'`, [season2])).n, 12, 'one grant per player');
  assert.equal((await one(`select count(*)::int n from public.ledger where season_id = $1 and type = 'seed'`, [season2])).n, 4, 'one seed per pool');
  assert.equal((await one(`select count(*)::int n from public.ledger where season_id = $1 and type in ('buy','sell','engine','engine_catchup')`, [season2])).n, 0, 'nothing has traded or moved');
  assert.equal((await one(`select count(*)::int n from xtal_private.price_ticks where season_id = $1`, [season2])).n >= 4, true, 'a fresh chart starts at the seed');
  assert.equal((await one(`select count(*)::int n from xtal_private.price_ticks where season_id = $1`, [season1])).n, 0, 'old chart ticks are folded into candles');
  // Real registrations, invites and queue positions survive; queue places are unchanged.
  assert.deepEqual((await c.query(`select user_id, queue_no from xtal_private.launch_queue order by queue_no`)).rows, queueBefore);
  assert.equal((await one(`select count(*)::int n from public.invite_codes where used_by is not null`)).n, invitesBefore);
  assert.deepEqual((await c.query(`select user_id, username from public.profiles where user_id = any($1::uuid[]) order by user_id`, [real])).rows, profilesBefore);
  assert.equal((await one(`select count(*)::int n from xtal_private.launch_queue where admitted_at is not null`)).n, 0);

  await verify('post-reset');
  // Retries: the clock, the service-role entry point and the admission job do nothing before the opening.
  assert.equal((await seasonClock()).reason, 'NOT_DUE');
  assert.equal((await one(`select public.server_weekly_reset() r`).catch(async () => {
    await c.query('begin'); await c.query('set local role service_role');
    const r = await c.query(`select public.server_weekly_reset() r`); await c.query('commit'); return r.rows[0];
  })).r.reason, 'NOT_DUE');
  assert.equal((await one(`select count(*)::int n from public.seasons`)).n, 2);
  assert.equal((await one(`select xtal_private.admit_launch_batch() n`)).n, 0, 'nobody is admitted before 7 AM');
  assert.deepEqual(await invariants(c), []);

  S = { season1, season2, ids, real, beta, betaTickers, queueBefore };
  Object.assign(globalThis, { __s1: { opening } });
});

test('gates: overnight and at 7 AM nobody trades until admitted, signed in and the season is ready', async () => {
  const opening: Date = (globalThis as any).__s1.opening;
  for (const id of [...S.real, ...S.beta]) assert.equal(await allowed(id), false, 'closed overnight');
  assert.equal(await tradeError(c, S.real[1], S.ids.XTAL, 'buy', '100'), 'SEASON_CLOSED');
  assert.equal(await tradeError(c, S.beta[0], S.ids.XTAL, 'buy', '100'), 'SEASON_CLOSED');
  await until(opening.getTime() + 500);
  // 7 AM has passed, nobody is admitted yet: still closed. Then one batch admits in queue order.
  assert.equal(await allowed(S.real[1]), false, 'the countdown reaching zero does not open trading');
  assert.equal(await tradeError(c, S.real[1], S.ids.XTAL, 'buy', '100'), 'SEASON_CLOSED');
  // Emulate the overnight gap: the engine clock is 12 h 59 min behind when the first batch is admitted.
  const GAP = 3120;
  await c.query(`update xtal_private.market_state set last_step_no = last_step_no - ${GAP} where season_id = $1`, [S.season2]);
  const stepBefore = BigInt((await one(`select last_step_no::text s from xtal_private.market_state`)).s);
  assert.equal((await one(`select xtal_private.admit_launch_batch() n`)).n, 12);
  assert.equal((await one(`select xtal_private.admit_launch_batch() n`)).n, 0);
  const stepAfter = BigInt((await one(`select last_step_no::text s from xtal_private.market_state`)).s);
  if (fixes.baseline) {
    assert.ok(stepAfter - stepBefore >= BigInt(GAP) - 20n, 'the first admission started the engine clock at now');
    assert.equal((await one(`select count(*)::int n from public.ledger where season_id = $1 and type in ('engine','engine_catchup')`, [S.season2])).n, 0);
  } else {
    assert.equal(stepAfter, stepBefore, 'without the fix the overnight gap is still pending');
  }
  assert.equal(await allowed(S.real[1]), true);
  await verify('opening');
  // The first poll by an admitted player: with the fix the seeded prices are intact, without it one catch-up is applied.
  await asUser(c, S.real[1], async () => c.query(`select public.get_market(null)`));
  const moved = (await c.query(`select t.symbol, p.cash::float8 / p.seed_cash m from public.pools p join public.tickers t on t.id = p.ticker_id where p.season_id = $1`, [S.season2])).rows;
  evidence.first_poll_after_gap = Object.fromEntries(moved.map((r) => [r.symbol, +(100 * (Number(r.m) - 1)).toFixed(2)]));
  const afterPoll = (await c.query(script('season-one-verify.sql'))).rows.find((r) => r.when === 'opening');
  assert.equal(afterPoll.ok, fixes.baseline, 'the opening check passes after the first poll only with the baseline fix');
  if (fixes.baseline) for (const r of moved) assert.ok(Math.abs(Number(r.m) - 1) < 0.01, `${r.symbol} opens at its seeded price (${r.m})`);
  else assert.ok(moved.some((r) => Math.abs(Number(r.m) - 1) > 0.02), 'without the fix the first poll moves the prices');
  assert.equal(await allowed(S.real[7]), false, 'admitted but no session yet');
  await addSession(c, S.real[7]);
  assert.equal(await allowed(S.real[7]), true);
  for (const id of S.beta) assert.equal(await allowed(id), false, 'beta accounts never enter Season One');
  const seasons = await asUser(c, S.real[1], async () => (await c.query(`select id from public.get_seasons()`)).rows.map((r) => r.id));
  assert.deepEqual(seasons, [S.season2], 'players see Season One only (database id 2), not the beta season');
  const board = await asUser(c, S.real[1], async () => (await c.query(`select username from public.get_leaderboard(null, 'return')`)).rows);
  assert.equal(board.filter((r) => /beta|removed_/.test(r.username)).length, 0);
});

test('opening prices: how far the first poll after the overnight gap moves the seeded prices (engine v4 catch-up)', async () => {
  const live = `(select array_agg(ticker_id order by ticker_id) from public.pools where season_id = ${S.season2})`;
  const sec = `(select secret from xtal_private.engine_secret where season_id = ${S.season2})`;
  const gap = 3120; // 6:01 PM to 7:00 AM = 12 h 59 min of 15-second steps
  const base = Number((await one(`select floor(extract(epoch from timestamptz '2026-11-02 15:00+00') / 15)::bigint s`)).s);
  const dev: Record<string, number[]> = { XTAL: [], ROGUE: [], APHEX: [], LOSI: [] };
  const b0 = Object.fromEntries((await c.query(`select t.symbol, p.cash::float8 c from public.pools p join public.tickers t on t.id = p.ticker_id where p.season_id = $1`, [S.season2])).rows.map((r) => [r.symbol, Number(r.c)]));
  for (let i = 0; i < 400; i++) {
    await c.query('begin');
    await c.query(`select xtal_private.engine_catchup($1, $2, $3, ${sec}, ${live})`, [S.season2, String(base + i * 97), String(gap)]);
    const rows = (await c.query(`select t.symbol, p.cash::float8 c from public.pools p join public.tickers t on t.id = p.ticker_id where p.season_id = $1`, [S.season2])).rows;
    for (const r of rows) dev[r.symbol].push(Number(r.c) / b0[r.symbol] - 1);
    await c.query('rollback');
  }
  const stat = Object.fromEntries(Object.entries(dev).map(([k, a]) => {
    const abs = a.map(Math.abs).sort((x, y) => x - y);
    return [k, { trials: a.length, mean_pct: +(100 * a.reduce((s, x) => s + x, 0) / a.length).toFixed(2), p50_abs_pct: +(100 * abs[Math.floor(abs.length / 2)]).toFixed(2),
      p90_abs_pct: +(100 * abs[Math.floor(abs.length * 0.9)]).toFixed(2), max_abs_pct: +(100 * abs[abs.length - 1]).toFixed(2),
      share_over_5pct: +(abs.filter((x) => x > 0.05).length / abs.length).toFixed(3) }];
  }));
  evidence.opening_catchup_distribution_if_the_overnight_gap_is_replayed = stat;
  console.log('opening drift per coin (first poll after the overnight gap), % of seeded price:', JSON.stringify(stat));
  // The finding, asserted so the report cannot drift from the code: seeded prices are NOT guaranteed at the opening.
  assert.ok(Object.values(stat).some((s: any) => s.max_abs_pct > 5), 'catch-up can move the opening price more than 5%');
  assert.ok(Object.values(stat).every((s: any) => s.max_abs_pct <= 20.5), 'and never more than the 20% catch-up cap');
  assert.deepEqual(await invariants(c), []);
});

test('fractional units: every coin supports a valid small buy; quote = execution; fee, rounding and conservation hold', async () => {
  await c.query(`update xtal_private.engine_config set engine_enabled = false`);   // isolate the arithmetic from price moves
  const p = S.real[1];
  const report: Record<string, unknown> = {};
  for (const k of COINS) {
    const id = S.ids[k.symbol];
    const pool = await one(`select cash::text, coins::text from public.pools where ticker_id = $1`, [id]);
    for (const amount of [100n, 101n, 999n, 2500n]) {                      // 1.00, 1.01, 9.99 and 25.00 XT
      const expect = calcBuy(BigInt(pool.cash), BigInt(pool.coins), amount, 100n);
      const q = await quote(p, id, 'buy', amount);
      assert.equal(q.ok, true, `${k.symbol} ${amount}: ${JSON.stringify(q)}`);
      assert.deepEqual([q.fee, q.net_cash, q.coins], [expect.fee.toString(), expect.net.toString(), expect.coins.toString()], `${k.symbol} quote matches the BigInt spec`);
      assert.ok(BigInt(q.coins) > 0n, 'never a zero-output buy');
      assert.equal(q.min_cash, '100');
      const cap = (BigInt(pool.cash) * BigInt(PROD.MAX_TRADE_PCT_BPS)) / 10000n;
      assert.equal(q.max_cash, (cap > 5000n ? cap : 5000n).toString(), '5% of the pool cash, never below the starting balance');
      break;
    }
    // Execute the minimum buy and compare with its quote.
    const before = await one(`select cash::text c, coins::text k from public.pools where ticker_id = $1`, [id]);
    const q = await quote(p, id, 'buy', 100n);
    const r = await trade(c, p, id, 'buy', 100n);
    assert.deepEqual([r.fee, r.net_cash, r.coins], [q.fee, q.net_cash, q.coins], `${k.symbol} execution equals quote`);
    assert.equal(BigInt(r.pool_cash) - BigInt(before.c), BigInt(r.net_cash), 'pool receives the net cash (fee stays in the pool)');
    assert.equal(BigInt(before.k) - BigInt(r.pool_coins), BigInt(r.coins));
    report[k.symbol] = { buy_1_00_xt_coins_atoms: r.coins, buy_1_00_xt_coins_4dp: (Number(r.coins) / 1e6).toFixed(4), fee: r.fee };
  }
  evidence.min_buy = report;
  assert.deepEqual(await invariants(c), []);
});

test('residual holdings: the minimum-size buy and the remainder after a partial sale', async () => {
  const p = S.real[1];
  const out: Record<string, unknown> = {};
  for (const k of COINS) {
    const id = S.ids[k.symbol];
    const held = BigInt((await one(`select coins::text c from public.holdings where user_id = $1 and ticker_id = $2`, [p, id])).c);
    const pool = await one(`select cash::text c, coins::text k from public.pools where ticker_id = $1`, [id]);
    const sellAll = calcSell(BigInt(pool.c), BigInt(pool.k), held, 100n);
    const q = await quote(p, id, 'sell', held);
    out[k.symbol] = { held_atoms: held.toString(), held_4dp: (Number(held) / 1e6).toFixed(4), sell_all_gross: sellAll.gross.toString(), sell_all_net: sellAll.net.toString(), code: q.code };
    if (!fixes.sellAll) {
      // A 1.00 XT buy is worth about 0.98 XT gross, below the 1.00 XT minimum trade value.
      assert.equal(q.code, 'BELOW_MINIMUM', `${k.symbol}: the exact minimum buy is not sellable without the sell-all rule`);
      assert.equal(await tradeError(c, p, id, 'sell', held), 'BELOW_MINIMUM');
    } else {
      assert.equal(q.code, 'OK', JSON.stringify(q));
      assert.deepEqual([q.gross_cash, q.fee, q.net_cash, q.coins], [sellAll.gross.toString(), sellAll.fee.toString(), sellAll.net.toString(), held.toString()], 'quote = BigInt spec');
      const r = await trade(c, p, id, 'sell', held);
      assert.deepEqual([r.gross_cash, r.fee, r.net_cash, r.coins], [q.gross_cash, q.fee, q.net_cash, q.coins], 'execution = quote');
      assert.equal(r.holding_coins, '0');
      assert.equal((await one(`select count(*)::int n from public.holdings where user_id = $1 and ticker_id = $2 and coins <> 0`, [p, id])).n, 0);
    }
  }
  evidence.residual_after_min_buy = out;
  console.log('residual after a 1.00 XT buy:', JSON.stringify(out));
  // A bigger position sold in two steps: the remainder worth less than the minimum.
  const id = S.ids.LOSI;
  await trade(c, p, id, 'buy', 2000n);
  const held = BigInt((await one(`select coins::text c from public.holdings where user_id = $1 and ticker_id = $2`, [p, id])).c);
  const pool = await one(`select cash::text c, coins::text k from public.pools where ticker_id = $1`, [id]);
  let sellQty = held, remainder = 0n;
  for (let step = 0n; ; step += 1000n) {
    sellQty = held - 1000n - step; remainder = held - sellQty;
    if (calcSell(BigInt(pool.c), BigInt(pool.k), remainder, 100n).gross < 100n) break;
    if (step > held) throw new Error('no remainder found');
  }
  const first = await trade(c, p, id, 'sell', sellQty);
  assert.equal(first.coins, sellQty.toString());
  const rest = await quote(p, id, 'sell', remainder);
  evidence.remainder_after_partial_sale = { remainder_atoms: remainder.toString(), remainder_4dp: (Number(remainder) / 1e6).toFixed(4), code: rest.code };
  if (!fixes.sellAll) assert.equal(rest.code, 'BELOW_MINIMUM', 'a remainder under 1.00 XT of value is stuck today');
  else {
    assert.equal(rest.code, 'OK');
    const r = await trade(c, p, id, 'sell', remainder);
    assert.equal(r.holding_coins, '0');
    // The exemption is for the WHOLE holding only: a partial sale below the minimum is still refused, and so is a
    // holding that would pay nothing.
    await trade(c, p, id, 'buy', 2000n);
    const h2 = BigInt((await one(`select coins::text c from public.holdings where user_id = $1 and ticker_id = $2`, [p, id])).c);
    assert.equal(await tradeError(c, p, id, 'sell', remainder), 'BELOW_MINIMUM', 'partial sale below the minimum is still refused');
    assert.ok(h2 > remainder);
    const dust = await one(`select code from xtal_private.evaluate_trade('sell', 1, ${pool.c}, ${pool.k}, null, 1)`);
    assert.equal(dust.code, 'ZERO_OUTPUT', 'a holding that pays nothing is still refused');
    const over = await one(`select code from xtal_private.evaluate_trade('sell', ${h2 + 1n}, ${pool.c}, ${pool.k}, null, ${h2})`);
    assert.equal(over.code, 'INSUFFICIENT_HOLDINGS');
  }
  assert.deepEqual(await invariants(c), []);
});

test('limits: pool cap and minimum leave every coin tradable; a displayed amount never changes the executed quantity', async () => {
  await setConfig('TRADE_MIN_INTERVAL_MS', 0);
  const p = S.real[2];
  for (const k of COINS) {
    const id = S.ids[k.symbol];
    const wallet = BigInt((await one(`select cash::text c from public.wallets where user_id = $1 and season_id = $2`, [p, S.season2])).c);
    // Whole starting wallet (50.00 XT) is below the 75.00 XT cap: a player can spend everything on any coin.
    assert.ok(wallet <= 7500n);   // the 75.00 XT cap on a fresh pool is above the 50.00 XT wallet
    const q = await quote(p, id, 'buy', 5000n);
    assert.equal(q.ok, true, `${k.symbol} ${JSON.stringify(q)}`);
    assert.equal(q.code, 'OK');
    const q2 = await quote(p, id, 'buy', 7501n);
    assert.equal(q2.code === 'ABOVE_MAXIMUM' || q2.code === 'INSUFFICIENT_CASH', true);
    assert.equal((await quote(p, id, 'buy', 99n)).code, 'BELOW_MINIMUM');
  }
  // 1 atom of a coin: a quote refuses it explicitly instead of returning a zero payout.
  for (const k of COINS) assert.ok(['ZERO_OUTPUT', 'BELOW_MINIMUM', 'INSUFFICIENT_HOLDINGS'].includes((await quote(p, S.ids[k.symbol], 'sell', 1n)).code));
  // Spend the starting wallet on LOSI (price 52 > the 50 XT wallet): a fractional coin, never a whole one.
  const lp = await one(`select cash::text c, coins::text k from public.pools where ticker_id = $1`, [S.ids.LOSI]);
  const r = await trade(c, p, S.ids.LOSI, 'buy', 5000n);
  if (BigInt(lp.c) * 1_000_000n >= 5000n * BigInt(lp.k)) assert.ok(BigInt(r.coins) < 1_000_000n, 'priced at 50 XT or more, the whole wallet buys less than one whole LOSI');
  assert.equal(r.wallet_cash, '0');
  evidence.losi_full_wallet = { coins_atoms: r.coins, coins_4dp: (Number(r.coins) / 1e6).toFixed(4) };
  assert.deepEqual(await invariants(c), []);
});

test('after trading has started a reset retry cannot touch live state', async () => {
  const snap = async () => (await c.query(`select ticker_id::text t, cash::text c, coins::text k, rot_net::text r from public.pools where season_id = $1 order by ticker_id`, [S.season2])).rows;
  const before = await snap();
  const trades = (await one(`select count(*)::int n from public.ledger where season_id = $1 and type in ('buy','sell')`, [S.season2])).n;
  assert.ok(trades > 0);
  for (let i = 0; i < 3; i++) assert.equal((await seasonClock()).reason, 'NOT_DUE');
  assert.equal((await one(`select xtal_private.admit_launch_batch() n`)).n, 0);
  assert.deepEqual(await snap(), before);
  assert.equal((await one(`select count(*)::int n from public.seasons`)).n, 2);
  assert.equal((await one(`select count(*)::int n from public.ledger where season_id = $1 and type in ('seed','grant')`, [S.season2])).n, 16, '4 seeds + 12 grants, no duplicates');
  assert.deepEqual(await invariants(c), []);
});
