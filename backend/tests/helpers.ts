// Test harness for the LOCAL Supabase stack only (supabase start in this worktree).
// Refuses to run against anything but 127.0.0.1 to protect remote databases.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

type LocalStatus = { DB_URL: string; API_URL: string; ANON_KEY: string; SERVICE_ROLE_KEY: string };

let cached: LocalStatus | undefined;
export function local(): LocalStatus {
  if (cached) return cached;
  const raw = execFileSync('supabase', ['status', '-o', 'json'], { cwd: new URL('../..', import.meta.url).pathname, stdio: ['ignore', 'pipe', 'ignore'] }).toString();
  const s = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)) as LocalStatus;
  for (const url of [s.DB_URL, s.API_URL]) {
    if (!/^[a-z]+:\/\/([^@/]*@)?127\.0\.0\.1:/.test(url)) throw new Error('Refusing to test against a non-local target');
  }
  cached = s;
  return s;
}

const clients: pg.Client[] = [];
export async function connect(): Promise<pg.Client> {
  const c = new pg.Client({ connectionString: local().DB_URL });
  await c.connect();
  clients.push(c);
  return c;
}
// Every test file calls this last: puts the launch functions back (see setLaunchClock), then disconnects.
export async function closeAll() {
  try {
    if (clients[0]) await restoreLaunchClock(clients[0]);
  } finally {
    await Promise.all(clients.splice(0).map((c) => c.end().catch(() => {})));
  }
}

// Live Auth sessions of fixture players: the launch gate (public.market_access_allowed) requires the JWT's
// session_id to be a row in auth.sessions for that user, exactly as for a real sign-in.
const sessions = new Map<string, string>();
export async function addSession(c: pg.Client, userId: string): Promise<string> {
  const id = randomUUID();
  await c.query(`insert into auth.sessions (id, user_id, created_at, updated_at, aal) values ($1, $2, now(), now(), 'aal1')`, [id, userId]);
  sessions.set(userId, id);
  return id;
}
export const sessionOf = (userId: string) => sessions.get(userId);
export function forgetSession(userId: string) { sessions.delete(userId); }

// Run fn inside a transaction acting as a signed-in player (auth.uid() = userId), with that player's session
// if it has one. A player without a session is denied by the launch gate, like a copied or revoked token.
export async function asUser<T>(c: pg.Client, userId: string | null, fn: () => Promise<T>): Promise<T> {
  await c.query('begin');
  try {
    if (userId) {
      const claims = { sub: userId, role: 'authenticated', ...(sessions.has(userId) ? { session_id: sessions.get(userId) } : {}) };
      await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims)]);
      await c.query('set local role authenticated');
    } else {
      await c.query('set local role anon');
    }
    const r = await fn();
    await c.query('commit');
    return r;
  } catch (e) {
    await c.query('rollback');
    throw e;
  }
}

export async function trade(c: pg.Client, userId: string, tickerId: string, side: string, amount: string | bigint) {
  return asUser(c, userId, async () =>
    (await c.query('select public.execute_trade($1, $2, $3) as r', [tickerId, side, String(amount)])).rows[0].r);
}

export async function tradeError(c: pg.Client, userId: string, tickerId: string, side: string, amount: string | bigint): Promise<string> {
  try {
    await trade(c, userId, tickerId, side, amount);
  } catch (e: any) {
    return e.message;
  }
  return 'NO_ERROR';
}

