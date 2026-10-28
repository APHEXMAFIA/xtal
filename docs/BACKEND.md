# XTAL backend — status, decisions, runbook

Updated: 2026-10-26 (America/Los_Angeles). Owner: Claude (backend). No secrets or personal data here.

## Isolation

- Work lives on branch `claude/backend-v1` in its own worktree (`../XTAL-backend`), created as an
  orphan so Codex's commit-less `codex/frontend-v1` checkout (`../XTAL`) was not touched.
- Nothing is committed (see "Blockers"). Nothing has been applied to any remote project.
- XTAL and Scafter are separate. No Scafter resource, credential or account is used. The `gh` CLI
  login on this machine appears Scafter-associated and is not used for XTAL.

## Layout (backend-owned)

| Path | Contents |
| --- | --- |
| `supabase/config.toml` | Local stack config (`xtal-local`, ports 554xx). Public sign-up off; email provider on. |
| `supabase/migrations/` | Schema, economy, join trigger, seasons/invariants, RLS/grants (source of truth; matches remote history) |
| `supabase/xtal_schema.sql` | All five migrations concatenated into one file, for review or a fresh project. Never run on the existing XTAL project. Regenerate when a migration is added. |
| `app/api/xtal/*`, `app/api/cron/*` | Route handlers (backend-owned files inside the Next app) |
| `lib/server/*` | Server-only env, Supabase clients, HTTP helpers |
| `backend/` | Own `package.json`: test suite and admin CLI (`scripts/admin.ts`) |
| `vercel.json` | Nightly invariant-check cron (reset cron pending schedule decision) |
| `docs/backend-contract.md` | Wire contract v1 for Codex |

Shared files: Codex owns the root `package.json`, lockfile, `tsconfig.json` and `lib/contracts.ts`.
Backend requests these root dependencies: `@supabase/ssr` and `@supabase/supabase-js` (verified with
`@supabase/ssr@0.12.7`, `@supabase/supabase-js@2.118.0`, Next 16.4.3). Backend is the sole author and
applier of migrations.

## Design summary

- **Money**: every value `bigint`; intermediate products in exact `numeric` divided with `div()`
  (integer quotient). Pure functions `calc_buy`/`calc_sell` are the single source of the formulas,
  shared by quote, execution and valuation.
- **execute_trade(ticker_id, side, amount)**: SECURITY DEFINER, `search_path=''`, player from
  `auth.uid()`. Lock order: season advisory lock (shared) → open season row (share) → halt config row
  (share) → ticker (share) → pool (update) → wallet (update) → holding (update). Returns authoritative
  post-trade state as strings.
- **Coordination**: weekly reset and the invariant check take the season advisory lock exclusively,
  so they wait for in-flight trades/joins and block new ones; halting and ticker approval take row
  locks that conflict with the trade's share locks.
- **Ledger**: append-only (trigger blocks UPDATE/DELETE/TRUNCATE for every role; privileges revoked).
  Each row records player deltas, pool deltas and the burned fee, so wallets, holdings and pools can
  each be rebuilt from the ledger alone. A `CHECK` ties pool deltas to player deltas and fee per type.
- **Join atomicity**: an `AFTER INSERT` trigger on `auth.users` consumes the invite, creates the
  profile, wallet and grant. Supabase Auth inserts the user inside a DB transaction and a trigger error
  aborts it, so there is no orphaned user or consumed-but-unused code. Verified against the real local
  Auth server, including races. Public sign-up is disabled; the trigger also rejects any user without a
  valid code.
- **Seasons**: trading closes exactly at `ends_at` regardless of when the cron runs. The reset is
  "advance if due" and idempotent. The next `ends_at` is the same Los Angeles wall-clock time a week
  later (DST-aware). Next-season tickers are staged (`season_id` null), approved, and claimed by the
  reset; the reset refuses (and alerts) unless 5–10 are approved.

### Schema extensions beyond the spec (material)

