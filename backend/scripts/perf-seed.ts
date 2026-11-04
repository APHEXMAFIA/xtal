// Perf dataset (docs/PERF.md): production's volumes and rules (prod on 4 Nov 2026 03:40 UTC) on a LOCAL, DISPOSABLE stack.
// Season opened 2 Nov 02:05 UTC; 4 coins (24.00 / 4.00 / 15.00 / 52.00 XT, 1,500 XT seed each); 32 players;
// engine history step by step at the real cadence (after hours every 8th step) up to now; ~790 trades through
// execute_trade_once spread over the season; presence, notices, a banner; production config at the end.
// Launch functions are NOT clock-shifted: production is past opening, so the functions profiled are the repo's own.
import { randomUUID } from 'node:crypto';
import { addPlayer, asUser, closeAll, connect, invariants, wipe } from '../tests/helpers.ts';

const c = await connect();
const q = (sql: string, p: unknown[] = []) => c.query(sql, p);
const setCfg = async (o: Record<string, number>) => {
  for (const [k, v] of Object.entries(o)) await q('update public.config set value = $2 where key = $1', [k, v]);
};
const PROD_CFG = { FEE_BPS: 100, MIN_TRADE: 100, START_BALANCE: 5000, POOL_SEED_CASH: 150000, PRICE_BAND_BPS: 2500,
  TRADING_HALTED: 0, JOIN_RATE_LIMIT: 60, MAX_TRADE_PCT_BPS: 500, SELL_COOLDOWN_SECONDS: 120, TRADE_MIN_INTERVAL_MS: 2000,
  JOIN_RATE_WINDOW_SECONDS: 900, PRICE_BAND_PAUSE_SECONDS: 180, PRICE_BAND_WINDOW_SECONDS: 300,
  COMEBACK_FLOOR_CASH: 1000, SCHOOL_HOURS_ENABLED: 1, SCHOOL_CLOSE_START_MIN: 465, SCHOOL_CLOSE_END_MIN: 855, SCHOOL_DAYS: 31 };

