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
export async function closeAll() {
  await Promise.all(clients.splice(0).map((c) => c.end().catch(() => {})));
}

// Run fn inside a transaction acting as a signed-in player (auth.uid() = userId).
export async function asUser<T>(c: pg.Client, userId: string | null, fn: () => Promise<T>): Promise<T> {
  await c.query('begin');
  try {
    if (userId) {
      await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: userId, role: 'authenticated' })]);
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

// Creates a player the same way Auth does: an insert into auth.users fires the join trigger.
export async function addPlayer(c: pg.Client, username: string): Promise<string> {
  const code = await addCode(c);
  const id = randomUUID();
  await c.query(
    `insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data, created_at, updated_at)
     values ($1, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', $2, $3, now(), now())`,
    [id, `${username}@xtal.local`, JSON.stringify({ username, invite_code: code })]);
  return id;
}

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

// Fresh world: one open season ending in an hour, n tickers.
export async function freshSeason(c: pg.Client, nTickers = 5) {
  await wipe(c);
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