| Extension | Why |
| --- | --- |
| `ledger.pool_cash_delta`, `ledger.pool_coin_delta` | Reconcile pools independently from the ledger |
| `pools.season_id` | Per-season conservation sums without joins through tickers |
| `tickers.season_id` nullable (= staged), `approved_at` | Prepare next season's tickers before the reset |
| `seasons.closed_at` | Audit of when the rollover ran |
| config keys `TRADING_HALTED`, `JOIN_RATE_LIMIT`, `JOIN_RATE_WINDOW_SECONDS` | Required halt flag and per-IP join limit (10 / 15 min dev default) |
| `xtal_private.admin_alerts` | Alert queue for invariant failures and blocked resets |
| `xtal_private.join_attempts` | Rate limiting on an HMAC of client IP (raw IPs never stored) |
| `xtal_private.name_filter_terms` | Backstop word filter shared by usernames and tickers |

## Decisions — PROVISIONAL in code, need user confirmation

1. **Min/cap basis.** Implemented: pre-fee cash on both sides. Buy: gross spend `c`. Sell: gross cash
   leaving the pool. Cap = floor(pool_cash × 500 / 10000) using pool cash before the trade.
   Recommendation: keep (one consistent "trade size" notion, matches what a buyer types).
   Consequence: positions worth less than 100 gross cannot be sold (dust), and positions bigger than
   the cap must be sold in pieces.
2. **Leaderboard valuation.** Implemented: hypothetical full-position liquidation quote after fees,
   ignoring min and cap (can exceed what is executable in one trade). Recommendation: keep; it is
   conservative (slippage on the whole position) and simple to explain.
3. **Rounding/ties.** pct_return_bps = floor((nw − start) × 10000 / start) (toward −∞). Rank is
   competition ranking (ties share rank: 1, 1, 3); ties listed by username.
4. **Lost trade responses.** Implemented without changing the trade signature: `/trade` reports
   `OUTCOME_UNKNOWN`; the client reconciles via `last_receipt_id` / `/trades`. Recommended upgrade
   (needs approval, changes the signature and adds state): optional client request id with a unique
   index, making retries idempotent.
5. **Unapproving a live ticker** stops all trading in it; holders keep coins valued at liquidation.

## Decisions — OPEN (block launch, not local work)

- Launch `POOL_SEED_CASH` / `POOL_SEED_COINS` (dev defaults 100,000 / 1,000,000) and the retention threshold.
- Reset boundary: **decided 2026-10-27 — Sunday 6:00 PM Los Angeles**, run by the pg_cron season clock (Vercel cron no longer needed for it).
- (superseded) Reset boundary (weekday and time, Los Angeles). Vercel Hobby cron runs at most once per day and may
  fire up to 59 minutes late; schedules are UTC. Plan: add `{"path": "/api/cron/weekly-reset",
  "schedule": "M H * * *"}` daily, at the first UTC hour after the boundary in both PST and PDT
  (two entries, one per offset, are harmless: extra runs are no-ops). Between `ends_at` and the reset
  run, trading shows "closed".
- Admin alert destination. Today: `xtal_private.admin_alerts` + cron route returns 500 with a log
  line (visible in Vercel logs/notifications). `admin.ts alerts` lists them.
- Supabase project ownership (see status).
- Nightly check time: `vercel.json` uses 10:00 UTC (02:00–03:00 Los Angeles). Adjust if desired.

## Verification (local stack only)

`cd backend && npm test` → 38 tests, all passing (2026-10-26):
- math: hand vectors, 1,200 random cases versus an independent BigInt reference including
  intermediates above 2^63 and fees 0/1/100/9999 bps; floor rounding; constant product never decreases.
- trade: exact pool/wallet/holding/ledger effects, fees burned, limits, every rejection code, no
  partial changes, halted/closed/unapproved, quote == execution, snapshot/leaderboard valuation.
- access (through real PostgREST sessions): anon/authenticated cannot write any table; service_role
  cannot modify money tables; ledger immutable for the owner; own-row reads only; admin/server
  functions denied to players; bigint values arrive as strings.
- join (real Auth Admin API): atomic creation; failures leave no user and the code unconsumed; public
  sign-up refused; 12-way races on one code / one username → exactly one account; per-IP rate limit
  under concurrency.
- concurrency (independent sessions): 40 concurrent buys on one wallet → exactly 20 fills;
  concurrent sells never exceed holdings; 20 players × 15 mixed trades with no deadlocks; halt and
  unapproval during trading → no fill after commit.