// Wipe all XTAL data (test-only; disables the ledger trigger inside one transaction).
export async function wipe(c: pg.Client) {
  sessions.clear();
  await c.query(`begin;
    alter table public.ledger disable trigger ledger_no_truncate;
    truncate public.ledger, public.leaderboard_history, public.holdings, public.wallets, public.pools,
             public.tickers, public.seasons, public.invite_codes, public.profiles,
             xtal_private.admin_alerts, xtal_private.join_attempts,
             xtal_private.price_ticks, xtal_private.price_candles, xtal_private.leaderboard_cache,
             xtal_private.engine_secret, xtal_private.engine_errors, xtal_private.job_heartbeat restart identity cascade;
    alter table public.ledger enable trigger ledger_no_truncate;
    delete from auth.users;
    update public.config set value = case key
      when 'START_BALANCE' then 10000 when 'FEE_BPS' then 100 when 'MAX_TRADE_PCT_BPS' then 500
      when 'MIN_TRADE' then 100 when 'POOL_SEED_CASH' then 100000
      when 'TRADING_HALTED' then 0 when 'JOIN_RATE_LIMIT' then 10 when 'JOIN_RATE_WINDOW_SECONDS' then 900
      when 'TRADE_MIN_INTERVAL_MS' then 0 when 'SELL_COOLDOWN_SECONDS' then 0 when 'PRICE_BAND_BPS' then 0
      when 'PRICE_BAND_WINDOW_SECONDS' then 300 when 'PRICE_BAND_PAUSE_SECONDS' then 180 end;
    -- Engine: launch defaults but OFF, so trade tests see exact pool numbers. engine.test.ts turns it on.
    delete from xtal_private.engine_config;
    insert into xtal_private.engine_config (id, engine_enabled) values (true, false);
    update xtal_private.market_state set season_id = null, last_catchup = null, last_step_at = null,
      last_step_no = floor(extract(epoch from now()) / 15)::bigint;
    commit;`);
}

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
let codeSeq = 0;
export function testCode(): string {
  let n = codeSeq++ + Math.floor(Math.random() * 1e6) * 1000;
  let s = '';
  for (let i = 0; i < 8; i++) { s += ALPHABET[n % 32]; n = Math.floor(n / 32); }
  return s;
}

export async function addCode(c: pg.Client, code = testCode()) {
  await c.query(`insert into public.invite_codes (code, batch) values ($1, 'test')`, [code]);
  return code;
}

// Creates a player the same way Auth does: an insert into auth.users fires the join trigger, which also
// enrolls them in the launch queue. By default the player is signed in (a live session) and admitted, the
// state of an ordinary player after opening; pass { session: false } or { admitted: false } to test the gate.
export async function addPlayer(c: pg.Client, username: string, opts: { session?: boolean; admitted?: boolean } = {}): Promise<string> {
  const code = await addCode(c);
  const id = randomUUID();
  await c.query(
    `insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data, created_at, updated_at)
     values ($1, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', $2, $3, now(), now())`,
    [id, `${username}@xtal.local`, JSON.stringify({ username, invite_code: code })]);
  if (opts.admitted !== false) await admit(c, id);
  if (opts.session !== false) await addSession(c, id);
  return id;
}

// Admission state as the queue job leaves it (admit_launch_batch itself is rehearsed in launch-rehearsal.test.ts).
export async function admit(c: pg.Client, userId: string) {
  await c.query(`update xtal_private.launch_queue set admitted_at = now() where user_id = $1 and admitted_at is null`, [userId]);
}

// Controlled launch clock, for this disposable local database only. Production compares the clock with two
// fixed instants written into the SQL of 17 functions: the beta cutoff (Sunday 1 Nov 2026 6 PM Los Angeles)
// and public opening (Monday 2 Nov 2026 7 AM Los Angeles). Instead of faking the server clock, this moves
// those two constants: it rewrites only the literal instants in each function that contains them and keeps
// the original definitions in xtal_test so restoreLaunchClock can put them back byte for byte. Gate logic is
// unchanged; every rewrite is checked to map back to its original.
export const BETA_END = '2026-11-02 02:00:00+00';
export const PUBLIC_OPEN = '2026-11-02 15:00:00+00';
const pgInstant = (d: Date) => d.toISOString().replace('T', ' ').replace('Z', '+00');

async function originalLaunchFunctions(c: pg.Client): Promise<{ fn: string; def: string }[]> {
  await c.query(`create schema if not exists xtal_test;
    create table if not exists xtal_test.launch_fn_originals (fn text primary key, def text not null)`);
  const saved = await c.query(`select fn, def from xtal_test.launch_fn_originals order by fn`);
  if (saved.rows.length) return saved.rows;
  await c.query(`insert into xtal_test.launch_fn_originals (fn, def)
    select p.oid::regprocedure::text, pg_get_functiondef(p.oid) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname in ('public', 'xtal_private') and p.prokind = 'f'
       and (pg_get_functiondef(p.oid) like '%' || $1 || '%' or pg_get_functiondef(p.oid) like '%' || $2 || '%')`, [BETA_END, PUBLIC_OPEN]);
  return (await c.query(`select fn, def from xtal_test.launch_fn_originals order by fn`)).rows;
}