const t0 = Date.now();
const log = (m: string) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0)}s] ${m}`);

await wipe(c);
await setCfg({ ...PROD_CFG, JOIN_RATE_LIMIT: 100000, TRADE_MIN_INTERVAL_MS: 0, SELL_COOLDOWN_SECONDS: 0, PRICE_BAND_BPS: 0, SCHOOL_HOURS_ENABLED: 0 });

const prices = [2400, 400, 1500, 5200];
for (const [i, p] of prices.entries()) {
  const r = await q(`select xtal_private.admin_add_ticker($1, $2, $3) as id`, [`PRF${'ABCD'[i]}`, `Perf coin ${i}`, p]);
  await q(`select xtal_private.admin_set_ticker_approved($1, true)`, [r.rows[0].id]);
}
const S0 = Math.ceil(Date.parse('2026-11-02T02:05:00Z') / 15000);
const seasonId = String((await q(`select xtal_private.admin_start_first_season(now() + interval '5 days') as id`)).rows[0].id);
await q(`update public.seasons set starts_at = to_timestamp($2::bigint * 15) where id = $1`, [seasonId, S0]);
await q(`insert into xtal_private.engine_secret (season_id, secret) values ($1, gen_random_bytes(32))
           on conflict (season_id) do update set secret = excluded.secret`, [seasonId]);
const live = (await q(`select array_agg(p.ticker_id order by p.ticker_id)::text a from public.pools p where p.season_id = $1`, [seasonId])).rows[0].a;
log(`season ${seasonId}, pools ${live}`);

const players: string[] = [];
for (let i = 0; i < 32; i++) players.push(await addPlayer(c, `perf_${String(i).padStart(2, '0')}`));
await q(`select xtal_private.grant_wallet(user_id, $1) from public.profiles`, [seasonId]);
log(`players ${players.length}, wallets ${(await q(`select count(*)::int n from public.wallets where season_id = $1`, [seasonId])).rows[0].n}`);

// Engine history at the real cadence, 20 steps (5 minutes) per transaction, retimestamped to the step's time.
await q(`update xtal_private.engine_config set engine_enabled = true`);
const cur = Math.floor(Date.now() / 15000) - 2;
for (let a = S0; a <= cur; a += 20) {
  const b = Math.min(a + 19, cur);
  await q('begin');
  const v0 = Number((await q(`select coalesce(max(version), 0) v from xtal_private.price_ticks`)).rows[0].v);
  await q(`select count(*) from xtal_private.engine_config c, generate_series($2::bigint, $3::bigint) s,
             lateral (select xtal_private.engine_after_hours(s, c.step_seconds, c.ah_start_hour, c.ah_end_hour) ah) x,
             lateral (select xtal_private.engine_step($1, s, x.ah, (select secret from xtal_private.engine_secret where season_id = $1), $4::bigint[])) y
            where not (x.ah and s % c.ah_every_steps <> 0)`, [seasonId, a, b, live]);
  await q('commit');
  await q('begin');
  await q(`alter table public.ledger disable trigger ledger_no_update_delete`);
  await q(`update public.ledger set created_at = to_timestamp(step_no * 15) where season_id = $1 and step_no between $2 and $3`, [seasonId, a, b]);
  await q(`alter table public.ledger enable trigger ledger_no_update_delete`);
  await q(`with n as (select count(*) n from xtal_private.price_ticks where version > $1)
           update xtal_private.price_ticks set created_at = to_timestamp($2::bigint * 15) + ((version - $1 - 1) * ($3::bigint - $2 + 1) * 15.0 / greatest((select n from n), 1)) * interval '1 second'
            where version > $1`, [v0, a, b]);
  await q('commit');
  if ((a - S0) % 2000 === 0) log(`steps to ${b} of ${cur} (${(await q(`select count(*)::int n from public.ledger`)).rows[0].n} ledger rows)`);
}
log(`engine history done: ${(await q(`select count(*)::int n from public.ledger where type in ('engine','engine_catchup')`)).rows[0].n} engine rows`);

// Trades: engine off (baseline moved to now), limits off while seeding; then spread over the season in id order.
await q(`update xtal_private.engine_config set engine_enabled = false`);
await q(`update xtal_private.market_state set last_step_no = floor(extract(epoch from now()) / 15)::bigint, season_id = $1`, [seasonId]);
const tickers = live.replace(/[{}]/g, '').split(',');
const ledMax = Number((await q(`select max(id) m from public.ledger`)).rows[0].m);
const tickMax = Number((await q(`select max(version) m from xtal_private.price_ticks`)).rows[0].m);
let ok = 0, fail = 0;
const rnd = (n: number) => Math.floor(Math.random() * n);
for (let i = 0; i < 1000 && ok < 790; i++) {
  const u = players[rnd(27)];
  const sell = i > 120 && Math.random() < 0.41;
  try {
    if (sell) {
      const h = (await q(`select ticker_id::text t, coins::text c from public.holdings where user_id = $1 and coins > 0 order by random() limit 1`, [u])).rows[0];
      if (!h) { fail++; continue; }
      const amt = BigInt(h.c) * BigInt(30 + rnd(71)) / 100n;
      await asUser(c, u, () => q(`select public.execute_trade_once($1, $2, 'sell', $3, 0)`, [randomUUID(), h.t, String(amt > 0n ? amt : BigInt(h.c))]));
    } else {
      const cash = Number((await q(`select cash from public.wallets where user_id = $1 and season_id = $2`, [u, seasonId])).rows[0].cash);
      const amt = Math.min(cash, 100 + rnd(Math.max(1, Math.min(cash, 6000))));
      if (amt < 100) { fail++; continue; }
      await asUser(c, u, () => q(`select public.execute_trade_once($1, $2, 'buy', $3, 0)`, [randomUUID(), tickers[rnd(tickers.length)], String(amt)]));
    }
    ok++;
  } catch { fail++; }
}
log(`trades ok ${ok}, refused ${fail}`);
const spanStart = S0 * 15, spanEnd = Math.floor(Date.now() / 1000) - 60;
await q('begin');
await q(`alter table public.ledger disable trigger ledger_no_update_delete`);
for (const [tbl, key, cond] of [['public.ledger', 'id', `id > ${ledMax} and type in ('buy','sell')`],
                                 ['xtal_private.price_ticks', 'version', `version > ${tickMax}`]] as const) {
  await q(`with r as (select ${key} k, row_number() over (order by ${key}) rn, count(*) over () n from ${tbl} where ${cond})
           update ${tbl} t set created_at = to_timestamp(${spanStart} + (r.rn - 0.5) * (${spanEnd - spanStart}) / r.n) from r where t.${key} = r.k`);
}
await q(`with r as (select request_id k, row_number() over (order by created_at, request_id) rn, count(*) over () n from xtal_private.trade_requests)
         update xtal_private.trade_requests t set created_at = to_timestamp(${spanStart} + (r.rn - 0.5) * (${spanEnd - spanStart}) / r.n) from r where t.request_id = r.k`);
await q(`alter table public.ledger enable trigger ledger_no_update_delete`);
await q('commit');

// Presence, notices (6, as production), one banner, friendships aside; leaderboard cache.
await q(`insert into xtal_private.presence (user_id, last_seen) select user_id, now() - (random() * interval '10 minutes') from public.profiles limit 24
           on conflict (user_id) do update set last_seen = excluded.last_seen`);
for (let i = 1; i <= 6; i++)
  await q(`insert into xtal_private.notices (user_id, title, body, expires_at) values (null, $1, $2, now() + interval '7 days')`, [`Notice ${i}`, `Body of notice ${i}.`]);
await q(`insert into xtal_private.announcements (message, style, created_by) values ('Perf banner', 'info', 'owner')`);
await q(`select xtal_private.refresh_leaderboard()`);

// Production rules and a running engine from now on.
await setCfg(PROD_CFG);
await q(`update xtal_private.engine_config set engine_enabled = true`);
await q(`update xtal_private.market_state set last_step_no = floor(extract(epoch from now()) / 15)::bigint, last_step_at = now(), season_id = $1`, [seasonId]);
const counts = (await q(`select jsonb_build_object(
    'ledger', (select count(*) from public.ledger), 'engine', (select count(*) from public.ledger where type in ('engine','engine_catchup')),
    'buy', (select count(*) from public.ledger where type = 'buy'), 'sell', (select count(*) from public.ledger where type = 'sell'),
    'ticks', (select count(*) from xtal_private.price_ticks), 'wallets', (select count(*) from public.wallets),
    'holdings_nonzero', (select count(*) from public.holdings where coins > 0), 'trade_requests', (select count(*) from xtal_private.trade_requests)) v`)).rows[0].v;
log(`counts ${JSON.stringify(counts)}`);
const inv = await invariants(c);
log(`invariants ${JSON.stringify(inv)}`);
await q(`analyze`);
await closeAll();
if (inv.length) process.exit(1);