- seasons: DST boundaries; reset no-op/run/idempotent; blocked reset alerts; 8 concurrent resets
  with concurrent trades and joins → one rollover, history equals final standings, every profile
  exactly one new wallet + grant; invariant tampering detected, trading halted, resume refused until fixed.

Also verified once in a throwaway copy of the current frontend plus these routes: `tsc`, `next build`,
curl through every route (join, generic failures, origin checks, quote/trade, sign-out/in, cron auth),
HttpOnly session cookie, and no secret or `service_role` string in any client bundle.

## Runbook

```sh
supabase start -x studio,imgproxy,storage-api,realtime,edge-runtime,logflare,vector,supavisor,postgres-meta,mailpit
supabase db reset --local          # apply migrations to the LOCAL stack
cd backend && npm install && npm test
npx tsx scripts/admin.ts           # lists commands: invites, tickers, reset-passwords, check, alerts, season
```
Admin CLI refuses a non-local database unless `--yes` is passed after confirming it is XTAL's.
Remote setup (not done): link only the confirmed XTAL project, `supabase db push`, set Auth
"Allow new users to sign up" off (keep email provider on), set Vercel env vars from `.env.example`.

## Integration status (2026-10-26)

- Frontend wired to this backend on branch `integration/v1` (worktree `../XTAL-integration`);
  see `docs/INTEGRATION.md` there. Awaiting Codex review; nothing merged or committed.
- Migration `20261027035930_snapshot_season_change.sql` (snapshot `change_bps`, `seed_cash`,
  `seed_coins`): **applied to the XTAL project 2026-10-26** via the connector (user-authorized).
  Recorded MD5 equals the local file; local file renamed to the recorded version.
  `verify-remote.sql` 11/11 pass afterwards; advisors unchanged; anon snapshot refused.

- Migration `20261027051932_profile.sql` (`public.get_profile()`, own profile: username, current
  rank/return via `season_standings`, own `leaderboard_history`; read-only, authenticated only):
  **applied to the XTAL project 2026-10-26** via the connector (user-authorized). Recorded MD5
  equals the local file; live function definition identical to local; local file renamed to the
  recorded version. `verify-remote.sql` (now also covers `get_profile`) 11/11 pass; security
  advisors unchanged apart from `get_profile` in the expected SECURITY DEFINER list; anon
  `get_profile` refused; 0 users. Included in `supabase/xtal_schema.sql`. Backend 42/42.

## Live market (market plan of 2026-10-27) — built and tested locally only

User decisions (2026-10-27): keep the server routes (browser never calls Supabase directly);
disclose drift with one general rules line; rotation 24/7; invariant checks hourly; no hidden
random close; build and test locally first (nothing applied remotely, pg_cron not enabled remotely).

Migrations (local only, **not applied to the XTAL project**, not in `xtal_schema.sql`):
- `20261028003641_live_market.sql`:
  - **Units:** cash in hundredths of XT (start 50.00 XT); coins in millionths, so per-ticker start
    prices work. `price_e8 / 10^4` = XT per coin.
  - **Config:** `ROTATION_TICK_BPS` 20 (CHECK 0–40), `ROTATION_BAND_BPS` 2000, `ROTATION_ENABLED`,
    `TRADE_MIN_INTERVAL_MS` 2000, `POOL_SEED_CASH` 37500 (reused unless changed; `POOL_SEED_COINS` removed).
  - **Tickers:** `start_price` per ticker. A season needs 2–10 approved tickers; with none staged,
    the reset reuses last season's.
  - **Rotation:** `rotation_tick` moves cash only, within the band, with a non-blocking lock and two
    zero-sum `rotation` ledger rows. It asserts conservation.
  - **Market data:** a pool trigger bumps a commit-ordered market version and writes price ticks.
    At the reset, ticks become hourly candles.
  - **Other:** leaderboard cache refreshed every minute; `season_clock` runs the reset if due, then
    invariants. `execute_trade` gains `p_min_out` (`SLIPPAGE`) and the rate limit (`RATE_LIMITED`).
    New reads `get_market`, `get_ticks`, `get_candles`.