export async function setLaunchClock(c: pg.Client, betaEnd: Date, publicOpen: Date): Promise<number> {
  const originals = await originalLaunchFunctions(c);
  if (originals.length < 17) throw new Error(`expected the launch instants in 17 functions, found ${originals.length}`);
  const b = pgInstant(betaEnd), o = pgInstant(publicOpen);
  for (const { fn, def } of originals) {
    const shifted = def.replaceAll(BETA_END, b).replaceAll(PUBLIC_OPEN, o);
    if (shifted.replaceAll(b, BETA_END).replaceAll(o, PUBLIC_OPEN) !== def) throw new Error(`clock shift is not reversible for ${fn}`);
    await c.query(shifted);
  }
  return originals.length;
}

export async function restoreLaunchClock(c: pg.Client) {
  const saved = await c.query(`select to_regclass('xtal_test.launch_fn_originals') t`);
  if (!saved.rows[0].t) return;
  for (const { def } of (await c.query(`select def from xtal_test.launch_fn_originals`)).rows) await c.query(def);
  const left = await c.query(`select count(*)::int n from xtal_test.launch_fn_originals o
    where pg_get_functiondef(o.fn::regprocedure) <> o.def`);
  if (left.rows[0].n !== 0) throw new Error('launch functions not restored');
  await c.query(`drop schema xtal_test cascade`);
}

// The usual test world: after public opening (cutoff 2 h ago, opening 1 h ago), so admitted players with a
// session pass the gate and freshSeason's season counts as a fresh post-cutoff season.
export const afterOpening = (c: pg.Client) =>
  setLaunchClock(c, new Date(Date.now() - 2 * 3600e3), new Date(Date.now() - 3600e3));

export async function stageTickers(c: pg.Client, n = 5, startPrice = 100000): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const sym = 'T' + String.fromCharCode(65 + Math.floor(Math.random() * 26)) + String.fromCharCode(65 + i) + String.fromCharCode(65 + Math.floor(Math.random() * 26));
    // Start price 1000.00 XT per coin: with 1000.00 XT seed cash the pool holds exactly 1 coin
    // (1,000,000 millionths), which keeps the older tests' pool numbers unchanged.
    const r = await c.query(`select xtal_private.admin_add_ticker($1, $2, $3) as id`, [sym, `Test ticker ${i}`, startPrice]);
    await c.query(`select xtal_private.admin_set_ticker_approved($1, true)`, [r.rows[0].id]);
    ids.push(r.rows[0].id);
  }
  return ids;
}

// Fresh world after public opening: one open season ending in an hour, n tickers.
export async function freshSeason(c: pg.Client, nTickers = 5) {
  await wipe(c);
  await afterOpening(c);
  const tickers = await stageTickers(c, nTickers);
  const r = await c.query(`select xtal_private.admin_start_first_season(now() + interval '1 hour') as id`);
  return { seasonId: String(r.rows[0].id), tickers };
}

export async function invariants(c: pg.Client): Promise<unknown[]> {
  return (await c.query('select xtal_private.check_invariants() as v')).rows[0].v;
}

// Reference implementation of the spec in BigInt, independent of the SQL.
export const ref = {
  ceilDiv: (a: bigint, b: bigint) => (a + b - 1n) / b,
  buy(poolCash: bigint, poolCoins: bigint, c: bigint, feeBps = 100n) {
    const fee = ref.ceilDiv(c * feeBps, 10000n);
    const net = c - fee;
    return { fee, net, coinsOut: (poolCoins * net) / (poolCash + net) };
  },
  sell(poolCash: bigint, poolCoins: bigint, s: bigint, feeBps = 100n) {
    const gross = (poolCash * s) / (poolCoins + s);
    const fee = ref.ceilDiv(gross * feeBps, 10000n);
    return { gross, fee, cashOut: gross - fee };
  },
};