- `20261028003706_market_jobs.sql`:
  - Creates the `pg_cron` extension.
  - `run_job` records heartbeats, alerts at most hourly, and halts trading if the season clock fails.
  - `admin_schedule_jobs(on/off)` controls rotation and leaderboard each minute, season clock at :01,
    invariants at :31, and cleanup daily. Installing schedules nothing.
  - `admin_status` shows late jobs (rotation/leaderboard > 5 min, clock/invariants > 2 h).

Differences from the plan text, and why:
- **Where the poll runs:** through `/api/xtal/market` and `/ticks` (user's choice), not browser to
  Supabase.
- **Leaderboard cache:** feeds the Leaderboard only. Snapshot and profile ranks stay live, so they can
  differ from the board for up to a minute.
- **Statement timeouts:** set in each cron command. API roles rely on Supabase's default role
  timeouts; this migration doesn't change roles.
- **Ticker count:** 2–10 allowed (the plan ships 4 and suggests 5 at 100 players).
- **Vercel cron:** the `vercel.json` nightly invariant check and the Vercel reset route remain but
  are superseded by pg_cron once it is turned on.

Tests: backend **58/58** (adds `market.test.ts`):
- 100,000 rotation ticks mixed with trades, invariants after every 1,000, band and floor held,
  pairs sum to zero;
- the 0.40% cap enforced; halt and kill switch stop rotation; overlapping runs and a running reset
  are skipped;
- seeded reproducibility; 20 concurrent traders during rotation with no deadlock;
- players can't run jobs or read rotation state; `get_market`/`get_ticks` behaviour; `SLIPPAGE` and
  `RATE_LIMITED`;
- start-price seeding, and a reset that writes candles, clears ticks, reuses tickers and refreshes
  the cache; job failure halting; next Sunday 6 PM across DST; pg_cron scheduling.

`parity.test.ts` checks `lib/economy.ts` against the SQL on 10,000 random inputs per function.

Admin CLI:
- `tickers add SYM "Name" 23.45` takes a start price.
- `season start-first` defaults to the next Sunday 6 PM Los Angeles.
- `market status | tick BPS | rotation on|off | seed XT | seed --suggest`.
- `jobs on|off`.
- `export-trades [--season ID]` writes the timestamp CSV to `admin-output/`.

Remote steps when approved: apply both migrations, run `verify-remote.sql` (now 19 tables,
12 config keys, new player functions), set tickers and seed, then `jobs on`.

## Blockers

- **Supabase project: confirmed by the user on 2026-10-26** as the dedicated XTAL project — the only
  project in org "XTAL" (free plan), ref `nabjcpynsvmafijknawd`, Postgres 17.11. Read-only inspection:
  no migrations, no tables, no auth users, no triggers on `auth.users`; one Supabase default function
  `public.rls_auto_enable`.
- **Applied 2026-10-26 (user-authorized)** via the verified XTAL Supabase connector: the five
  migrations, recorded as versions 20261027030055 … 20261027030319. MD5 of each recorded migration
  equals the local file; local files were renamed to those versions so `supabase db push` treats
  them as applied. `verify-remote.sql`: 11/11 pass. Security advisors: only expected findings
  (RLS-without-policy on deny-all tables; the six player RPCs are intentionally SECURITY DEFINER).
  Performance advisors: info only. No seasons, tickers, codes or users exist.
- **Open action (dashboard):** Authentication → "Allow new users to sign up" is still ON (an anon
  sign-up probe got "database error saving new user": the join trigger rejected it; no user created).
  Turn it OFF; keep the Email provider ON. Update: the user reports turning it off and saving;
  15 further probes over ~3 minutes still reached the trigger (HTTP 500), not Auth's
  `signup_disabled` refusal. The setting is not yet effective server-side. Zero users exist; the
  trigger remains the enforcing control.
- **Supabase CLI login is NOT the XTAL account** (it sees a different org with two other projects).
  Do not `supabase link` with it and do not log it out. Apply with `supabase db push --db-url` using
  the XTAL database URL from the XTAL dashboard, or via the verified XTAL MCP connection.
  Post-apply check: `backend/scripts/verify-remote.sql` (read-only; 11 checks, all pass locally).
- **Commits withheld.** The configured Git identity is a GitHub noreply handle that may derive from a
  real name. Per the identity rules, changes are left uncommitted pending confirmation.
- **Vercel**: account has no team or project; GitHub has no XTAL repo. Deployment not prepared remotely.
