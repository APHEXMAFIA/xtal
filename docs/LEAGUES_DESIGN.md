# Leagues (Part B): implementation blueprint

Status: design for review, 4 Nov 2026. Nothing here has been applied anywhere. Source of truth for every rule below:
the owner decisions recorded on 4 Nov 2026 (POOL SEED, LC OPENS MONDAY WITH A COUNTDOWN, CODES ARE LEAGUE-BOUND,
GENERATE CODES IN ADMIN, school hours per league, owner identity never in LC) and the Part B plan. Where a later owner
correction contradicts the earlier plan, the correction wins (section 14 lists every such case).

Paths are relative to the repository root. `M/` means `supabase/migrations/`. A citation `file:line` points at the
current (last) definition, reconstructed by following `create or replace` order, the `public.X` to
`xtal_private.launch_inner_X` move in `M/20261030155342_ordered_launch_queue.sql:84-110`, and every
`pg_get_functiondef(...)` text patch. Do not use `supabase/xtal_schema.sql` (stale, first 5 migrations only).

## 0. Fixed facts and names used everywhere

| Thing | Value |
|---|---|
| Leagues | `home` (id 1, "Lynden") and `lc` (id 2, "LC"). `leagues.id` is int4: it is the second key of `pg_advisory_xact_lock(int4, int4)` |
| Pool seed | global `public.config` `POOL_SEED_CASH` (150000 = 1,500 XT per pool) for every league. No per-league seed math |
| Shared | code, Auth, usernames (global, `username@xtal.local`), one weekly ticker list, the Sunday 18:00 America/Los_Angeles clock, `engine_config` tunables, game rules in `public.config` |
| Not shared | seasons, pools, wallets, holdings, ledger rows, ticks, candles, standings, engine secret/baseline/catch-up/version, halts, pause, school hours, banners/notices, invite codes |
| Split boundary | Sun 8 Nov 2026 18:00 PST = `2026-11-09 02:00:00+00` |
| LC opening | Mon 9 Nov 2026 07:00 PST = `2026-11-09 15:00:00+00` (`leagues.opens_at`, set by the runbook after M8, 12.1 step 3; changeable) |
| LC before activation | inserted by M1 as `status = 'paused'`, `opens_at = null`: no reset ever opens it until the runbook activates it, which the database refuses before M8 (section 1, point 5) |
| LC first season | created PENDING at the split reset: starts `2026-11-09 15:00:00+00`, ends `2026-11-16 02:00:00+00`, number 1 |
| Home next season | Season 2, starts at the reset (18:01), ends `2026-11-16 02:00:00+00` |
| Existing seasons | every existing season (id 1 beta, id 2 Season 1: the shared pre-league market) belongs to `home` |
| Moved player | `<moved player>`: one home player, home to lc at the split. Everyone else (the owner's account included) stays home. The username is in the owner's private notes only; it is typed at run time and never written into the repository |
| Lock classes (int4) | season `730542101`, engine `730542103`, leaderboard `730542104`, week `730542105` (key 2 = league id; week uses 0) |
| New error codes | `LEAGUE_PAUSED` (raise_code, SQLSTATE XT400); `LEAGUE_MISMATCH` (XT422, internal, never reaches a client) |

Every migration follows the existing pattern (`M/20261104074109_perf_standings_profile.sql:11-26`):
`begin; select set_config('lock_timeout','3s',true);` an md5 preflight of `md5(prosrc)` for every function the file
replaces or drops, data preflights, the change, a postflight (`check_invariants` clean for every league, plus the
scans listed per file), `notify pgrst, 'reload schema'; commit;`. Every replaced function is written out in full (no
anchor patches), so a later file never depends on text inside an earlier one.

Pins: Mn's values are computed on a database built through M(n-1) (M1's through `20261104074109`), because M2..M8
replace functions that M1..M(n-1) created or rewrote (for example M8 replaces M1's six lock wrappers). They are
recorded literally in the file. Preconditions of M1: tonight's release and Part A (`20261104074109`:
`season_standings`, `launch_inner_get_profile`, both rewritten in M4) applied and verified on production. Before each
file, a read-only check runs against production: `supabase/preflight/leagues_<n>_check.sql` returns one JSON report
(every pin of Mn with its live `md5(prosrc)`, Mn's data preflights, `check_invariants()`, the Los Angeles time), the
same shape as the read-only check run before the 4 Nov release. A non-empty mismatch list stops the rollout.

## 1. Migration files, apply order, and why

All files are applied mid-week, at night (after 21:05 Los Angeles, not within 5 minutes of `:01` or `:31`, not on
Sunday 17:00-19:00), before Sunday 8 Nov 17:00 PST. The app deploy goes between M7 and M8; M8 goes no earlier than a
full day after the deploy (point 7). `docs/ENGINE_OPS.md`'s school-hours section (7.3) ships in the same change as
M1 and is live the night M1 is applied, because from M1 on the closure reads `public.leagues`. If the rollout stops
after any file, the site keeps working across a Sunday reset (point 6).

| # | File | Contains (Part B step) |
|---|---|---|
| M1 | `20261105060000_leagues_1_schema.sql` | B1. `leagues` (LC inserted `paused`, `opens_at` null), `weeks`, `league_moves`; every `league_id` column (all `DEFAULT 1` for now, `notices`/`announcements` included), backfills, `seasons.week_id` (nullable until M5), composite keys and FKs (`NOT VALID` then `VALIDATE`), re-keyed PK/UNIQUE indexes, per-league `market_state` columns, triggers (row league = player league, profile league immutable, invite prefix, transitional holdings fill, transitional season/ticker week fill, per-league season numbers). Lock wrapper functions (phase 1 = still the old global keys). `public.current_league_id()`. School-hours settings copied to `leagues`; the four school-hours functions get `(p_league, ...)` forms plus league-1 compat forms; `admin_set_school_hours` (7.3) |
| M2 | `20261105060100_leagues_2_engine.sql` | B4. Engine, price ticks and pool helpers take `p_league`: `on_pool_change`, `advance_market(int,bool)`, `engine_step/catchup/apply/touch_ema/round_targets/swing_targets`, `engine_override_mult`, `engine_day_events`, `engine_event_target_factors`, `engine_event_flags(int,bigint)`, `engine_regime(int)`, `price_band_check(int,bigint)`, `engine_log_error(text,text,int)`. League-1 compat wrappers for the old signatures that M3/M4 callers still use |
| M3 | `20261105060200_leagues_3_trade.sql` | B3. `launch_inner_execute_trade`, `launch_inner_quote_trade`, `claim_comeback`, `get_comeback`, `player_net_worth`, `execute_trade_once`, `resolve_trade_request`: league from the caller's profile, per-league halt and `LEAGUE_PAUSED`, league-keyed pool locks and writes. `admin_set_ticker_approved` (every league's season lock), in the same file because the trade stops taking the ticker row FOR SHARE here |
| M4 | `20261105060300_leagues_4_reads.sql` | B2. RLS predicates; `market_access_allowed`, `launch_season_ready(int)`, `market_season(int)`, `refresh_leaderboard(int)`, `season_standings`, `suggested_poll_ms(int,bigint)`; every `launch_inner_get_*` read; `get_chart/get_ticks/get_candles` wrappers; `get_cash_leaderboard`; `launch_queue_status`; new `get_league()`, `get_site_status()`; `server_site_status/paused` |
| M5 | `20261105060400_leagues_5_seasons.sql` | B5. Global `ensure_week`, `open_league_season`, `league_reset`, `apply_league_moves`, `season_clock()` (fallback) and `season_clock_run()` (procedure), `invariants_run()` (procedure), `check_invariants(int)` (+ all-league aggregate), `run_invariant_check(int)` (+ loop), halts (`admin_set_league_halted`, global `admin_set_trading_halted`), `admin_start_first_season(int,timestamptz)`, `admin_engine_set(int,bool)` + `admin_engine_set_global(bool)`, `admin_status`, `run_job`, `admin_schedule_jobs`, `server_weekly_reset`, `server_invariant_check`, `grant_wallet`; compat wrappers `admin_engine_set(boolean)` (= global switch) and `admin_start_first_season(timestamptz)` (= home) until M8; `seasons.week_id` NOT NULL and the transitional week fill triggers dropped; drops `weekly_reset`, `open_season`, `admit_launch_batch`, `launch_market_baseline` |
| M6 | `20261105060500_leagues_6_join_social.sql` | B6. `on_auth_user_created` (league from the code), `admin_create_invites`, social (`social_available(uuid,int)`, `social_overview`, `find_player`, `friend_action`, `social_fresh_ranks(int)`), notices/banner (`live_banner(int)`, `player_notices`, `mark_notices_read`, `losi_event_notice(int)`; null-league rows backfilled to home and the `notices`/`announcements` defaults dropped with the old writers), staff functions with explicit `p_league_id` (moderator: home only; plus old-signature compat wrappers = home until M9), `operator_inspect`, glides, `engine_target_override` re-key, `admin_invite_report`, `admin_trade_overlap` (old signatures kept as home wrappers until M8) |
| M7 | `20261105060600_leagues_7_summary_pause.sql` | B7. `get_league_summary()`, `admin_set_league_status` (pause/resume/archive, baseline to now; refuses to activate a never-opened league before M8), `admin_set_league_opens_at`, `admin_plan_league_move` (target must be active) |
| (deploy) | app + `backend/scripts/admin.ts` | section 11; `lib/server/operator.ts` starts calling the `p_league_id` staff signatures |
| M8 | `20261105060700_leagues_8_cleanup.sql` | Point of no return (point 7). Lock wrappers switch to the two-arg per-league keys; old zero-arg key functions dropped; every compat overload dropped except the zero-league staff wrappers and `operator_inspect(text,integer)`; every `DEFAULT 1` dropped (`invite_codes` and `profiles` included); `holdings.season_id` NOT NULL; transitional holdings trigger dropped; `market_state.id` and `tickers.season_id` dropped; `price_ticks` PK swapped; superseded indexes and `SCHOOL_*` config keys removed. Postflight scans (section 3.9) |
| (runbook) | no migration | After M8's postflight: LC's `opens_at` set and LC activated (12.1, step 3) |
| B8 | no migration | The split is data: `admin.ts league move --user <moved player> --to lc --at 2026-11-09T02:00:00Z` plans it (12.1, step 5; refused unless LC is active). The Sunday season clock applies it. Usernames never go into the repository |
| M9 | `20261116xxxxxx_leagues_9_staff_wrappers.sql` (after LC's first week) | Drops the zero-league staff wrappers and `operator_inspect(text,integer)` once no deployed build calls them (a Vercel rollback of the deploy must keep the owner panel working until then) |

Why this split (it differs from the B1..B7 order in the plan, on purpose):

1. **Two-arg and one-arg advisory locks never conflict** (different key spaces). If M3 took a per-league lock while
   the not-yet-rewritten reset still took the old global key, a trade could run during a reset. So no rewritten
   function calls `pg_advisory_*` directly: M1 adds wrapper functions (`lock_season(int,bool)`, ...) whose phase-1
   bodies take the OLD global keys. Old and new code then share one lock until M8 switches only the wrapper bodies,
   atomically, after every caller is a wrapper caller.
2. **Engine before trades before reads** (M2, M3, M4) because each layer calls the previous one; compat wrappers
   (`advance_market(boolean)` = `advance_market(1, p_wait)`, etc.) keep every not-yet-rewritten caller working, and
   M8 drops them. Every function is rewritten exactly once.
3. **No second league's rows exist before the split.** The LC `leagues` row exists from M1, inserted `paused` with
   `opens_at` null, so every `league_reset(2)` returns `LEAGUE_PAUSED` and LC gets no `market_state` row, season or
   pools. After activation (point 5) the first-season rule (section 6) still refuses LC before the week ending after
   `opens_at`. So every unkeyed old read, `where true` update or `where id` update stays correct until it is
   rewritten, and no old scalar `status = 'open'` subquery (3.7) ever sees two open seasons.
4. **Defaults stay until the last writer that omits the column is replaced**, then M8 drops them all, so a missed
   writer fails loudly instead of silently writing home rows. `notices.league_id` and `announcements.league_id` also
   get `DEFAULT 1` in M1 (after the backfill), so a banner, broadcast or glide announcement sent from the deployed
   panel between M1 and M6 is a home row, never a null (every-league) one; M6 drops those two defaults together with
   the old writers.
5. **The split is gated in the database, not only in the runbook.** LC can open only after
   `admin_set_league_opens_at(2, ...)` and then `admin_set_league_status(2, 'active')`, which refuses with
   `LEAGUES_NOT_READY` while any `league_id` column still has a default or `lock_season` still takes the one-arg key,
   i.e. before M8, and with `OPENS_AT_REQUIRED` while `opens_at` is null (7.1). The move can only be planned into an
   active league (`admin_plan_league_move`, 3.6), so it cannot exist before M8 either. If M8 slips past Sunday 17:00,
   nothing opens LC and nobody moves; home resets as usual and the split waits for the next Sunday.
6. **Safe to stop after any file.** Each Mk alone, with the files before it and none after, must survive a Sunday
   reset run by the cron command of that moment: home resets normally, `TRADING_HALTED` stays 0, LC stays closed.
   The mechanisms: M1 keeps `seasons.week_id` nullable and fills it (and `tickers.week_id`) by transitional triggers
   while the old `open_season` is live (2.4), and M5 sets NOT NULL only after replacing every season writer; LC is
   paused (point 3); every function M5..M7 drops that an operator procedure or the not-yet-updated `admin.ts` calls
   stays as a home or global compat wrapper until M8 (3.8). Test 14 (section 13) runs a week boundary after each Mk.
7. **M8 is the point of no return.** It drops `market_state.id`, `tickers.season_id`, the `SCHOOL_*` config rows and
   the compat overloads, so it has no down file. M1..M7 each ship with a generated, md5-pinned down file valid until
   LC's first season (12.4). Apply M8 only after the deployed app has run on M1..M7 for a full day. The zero-league
   staff wrappers and `operator_inspect(text,integer)` survive M8 (dropped in M9), so a Vercel rollback of the deploy
   still has a working owner panel.

How each file keeps today's behavior (one league `home`, everything = home) until the Sunday reset:

| File | Why behavior is identical mid-week |
|---|---|
| M1 | Additive columns default to 1 = home; every PK/UNIQUE that gains `league_id` keeps the same uniqueness for one league; old ON CONFLICT targets `(user_id, ticker_id)` (holdings) and `(user_id, season_id)` (wallets) are untouched; `market_state` keeps its `id` column so `where id` (`M/20261028003641_live_market.sql:143`) still hits the one row; old non-unique indexes are kept so old queries keep their plans; the old `open_season` (`M/20261029060000_engine_api_safe_updates.sql:158`, inserts seasons without `week_id`) still works because `week_id` is nullable and the transitional triggers fill it and the frozen tickers' `week_id`; LC is paused, so no reset opens it; the school-hours compat functions read league 1's columns, copied from `public.config` in the same transaction; the old patched `engine_day_events` still reads `cfg('SCHOOL_CLOSE_END_MIN')`, which stays until M8 with the same value. Rule from M1 on: change school hours only with `admin_set_school_hours` (7.3), never in `public.config`. One visible difference: the old `admin.ts invites` fails a batch with `INVITE_PREFIX` when a random code starts with `LC` (about 1 batch in 10 of 100 codes; loud, rolled back, re-run) |
| M2 | Every engine function computes exactly what it did for league 1: same draws (`rand_u` keyed by season, unchanged), same predicates plus `league_id = 1`. `advance_market(boolean)` compat = league 1. New per-league flags default to "on" (`market_state.engine_enabled = true`, `halted = false`); the global `engine_config.engine_enabled` is still read. The new start-step rule (section 4) never triggers for a season that started days ago |
| M3 | Trades/claims read the same rows; `LEAGUE_PAUSED` cannot fire (home is active); the halted check is `TRADING_HALTED or market_state.halted`, and nothing sets `halted` until M5. Receipts keep their exact shape. An unapprove still waits for in-flight trades: `admin_set_ticker_approved` now takes the season lock exclusively (phase 1: the one global key) instead of relying on the trade's FOR SHARE of the ticker row; `admin_set_trading_halted` already takes that key today (`M/20261027030302_seasons_invariants.sql:232`) |
| M4 | RLS adds `league_id = current_league_id()`, true for every home row and every home player. Reads add `league_id = 1` filters on data that is all league 1. `server_site_status` for anonymous visitors: closed when every non-archived league that has a market (`market_state` row) is closed, i.e. exactly home's closure until LC's first season exists |
| M5 | The cron command is unchanged (`run_job('season_clock')`, now the fallback loop). With one active league the loop runs one `league_reset(1)`, which does what `weekly_reset` did (`M/20261028210000_accounts_and_polling.sql:124`): same history, candles, tick deletion, same `next_season_end` boundary (the week's), same ticker freeze rule (staged approved, else copy last week's), same `POOL_SEED_CASH`, same grants. LC returns `LEAGUE_PAUSED` (before activation) or `OPENS_LATER` (after). The `admin.ts` commands of today keep working through the compat wrappers (`engine on/off` = global switch, `season start-first` = home). One intended difference: an invariant violation now halts the failing league (`market_state.halted`, cards show "Trading halted", trades get `TRADING_HALTED`) instead of setting the global `TRADING_HALTED` that also showed the site-wide "XTAL is paused" screen |
| M6 | Every code is a home code and every profile is home, so join, friends, notices and staff calls see the same rows. The removed beta branch of the join trigger already rejects everything (`M/20261030220438_temporary_beta_access.sql:213`). Old staff signatures remain as home wrappers (until M9); old `admin_invite_report(text)` and `admin_trade_overlap(bigint,integer)` remain as home wrappers and the `invite_codes`/`profiles` defaults stay (until M8), so today's `admin.ts invites`, `invites-report` and `players overlap --season N` keep working |
| M7 | New functions only; nobody pauses until the owner does |
| M8 | Semantics-free: removes scaffolding. The lock switch changes key spaces only (section 4.3 covers the switch window). Irreversible (no down file): applied a full day after the deploy, when the new `admin.ts` is the one in use and no compat overload it drops has a caller left |

## 2. Exact DDL

### 2.1 New tables (M1)

```sql
create table public.leagues (
  id integer primary key check (id between 1 and 32767),
  slug text not null unique check (slug ~ '^[a-z][a-z0-9_]{1,15}$'),
  display_name text not null check (char_length(display_name) between 1 and 32 and display_name !~ '[[:cntrl:]]'),
  color text not null check (color ~ '^#[0-9a-f]{6}$'),
  status text not null default 'active' check (status in ('active', 'paused', 'archived')),
  status_changed_at timestamptz not null default now(),
  opens_at timestamptz,        -- first season never starts before this; countdown until then
  resume_at timestamptz,       -- set by resume mode 'next_reset': reactivated by the first week that starts after it
  code_prefix text check (code_prefix ~ '^[A-HJ-NP-Z2-9]{2}$'),   -- invite codes of this league start with it
  school_hours_enabled boolean not null default false,
  school_close_start_min smallint not null default 465 check (school_close_start_min between 0 and 1439),
  school_close_end_min smallint not null default 855 check (school_close_end_min between 1 and 1440),
  school_days smallint not null default 31 check (school_days between 0 and 127),  -- Mon 1 .. Sun 64
  created_at timestamptz not null default now(),
  constraint leagues_school_window check (school_close_start_min < school_close_end_min),
  constraint leagues_resume_paused check (resume_at is null or status = 'paused')
);
alter table public.leagues enable row level security;
revoke all on public.leagues from public, anon, authenticated, service_role;
insert into public.leagues (id, slug, display_name, color, status, opens_at, code_prefix,
                            school_hours_enabled, school_close_start_min, school_close_end_min, school_days)
select 1, 'home', 'Lynden', '#2563eb', 'active', null, null,
       coalesce((select value from public.config where key = 'SCHOOL_HOURS_ENABLED'), 0) = 1,
       coalesce((select value from public.config where key = 'SCHOOL_CLOSE_START_MIN'), 465),
       coalesce((select value from public.config where key = 'SCHOOL_CLOSE_END_MIN'), 855),
       coalesce((select value from public.config where key = 'SCHOOL_DAYS'), 31)
union all
-- LC starts paused with no opening time: no reset opens it, whatever is or is not applied after M1. The runbook sets
-- opens_at and activates it after M8 (12.1, step 3); activation is refused before M8 (7.1).
select 2, 'lc', 'LC', '#16a34a', 'paused', null, 'LC', false, 465, 855, 31;

-- The one clock and the one ticker list. A week is frozen once, globally, by ensure_week (section 6).
create table public.weeks (
  id bigint generated always as identity primary key,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  frozen_at timestamptz not null default now(),
  constraint weeks_window check (ends_at > starts_at),
  constraint weeks_ends_unique unique (ends_at)
);
alter table public.weeks enable row level security;
revoke all on public.weeks from public, anon, authenticated, service_role;
-- Backfill: one week per existing season (preflight: season ends_at values are distinct).
insert into public.weeks (starts_at, ends_at, frozen_at)
  select starts_at, ends_at, starts_at from public.seasons order by id;

-- Planned league moves: the split, and (owner decision only) a move back at a later week boundary. At most one
-- pending move per player; applied and cancelled rows stay as history (nothing is ever deleted).
create table xtal_private.league_moves (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles (user_id),
  from_league integer not null references public.leagues (id),
  to_league integer not null references public.leagues (id),
  effective_at timestamptz not null,       -- a week boundary; applied by the first season clock run at or after it
  applied_at timestamptz,
  cancelled_at timestamptz,
  created_at timestamptz not null default now(),
  check (from_league <> to_league),
  check (applied_at is null or cancelled_at is null)
);
create unique index league_moves_one_pending on xtal_private.league_moves (user_id)
  where applied_at is null and cancelled_at is null;
alter table xtal_private.league_moves enable row level security;
revoke all on xtal_private.league_moves from public, anon, authenticated, service_role;
```

### 2.2 League columns, backfills, keys (M1)

Every `league_id` is `integer not null default 1` unless noted, added with `ADD COLUMN ... DEFAULT 1` (a constant
default is metadata-only on Postgres 17: no row is rewritten, so the ledger's append-only trigger
`M/20261027030055_schema.sql:163-166` never fires). M8 drops every default. Composite FKs are added `NOT VALID`, then
`VALIDATE CONSTRAINT` in the same transaction. A single-column FK that a composite FK implies is dropped after the
composite validates (same guarantee, one check per insert instead of two).

```sql
-- profiles (M/20261027030055_schema.sql:43). No composite FK targets profiles: moving a player must not drag his
-- home history with him (decision 9). Immutability is a trigger (2.4).
alter table public.profiles add column league_id integer not null default 1 references public.leagues (id);
create index profiles_league on public.profiles (league_id);

-- invite_codes (schema.sql:52, +accounts_and_polling.sql:15-18). All existing codes (used and unused) are home.
alter table public.invite_codes add column league_id integer not null default 1 references public.leagues (id);
create index invite_codes_league_batch on public.invite_codes (league_id, batch);

-- seasons (schema.sql:64, number: season_display_number.sql:5-10)
alter table public.seasons add column league_id integer not null default 1 references public.leagues (id),
                           add column week_id bigint references public.weeks (id);
update public.seasons s set week_id = w.id from public.weeks w where w.ends_at = s.ends_at;
-- week_id stays NULLABLE until M5: the old open_season (live until M5 drops it) inserts seasons without it, and a
-- NOT NULL here would make any reset run between M1 and M5 fail with 23502, which season_clock does not catch
-- (it catches XT409 only), so run_job would set the global TRADING_HALTED. The transitional trigger
-- seasons_fill_week (2.4) fills it meanwhile. M5: preflight "no season with week_id null", then
-- alter table public.seasons alter column week_id set not null; and drop the transitional week triggers.
alter table public.seasons add constraint seasons_league_id_id unique (league_id, id),
                           add constraint seasons_league_week unique (league_id, week_id);
drop index public.seasons_one_open;                                                  -- schema.sql:73
create unique index seasons_one_open on public.seasons (league_id) where status = 'open';
drop index public.seasons_number_unique;                                             -- season_display_number.sql:8
create unique index seasons_number_unique on public.seasons (league_id, number) where number is not null;

-- tickers (schema.sql:76): global, no league_id. week_id replaces season_id (season_id dropped in M8).
alter table public.tickers add column week_id bigint references public.weeks (id);
update public.tickers t set week_id = s.week_id from public.seasons s where s.id = t.season_id;
create unique index tickers_symbol_per_week on public.tickers (week_id, symbol) where week_id is not null;
-- M5: drop index public.tickers_symbol_staged; create unique index tickers_symbol_staged on public.tickers (symbol) where week_id is null;
-- M8: tickers.season_id dropped (with tickers_symbol_per_season, schema.sql:86, and tickers_season_id_fkey).

-- pools (schema.sql:90-99; engine columns engine_v2.sql:73-89; paused_until sell_cooldown_price_band.sql:13)
alter table public.pools add column league_id integer not null default 1;
alter table public.pools drop constraint pools_pkey, add constraint pools_pkey primary key (league_id, ticker_id);
alter table public.pools add constraint pools_league_season_ticker unique (league_id, season_id, ticker_id);
alter table public.pools add constraint pools_season_fk foreign key (league_id, season_id)
  references public.seasons (league_id, id) not valid;
alter table public.pools validate constraint pools_season_fk;
alter table public.pools drop constraint pools_season_id_fkey;
-- pools_season (season_id) kept until M8; the new unique covers (league_id, season_id).

-- wallets (schema.sql:104-111). PK (user_id, season_id) stays: grant_wallet's ON CONFLICT target.
alter table public.wallets add column league_id integer not null default 1;
alter table public.wallets add constraint wallets_league_user_season unique (league_id, user_id, season_id);
alter table public.wallets add constraint wallets_season_fk foreign key (league_id, season_id)
  references public.seasons (league_id, id) not valid;
alter table public.wallets validate constraint wallets_season_fk;
alter table public.wallets drop constraint wallets_season_id_fkey;

-- holdings (schema.sql:113-119). PK (user_id, ticker_id) stays: the trade upsert's ON CONFLICT target.
alter table public.holdings add column league_id integer not null default 1,
                            add column season_id bigint;               -- NOT NULL in M8
update public.holdings h set season_id = p.season_id from public.pools p
 where p.league_id = h.league_id and p.ticker_id = h.ticker_id;        -- preflight: every holding has a pool
alter table public.holdings add constraint holdings_pool_fk foreign key (league_id, season_id, ticker_id)
  references public.pools (league_id, season_id, ticker_id) not valid;
alter table public.holdings add constraint holdings_wallet_fk foreign key (league_id, user_id, season_id)
  references public.wallets (league_id, user_id, season_id) not valid;   -- preflight: every holding has its wallet
alter table public.holdings validate constraint holdings_pool_fk;
alter table public.holdings validate constraint holdings_wallet_fk;
create index holdings_league_ticker on public.holdings (league_id, ticker_id);   -- replaces holdings_ticker in M8
-- holdings_ticker_id_fkey dropped in M8 (implied by holdings_pool_fk once season_id is NOT NULL)

-- ledger (schema.sql:127-155; step_no/jump_idx engine_v2.sql:121-123; type/shape comeback_floor.sql:42-60)
alter table public.ledger add column league_id integer not null default 1;   -- metadata only, no UPDATE
alter table public.ledger add constraint ledger_season_fk foreign key (league_id, season_id)
  references public.seasons (league_id, id) not valid;
alter table public.ledger add constraint ledger_pool_fk foreign key (league_id, ticker_id)
  references public.pools (league_id, ticker_id) not valid;   -- MATCH SIMPLE: grant/comeback rows (no ticker) skip
alter table public.ledger validate constraint ledger_season_fk;
alter table public.ledger validate constraint ledger_pool_fk;
alter table public.ledger drop constraint ledger_season_id_fkey, drop constraint ledger_ticker_id_fkey;
drop index public.ledger_one_grant_per_season;                                       -- schema.sql:152
create unique index ledger_one_grant_per_season on public.ledger (league_id, season_id, user_id) where type = 'grant';
drop index public.ledger_one_seed_per_ticker;                                        -- schema.sql:153 (blocks league 2)
create unique index ledger_one_seed_per_ticker on public.ledger (league_id, ticker_id) where type = 'seed';
drop index public.ledger_engine_move;                                                -- engine_v2.sql:144-145
create unique index ledger_engine_move on public.ledger (league_id, season_id, step_no, jump_idx, ticker_id)
  where type in ('engine', 'engine_catchup');
drop index public.ledger_engine_ticker;                                              -- engine_v2.sql:146 (mixes leagues)
create index ledger_engine_ticker on public.ledger (league_id, ticker_id) where type in ('rotation', 'engine', 'engine_catchup');
create index ledger_league_ticker on public.ledger (league_id, ticker_id) where ticker_id is not null;
-- Kept as they are (a season or a user implies one league, so these are already league-precise):
--   ledger_user_season (schema.sql:154), ledger_season (schema.sql:155), ledger_trades_recent (accounts_and_polling.sql:244)

-- leaderboard_history (schema.sql:171-177)
alter table public.leaderboard_history add column league_id integer not null default 1;
alter table public.leaderboard_history drop constraint leaderboard_history_pkey,
  add constraint leaderboard_history_pkey primary key (league_id, season_id, user_id);
alter table public.leaderboard_history add constraint leaderboard_history_season_fk foreign key (league_id, season_id)
  references public.seasons (league_id, id) not valid;
alter table public.leaderboard_history validate constraint leaderboard_history_season_fk;
alter table public.leaderboard_history drop constraint leaderboard_history_season_id_fkey;

-- market_state (live_market.sql:78-83, +engine_v2.sql:91-98): one row per league.
alter table xtal_private.market_state
  add column league_id integer not null default 1 references public.leagues (id),
  add column engine_enabled boolean not null default true,     -- per-league switch; engine_config.engine_enabled stays the global one
  add column halted boolean not null default false,            -- per-league integrity/reset/manual halt
  add column halt_reason text check (halt_reason in ('invariant', 'reset_failed', 'manual')),
  add column halted_at timestamptz,
  add column event_since_step bigint,                          -- per-league event-anchor restart (section 7.4)
  add constraint market_state_halt_reason check (halted = (halt_reason is not null));
alter table xtal_private.market_state drop constraint market_state_pkey,
  add constraint market_state_pkey primary key (league_id);
-- column id (boolean, default true, check(id)) stays until M8 so 'where id' (live_market.sql:143) keeps working.
alter table xtal_private.market_state add constraint market_state_season_fk foreign key (league_id, season_id)
  references public.seasons (league_id, id) not valid;            -- MATCH SIMPLE: season_id null allowed
alter table xtal_private.market_state validate constraint market_state_season_fk;
update xtal_private.market_state set event_since_step = (select swing_event_since_step from xtal_private.engine_config);

-- price_ticks (live_market.sql:86-96; source check engine_v2.sql:148-150; index chart_window.sql:12)
alter table xtal_private.price_ticks add column league_id integer not null default 1;
create unique index price_ticks_league_version on xtal_private.price_ticks (league_id, version);  -- becomes the PK in M8
create index price_ticks_league_ticker on xtal_private.price_ticks (league_id, ticker_id, version);
create index price_ticks_league_ticker_time on xtal_private.price_ticks (league_id, ticker_id, created_at);
alter table xtal_private.price_ticks add constraint price_ticks_pool_fk foreign key (league_id, ticker_id)
  references public.pools (league_id, ticker_id) not valid;
alter table xtal_private.price_ticks validate constraint price_ticks_pool_fk;
alter table xtal_private.price_ticks drop constraint price_ticks_ticker_id_fkey;
-- PK (version) stays until M8 (old get_market reads by version); price_ticks_season (season_id) stays.

-- price_candles (live_market.sql:99-106): PK (ticker_id, hour) would collide at league 2's first reset.
alter table xtal_private.price_candles add column league_id integer not null default 1;
alter table xtal_private.price_candles drop constraint price_candles_pkey,
  add constraint price_candles_pkey primary key (league_id, ticker_id, hour);
alter table xtal_private.price_candles add constraint price_candles_season_fk foreign key (league_id, season_id)
  references public.seasons (league_id, id) not valid;
alter table xtal_private.price_candles validate constraint price_candles_season_fk;
alter table xtal_private.price_candles drop constraint price_candles_season_id_fkey;

-- leaderboard_cache (live_market.sql:109-116)
alter table xtal_private.leaderboard_cache add column league_id integer not null default 1;
alter table xtal_private.leaderboard_cache drop constraint leaderboard_cache_pkey,
  add constraint leaderboard_cache_pkey primary key (league_id, season_id, user_id);
alter table xtal_private.leaderboard_cache add constraint leaderboard_cache_season_fk foreign key (league_id, season_id)
  references public.seasons (league_id, id) not valid;
alter table xtal_private.leaderboard_cache validate constraint leaderboard_cache_season_fk;
alter table xtal_private.leaderboard_cache drop constraint leaderboard_cache_season_id_fkey;

-- engine_secret (engine_v2.sql:100-106): PK season_id stays (season implies league).
alter table xtal_private.engine_secret add column league_id integer not null default 1;
alter table xtal_private.engine_secret add constraint engine_secret_season_fk foreign key (league_id, season_id)
  references public.seasons (league_id, id) not valid;
alter table xtal_private.engine_secret validate constraint engine_secret_season_fk;
alter table xtal_private.engine_secret drop constraint engine_secret_season_id_fkey;

-- engine_round_anchor (engine_retire_event_wrappers.sql:75-84)
alter table xtal_private.engine_round_anchor add column league_id integer not null default 1;
alter table xtal_private.engine_round_anchor drop constraint engine_round_anchor_pkey,
  add constraint engine_round_anchor_pkey primary key (league_id, season_id, round, ticker_id);
alter table xtal_private.engine_round_anchor add constraint engine_round_anchor_season_fk foreign key (league_id, season_id)
  references public.seasons (league_id, id) not valid;
alter table xtal_private.engine_round_anchor validate constraint engine_round_anchor_season_fk;
alter table xtal_private.engine_round_anchor drop constraint engine_round_anchor_season_id_fkey;

-- engine_target_override (engine_target_glide.sql:15-27): column now; PK swap in M6 with admin_engine_glide,
-- whose ON CONFLICT (ticker_id) (engine_target_glide.sql:124) needs the old PK until then.
alter table xtal_private.engine_target_override add column league_id integer not null default 1;
-- M6: drop constraint engine_target_override_pkey, add primary key (league_id, ticker_id),
--     add foreign key (league_id, ticker_id) references public.pools (league_id, ticker_id),
--     add foreign key (league_id, season_id) references public.seasons (league_id, id).

-- comeback_claims (comeback_floor.sql:67-78): also closes the missing user FK.
alter table xtal_private.comeback_claims add column league_id integer not null default 1;
alter table xtal_private.comeback_claims drop constraint comeback_claims_pkey,
  add constraint comeback_claims_pkey primary key (league_id, season_id, user_id, la_day);
alter table xtal_private.comeback_claims add constraint comeback_claims_season_fk foreign key (league_id, season_id)
  references public.seasons (league_id, id) not valid,
  add constraint comeback_claims_user_fk foreign key (user_id) references public.profiles (user_id) not valid;
alter table xtal_private.comeback_claims validate constraint comeback_claims_season_fk;
alter table xtal_private.comeback_claims validate constraint comeback_claims_user_fk;
alter table xtal_private.comeback_claims drop constraint comeback_claims_season_id_fkey;

-- trade_requests (trade_request_identity.sql:26-42): PK (user_id, request_id) stays.
alter table xtal_private.trade_requests add column league_id integer not null default 1 references public.leagues (id);

-- losi_timed_event (losi_one_time_timed_event.sql:20-35): inert history, home.
alter table xtal_private.losi_timed_event add column league_id integer not null default 1 references public.leagues (id);

-- notices / announcements (staff_panels.sql:167-193, +school_hours.sql:139-142): null = every league.
alter table xtal_private.notices add column league_id integer references public.leagues (id);
alter table xtal_private.announcements add column league_id integer references public.leagues (id);
update xtal_private.notices set league_id = 1;          -- the school-hours notice (school_hours.sql:148) and the LOSI notice are home-only
update xtal_private.announcements set league_id = 1;
-- The old writers (staff_set_banner, staff_notify, staff_glide's announcement: staff_panels.sql:308, :339, :399)
-- stay live until M6 and omit the column: until then they must write home rows, never every-league ones.
alter table xtal_private.notices alter column league_id set default 1;
alter table xtal_private.announcements alter column league_id set default 1;
-- M6, in the transaction that replaces those writers: drop both defaults, then
--   update xtal_private.notices set league_id = 1 where league_id is null;
--   update xtal_private.announcements set league_id = 1 where league_id is null;
drop index xtal_private.announcements_one_live;          -- staff_panels.sql:177
create unique index announcements_one_live on xtal_private.announcements (coalesce(league_id, 0)) where cleared_at is null;
create index notices_league_recent on xtal_private.notices (league_id, created_at desc);

-- alerts and engine errors: nullable, null = global
alter table xtal_private.admin_alerts add column league_id integer references public.leagues (id);   -- schema.sql:192
alter table xtal_private.engine_errors add column league_id integer references public.leagues (id);  -- engine_v2.sql:108
-- job_heartbeat (live_market.sql:118) keeps PK job; per-league rows use job names 'reset:<slug>', 'invariants:<slug>'.
```

Untouched on purpose: `presence`, `launch_queue`, `browser_signins`, `join_attempts`, `prism_*`, `beta_accounts`,
the social tables (`friends_and_cash_ranking.sql:12-59`; league is enforced in the functions and by the split
cleanup, profiles being immutable afterwards), `operator_*`/`moderator_*` (Part C), `engine_config` (global
tunables; `engine_enabled` stays as the owner's all-leagues engine switch).

### 2.3 Data preflights (M1, abort on any failure)

```sql
select 1 from public.seasons group by ends_at having count(*) > 1;                         -- must be empty
select 1 from public.seasons where status = 'open' having count(*) > 1;                    -- must be empty
select count(*) from xtal_private.market_state;                                            -- must be 1
select 1 from public.holdings h where not exists (select 1 from public.pools p where p.ticker_id = h.ticker_id);  -- empty
select 1 from public.holdings h join public.pools p on p.ticker_id = h.ticker_id
 where not exists (select 1 from public.wallets w where w.user_id = h.user_id and w.season_id = p.season_id);     -- empty
select 1 from public.ledger l where l.ticker_id is not null
   and not exists (select 1 from public.pools p where p.ticker_id = l.ticker_id);         -- empty
-- reported, not fatal (raise notice): unused home codes that happen to start with 'LC' (section 8)
select count(*) from public.invite_codes where code like 'LC%' and used_by is null and revoked_at is null;
```

### 2.4 Triggers (M1)

```sql
-- New money rows must belong to the player's CURRENT league (wallets, holdings, ledger). History rows of a moved
-- player keep their old league; only new rows are checked. 'row_league_check' sorts after 'holdings_fill_market'.
create function xtal_private.row_league_check() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.league_id is distinct from (select p.league_id from public.profiles p where p.user_id = new.user_id) then
    raise exception 'LEAGUE_MISMATCH' using errcode = 'XT422';
  end if;
  return new;
end $$;
create trigger row_league_check before insert on public.wallets  for each row when (new.user_id is not null) execute function xtal_private.row_league_check();
create trigger row_league_check before insert on public.holdings for each row when (new.user_id is not null) execute function xtal_private.row_league_check();
create trigger row_league_check before insert on public.ledger   for each row when (new.user_id is not null) execute function xtal_private.row_league_check();

-- profiles.league_id never changes, except the one planned move (league_moves) being applied.
create function xtal_private.profile_league_immutable() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.league_id is distinct from old.league_id and not exists (
       select 1 from xtal_private.league_moves m
        where m.user_id = new.user_id and m.from_league = old.league_id and m.to_league = new.league_id
          and m.applied_at is null and m.cancelled_at is null and m.effective_at <= now()) then
    raise exception 'LEAGUE_IMMUTABLE' using errcode = 'XT403';
  end if;
  return new;
end $$;
create trigger profiles_league_immutable before update of league_id on public.profiles
  for each row execute function xtal_private.profile_league_immutable();

-- Invite codes LOOK like their league: a league with a prefix gets only codes with it; others never get one.
-- INSERT only, so redeeming a pre-existing code (an UPDATE of used_by) is never blocked.
create function xtal_private.invite_code_prefix() returns trigger
language plpgsql set search_path = '' as $$
declare v_prefix text := (select code_prefix from public.leagues where id = new.league_id);
begin
  if (v_prefix is not null and left(new.code, 2) <> v_prefix)
     or (v_prefix is null and exists (select 1 from public.leagues l where l.code_prefix = left(new.code, 2))) then
    raise exception 'INVITE_PREFIX' using errcode = 'XT403';
  end if;
  return new;
end $$;
create trigger invite_code_prefix before insert on public.invite_codes for each row execute function xtal_private.invite_code_prefix();

-- Transitional (dropped in M8): the pre-M3 trade inserts holdings without season_id.
create function xtal_private.holdings_fill_market() returns trigger
language plpgsql set search_path = '' as $$
begin
  select p.season_id into new.season_id from public.pools p where p.league_id = new.league_id and p.ticker_id = new.ticker_id;
  return new;
end $$;
create trigger holdings_fill_market before insert on public.holdings for each row when (new.season_id is null)
  execute function xtal_private.holdings_fill_market();

-- Transitional (dropped in M5, which drops the old open_season and admin_start_first_season(timestamptz) body):
-- a season opened by the old open_season (no week_id) gets its week, created on the spot exactly as ensure_week
-- would (starts at the previous week's end); the tickers it freezes (update tickers set season_id = ...) get the
-- week too, so the M3/M4 readers (ticker by week_id, launch_season_ready, tickers RLS) find them.
create function xtal_private.seasons_fill_week() returns trigger
language plpgsql set search_path = '' as $$
begin
  insert into public.weeks (starts_at, ends_at, frozen_at)
    values (least(coalesce((select max(w.ends_at) from public.weeks w where w.ends_at < new.ends_at), new.starts_at),
                  new.starts_at), new.ends_at, now())
    on conflict (ends_at) do nothing;
  select w.id into new.week_id from public.weeks w where w.ends_at = new.ends_at;
  return new;
end $$;
create trigger seasons_fill_week before insert on public.seasons for each row when (new.week_id is null)
  execute function xtal_private.seasons_fill_week();
create function xtal_private.tickers_fill_week() returns trigger
language plpgsql set search_path = '' as $$
begin
  select s.week_id into new.week_id from public.seasons s where s.id = new.season_id;
  return new;
end $$;
create trigger tickers_fill_week before update of season_id on public.tickers for each row
  when (new.season_id is not null and new.week_id is null) execute function xtal_private.tickers_fill_week();

-- Season display numbers per league (replaces season_display_number.sql:15-26): LC starts at Season 1.
create or replace function xtal_private.seasons_assign_number() returns trigger
language plpgsql set search_path to '' as $$
begin
  if new.number is null then
    new.number := coalesce((select max(s.number) from public.seasons s where s.league_id = new.league_id), 0) + 1;
  end if;
  return new;
end $$;
```

### 2.5 New primitives in M1

```sql
create function public.current_league_id() returns integer
language sql stable security definer set search_path = '' as $$
  select p.league_id from public.profiles p where p.user_id = auth.uid()
$$;
revoke all on function public.current_league_id() from public, anon, authenticated, service_role;
grant execute on function public.current_league_id() to authenticated;
-- (API roles have no USAGE on xtal_private, access_hardening.sql:70, so the RLS helper lives in public, like
--  public.market_access_allowed and public.beta_history_visible.)

-- Lock wrappers. Phase 1 (M1..M7): the old global keys, ignoring p_league, so not-yet-rewritten functions that call
-- pg_advisory_*(season_lock_key()) directly still serialize with rewritten ones. Phase 2 (M8): per league.
create function xtal_private.lock_season(p_league integer, p_exclusive boolean) returns void
language plpgsql set search_path = '' as $$
begin
  if p_exclusive then perform pg_advisory_xact_lock(xtal_private.season_lock_key());
  else perform pg_advisory_xact_lock_shared(xtal_private.season_lock_key()); end if;
end $$;
create function xtal_private.try_lock_season(p_league integer) returns boolean       -- shared, non-blocking
language sql set search_path = '' as $$ select pg_try_advisory_xact_lock_shared(xtal_private.season_lock_key()) $$;
create function xtal_private.lock_engine(p_league integer) returns void
language plpgsql set search_path = '' as $$ begin perform pg_advisory_xact_lock(xtal_private.engine_lock_key()); end $$;
create function xtal_private.try_lock_engine(p_league integer) returns boolean
language sql set search_path = '' as $$ select pg_try_advisory_xact_lock(xtal_private.engine_lock_key()) $$;
create function xtal_private.try_lock_leaderboard(p_league integer) returns boolean
language sql set search_path = '' as $$ select pg_try_advisory_xact_lock(xtal_private.leaderboard_lock_key()) $$;
create function xtal_private.lock_week() returns void                                 -- new lock, two-arg from the start
language plpgsql set search_path = '' as $$ begin perform pg_advisory_xact_lock(730542105, 0); end $$;
-- M8 bodies: pg_advisory_xact_lock(730542101, p_league) / pg_advisory_xact_lock_shared(730542101, p_league);
--            pg_try_advisory_xact_lock_shared(730542101, p_league); pg_advisory_xact_lock(730542103, p_league);
--            pg_try_advisory_xact_lock(730542103, p_league); pg_try_advisory_xact_lock(730542104, p_league).

-- League helpers
create function xtal_private.league_of_season(p_season bigint) returns integer
language sql stable set search_path = '' as $$ select league_id from public.seasons where id = p_season $$;
create function xtal_private.player_league(p_uid uuid) returns integer      -- raises NOT_A_PLAYER when there is no profile
language plpgsql stable set search_path = '' as $$
declare v integer;
begin
  select league_id into v from public.profiles where user_id = p_uid;
  if v is null then perform xtal_private.raise_code('NOT_A_PLAYER'); end if;
  return v;
end $$;

-- School hours per league (replace school_hours.sql:45-79). Same arithmetic, settings from public.leagues.
create function xtal_private.market_school_day(p_league integer, p_day date) returns boolean
language sql stable set search_path = '' as $$
  select coalesce(l.school_hours_enabled, false)
     and (l.school_days >> (extract(isodow from p_day)::integer - 1)) & 1 = 1
     and l.school_close_start_min < l.school_close_end_min
    from (select 1) one left join public.leagues l on l.id = p_league
$$;
create function xtal_private.market_closed_at(p_league integer, p_at timestamptz) returns boolean
language sql stable set search_path = '' as $$
  with t as (select (p_at at time zone 'America/Los_Angeles') as la), l as (select * from public.leagues where id = p_league)
  select coalesce(xtal_private.market_school_day(p_league, t.la::date)
     and extract(hour from t.la) * 60 + extract(minute from t.la) >= l.school_close_start_min
     and extract(hour from t.la) * 60 + extract(minute from t.la) <  l.school_close_end_min, false)
    from t left join l on true
$$;
create function xtal_private.market_reopens_at(p_league integer, p_at timestamptz) returns timestamptz
language sql stable set search_path = '' as $$
  select case when xtal_private.market_closed_at(p_league, p_at)
              then ((p_at at time zone 'America/Los_Angeles')::date
                    + make_interval(mins => (select school_close_end_min from public.leagues where id = p_league)::integer))
                   at time zone 'America/Los_Angeles' end
$$;
create function xtal_private.market_closure_end_step(p_league integer, p_at timestamptz, p_step_seconds integer) returns bigint
language sql stable set search_path = '' as $$
  select case when xtal_private.market_school_day(p_league, (p_at at time zone 'America/Los_Angeles')::date)
              then floor(extract(epoch from ((p_at at time zone 'America/Los_Angeles')::date
                         + make_interval(mins => (select school_close_end_min from public.leagues where id = p_league)::integer))
                         at time zone 'America/Los_Angeles') / p_step_seconds)::bigint end
$$;
-- Compat (dropped in M8): the old one-arg forms now read league 1.
create or replace function xtal_private.market_school_day(p_day date) returns boolean
  language sql stable set search_path = '' as $$ select xtal_private.market_school_day(1, p_day) $$;
create or replace function xtal_private.market_closed_at(p_at timestamptz) returns boolean
  language sql stable set search_path = '' as $$ select xtal_private.market_closed_at(1, p_at) $$;
create or replace function xtal_private.market_reopens_at(p_at timestamptz) returns timestamptz
  language sql stable set search_path = '' as $$ select xtal_private.market_reopens_at(1, p_at) $$;
create or replace function xtal_private.market_closure_end_step(p_at timestamptz, p_step_seconds integer) returns bigint
  language sql stable set search_path = '' as $$ select xtal_private.market_closure_end_step(1, p_at, p_step_seconds) $$;
```

Every new function: `revoke all ... from public, anon, authenticated, service_role` (only `current_league_id` is
granted, to `authenticated`).

## 3. Function inventory

Columns: last definition, new signature, what changes, locks (in order), overloads dropped. "L" is the league:
for player functions `L := xtal_private.player_league(auth.uid())` (or `public.current_league_id()` inside SQL);
never a caller argument. Staff, admin, job and server functions take an explicit league only after their role check
(staff: `staff_role()`; admin/job: not granted to any API role; server: `service_role` only).

### 3.1 M2: engine and pool primitives

| Function (last def) | New signature | Change | Locks | Drop |
|---|---|---|---|---|
| `xtal_private.on_pool_change()` trigger fn, `M/20261028003641_live_market.sql:138` (trigger :151) | unchanged | `update market_state set version = version + 1, updated_at = now() where league_id = new.league_id returning version`; raise `NO_MARKET_STATE` if no row; insert `price_ticks (league_id, version, season_id, ticker_id, cash, coins, source)` with `new.league_id` | market_state(L) row (after the pool row, as today) | - |
| `advance_market(boolean)`, `M/20261103180000_engine_retire_event_wrappers.sql:277` + `:332` + `M/20261103210000_school_hours.sql:96-105` | `advance_market(p_league integer, p_wait boolean) returns integer`, `set lock_timeout = '1s'` restated | Section 4.2 body. Fast path reads `market_state where league_id = L`; a paused/archived league returns 0 **without any write**, re-checked after the locks; season `where league_id = L and status = 'open'`; live set from `pools p join tickers t on t.id = p.ticker_id where p.league_id = L and p.season_id = S and t.approved`; pools locked `where league_id = L and ticker_id = any(v_live) order by ticker_id for update`; baseline branch also when `not market_state.engine_enabled`, `market_state.halted`, `market_closed_at(L, now())`; secret `where league_id = L and season_id = S`; market time starts at `greatest(last_step_no, floor(epoch(season.starts_at)/step))`; closure rule with `market_closure_end_step(L, ...)`; every `market_state` update `where league_id = L` | `lock_season(L,false)` → `lock_engine(L)` (try variants when `p_wait = false`) → live pools of L FOR UPDATE ascending → `market_state(L)` FOR UPDATE | old kept as compat `advance_market(p_wait boolean) = advance_market(1, p_wait)` until M8 |
| `engine_step`, `retire.sql:335` | `engine_step(p_league integer, p_season bigint, p_step bigint, p_after_hours boolean, p_secret bytea, p_live bigint[])` | Every pools predicate gets `league_id = p_league` (`:355, :371, :431-435, :440, :447-450, :457`); conservation check `ledger where league_id = p_league and season_id = p_season and step_no = p_step and type = 'engine'`; calls `engine_round_targets(p_league, ...)`, `engine_apply(p_league, ...)` | caller's | old 5-arg |
| `engine_catchup`, `retire.sql:188` | `engine_catchup(p_league integer, p_season bigint, p_step bigint, p_gap bigint, p_secret bytea, p_live bigint[])` | pools by `(league_id, ticker_id)` (`:215, :251-257, :261-263`); `update market_state set last_catchup = ... where league_id = p_league` (`:270-272`, was `where true`) | caller's | old 5-arg |
| `engine_apply`, `M/20261028200000_engine_v2.sql:216` | `engine_apply(p_league integer, p_season bigint, p_step bigint, p_jump_idx smallint, p_kind text, p_tickers bigint[], p_deltas bigint[])` | `update pools ... where league_id = p_league and ticker_id = p_tickers[i]`; `engine_touch_ema(p_league, ...)`; ledger insert carries `league_id` | caller's | old 6-arg |
| `engine_touch_ema(bigint)`, `engine_v2.sql:199` | `engine_touch_ema(p_league integer, p_ticker_id bigint)` | both `pools` references keyed `(league_id, ticker_id)` (was ticker only: hit every league) | caller's pool lock | old kept as compat `= (1, t)` until M8 (pre-M3 trade calls it) |
| `engine_round_targets`, `retire.sql:109` | `engine_round_targets(p_league integer, p_secret bytea, p_season bigint, p_round bigint, p_step bigint, p_live bigint[])` | anchor insert `(league_id, season_id, round, ticker_id, mult)` from `pools where league_id = p_league and ticker_id = any(p_live)`; anchors joined to pools on `(league_id, ticker_id)`; `pre` joins pools on `(league_id, ticker_id)`; calls `engine_swing_targets(p_league, ...)` | caller's (engine lock) | old 5-arg |
| `engine_swing_targets`, `M/20261103030000_engine_target_glide.sql:43` | `engine_swing_targets(p_league integer, p_secret bytea, p_season bigint, p_round bigint, p_live bigint[])` | seed subquery `:62` gets `league_id = p_league` (it would raise "more than one row" with two leagues) | none | old 4-arg |
| `engine_override_mult(bigint,bigint)`, `engine_target_glide.sql:31` | unchanged | join `pools p on p.league_id = o.league_id and p.ticker_id = o.ticker_id` (was ticker only, `:38`) | none | - |
| `engine_day_events`, `M/20261103190000_engine_daytime_events.sql:37` + `school_hours.sql:122-132` + `engine_target_glide.sql:99-105` | unchanged signature | `v_league := league_of_season(p_season)`; school day via `market_school_day(v_league, ...)`; window start uses `leagues.school_close_end_min` of `v_league` instead of `cfg('SCHOOL_CLOSE_END_MIN')` | none | - |
| `engine_event_target_factors`, `retire.sql:87` | unchanged | event-anchor start = `greatest(rs.s0, engine_config.swing_event_since_step, market_state.event_since_step of league_of_season(p_season))` (greatest ignores nulls; identical for home) | none | - |
| `engine_event_flags(bigint)`, `M/20261030020000_engine_moods_events_tempo.sql:308` + `school_hours.sql:133-135` | `engine_event_flags(p_league integer, p_step bigint)` | season of L; secret `(league_id, season_id)`; live pools of L; empty list unless `engine_config.engine_enabled and market_state(L).engine_enabled and not halted and league active and TRADING_HALTED = 0 and not market_closed_at(L, now())` | none | compat `(bigint) = (1, s)` until M8 |
| `engine_regime()`, `engine_v2.sql:446` | `engine_regime(p_league integer)` | `from market_state ms where ms.league_id = p_league` | none | compat `() = (1)` until M8 |
| `engine_log_error(text,text)`, `engine_v2.sql:187` | `engine_log_error(p_where text, p_message text, p_league integer default null)` | insert `league_id`; throttle `where at > now() - 60s and league_id is not distinct from p_league` (one league's errors never hide another's) | none | old 2-arg (dropped first; 2-arg calls resolve to the new one) |
| `price_band_check(bigint)`, `M/20261031000000_sell_cooldown_price_band.sql:25` | `price_band_check(p_league integer, p_ticker bigint)` | pool `where league_id and ticker_id`; reference tick `price_ticks where league_id = p_league and ticker_id = p_ticker`; pause update `where league_id and ticker_id` | caller's pool lock | compat `(bigint) = (1, t)` until M8 |
| unchanged: `rand_u`, `engine_after_hours`, `engine_mood`, `engine_pick`, `engine_la_day`, `engine_swing_round`, `engine_fire_bps` (ledger by season), `sellable_at` (ledger by user+season), `calc_buy/calc_sell`, `evaluate_trade`, `liquidation_value` | | season or user already implies the league | | |

M2 takes `lock table xtal_private.engine_config in access exclusive mode` then `select xtal_private.lock_engine(1)`
before swapping definitions (`retire.sql:43-46` explains the order).

### 3.2 M3: trade path

| Function (last def) | New signature | Change | Locks | Drop |
|---|---|---|---|---|
| `xtal_private.launch_inner_execute_trade(bigint,text,bigint,bigint)`: body `engine_v2.sql:511`, patches `M/20261028210000_accounts_and_polling.sql:220-231`, `M/20261030144700_launch_trade_guard.sql:3-22`, `temporary_beta_access.sql:123-131`, `sell_cooldown_price_band.sql:49-107`, `school_hours.sql:108-113`; wrapper `public.execute_trade` generated at `ordered_launch_queue.sql:84-110` (unchanged) | unchanged | `select league_id into v_league from profiles where user_id = v_uid for share` (the existing FOR SHARE now reads the league); `lock_season(L,false)`; `advance_market(L,true)` (errors logged with L); `leagues(L)` FOR SHARE, `LEAGUE_PAUSED` unless active; season `where league_id = L and status = 'open' for share`; `TRADING_HALTED` (plain read) or `market_state(L).halted` → `TRADING_HALTED`; `market_closed_at(L, now())` → `MARKET_CLOSED`; ticker `where id = p and week_id = season.week_id` (no row lock; approved read plainly); pool `where league_id = L and ticker_id = p and season_id = S for update`; both pool UPDATEs `where league_id = L and ticker_id = p`; holdings upsert inserts `(league_id, season_id, user_id, ticker_id, coins)`, ON CONFLICT `(user_id, ticker_id)` unchanged; ledger insert carries `league_id`; `price_band_check(L, p)`, `engine_touch_ema(L, p)`. Receipt JSON unchanged | section 4.2 trade order | - |
| `launch_inner_quote_trade(bigint,text,bigint)`: `M/20261027030158_economy.sql:231` + `sell_cooldown_price_band.sql` patch | unchanged | no locks (it is `stable`; FOR SHARE is not allowed there); `{ok:false, code:'LEAGUE_PAUSED'}` when `leagues(L).status <> 'active'` (checked first); season of L; `TRADING_HALTED` or `market_state(L).halted`; pool `p.league_id = L and p.season_id = S and p.ticker_id = p` joined to the ticker for `approved`. No new `MARKET_CLOSED` here (today's quote has none; keeps mid-week behavior) | none | - |
| `public.claim_comeback()`, `M/20261103200000_comeback_floor.sql:238` + `school_hours.sql:114-119` | unchanged, `set lock_timeout = '2s'` restated | as trade: league from the profile FOR SHARE; `lock_season(L,false)`; `advance_market(L,true)`; `leagues(L)` FOR SHARE → `LEAGUE_PAUSED`; season of L; halts (global plain read, `market_state(L).halted`); `MARKET_CLOSED` for L; `COMEBACK_FLOOR_CASH` FOR SHARE kept (rare); wallet FOR UPDATE; ledger `comeback` row and `comeback_claims` row carry `league_id` | profile → season(L) → [engine(L) → pools(L) → ms(L)] → leagues(L) → season row → config floor row → wallet | - |
| `public.get_comeback()`, `comeback_floor.sql:207` | unchanged | season of L; `enabled = false` also when the league is not active | none | - |
| `xtal_private.player_net_worth(uuid,bigint)`, `comeback_floor.sql:195` | unchanged | `join pools p on p.league_id = w.league_id and p.ticker_id = h.ticker_id where h.user_id = w.user_id and h.season_id = w.season_id and p.season_id = w.season_id` | none | - |
| `public.execute_trade_once(...)`, `M/20261101120000_trade_request_identity.sql:44` | unchanged | `trade_requests` insert carries `league_id = player_league(v_uid)` | `hashtextextended(uid:request)` (user-scoped, unchanged) then the trade's | - |
| `public.resolve_trade_request(uuid)`, `trade_request_identity.sql:70` | unchanged | abandoned-marker insert carries `league_id` | same | - |
| `xtal_private.admin_set_ticker_approved(bigint,boolean)`, `seasons_invariants.sql:258` | unchanged | unapproving a frozen (week_id not null) ticker is the documented all-leagues action: takes `lock_season(l,true)` for every league ascending first, so it serializes with in-flight trades (from this file on, trades no longer FOR SHARE the ticker row; moved here from M5 so there is no M3..M5 window in which an unapprove can commit under an in-flight buy) | all leagues ascending | - |

### 3.3 M4: player reads, gates, RLS

| Function (last def) | New signature | Change | Drop |
|---|---|---|---|
| `public.market_access_allowed()`, `temporary_beta_access.sql:321` + `M/20261102230415_remove_queue_wait.sql:5-9` | unchanged | `xtal_private.launch_season_ready()` → `xtal_private.launch_season_ready(public.current_league_id())`; nothing else | - |
| `xtal_private.launch_season_ready()`, `M/20261030220113_beta_launch_reset_gate.sql:4` | `launch_season_ready(p_league integer)` | `s.league_id = p_league`; ticker count `tickers t where t.week_id = s.week_id and t.approved`; pool check `pools p where p.league_id = p_league and p.season_id = s.id and p.ticker_id = t.id`; window `s.starts_at <= now() and (s.ends_at > now() or league status <> 'active')` so a paused league's frozen season stays readable | compat `() = (1)` until M8 |
| `xtal_private.market_season()`, `live_market.sql:525` | `market_season(p_league integer)` | latest season of L (`order by (status='open') desc, id desc limit 1` within L); `'halted'` when `TRADING_HALTED <> 0 or market_state(L).halted or leagues(L).status <> 'active'` (no new wire status: `lib/wire-api.ts:95` only accepts open/closed/halted/pending/none) | compat `() = (1)` until M8 |
| `xtal_private.refresh_leaderboard()`, `accounts_and_polling.sql:90` | `refresh_leaderboard(p_league integer)` | season of L; `delete from leaderboard_cache where league_id = p_league` (was `where true`: wiped every league); insert `(league_id, ...)` | compat `() = (1)` until M8 (pre-M5 reset, pre-M6 social) |
| `xtal_private.season_standings(bigint)`, `M/20261104074109_perf_standings_profile.sql:28` (Part A) | unchanged | holdings subquery `join pools p on p.league_id = w.league_id and p.ticker_id = h.ticker_id where h.user_id = w.user_id and h.season_id = w.season_id and h.league_id = w.league_id and p.season_id = w.season_id and h.coins > 0`. Part A's single FEE_BPS read and inline arithmetic are kept verbatim | - |
| `xtal_private.suggested_poll_ms(bigint)`, `accounts_and_polling.sql:248` | unchanged | none needed (ledger by season); kept | - |
| `launch_inner_get_snapshot()`: `live_market.sql:655` + `M/20261030233000_trade_cap_floor.sql:18-25` + `sell_cooldown_price_band.sql` patches; wrapper generated | unchanged | L from the profile; season = L's open season, else L's latest (`where league_id = L order by id desc limit 1`); status = `market_season(L)` rules; `version` from `market_state(L)`; tickers `from pools p join tickers t on t.id = p.ticker_id where p.league_id = L and p.season_id = S and t.approved`; holdings `h.league_id = L and h.season_id = S` joined to pools on `(league_id, ticker_id)`; `last_receipt_id` ledger `league_id = L`. Adds `player.league: {slug, name, color}` (additive) | - |
| `launch_inner_get_market(bigint)`: `M/20261102022207_season_display_number.sql:88` + `sell_cooldown_price_band.sql` patches; wrapper + `touch_presence` patch `M/20261103040000_staff_panels.sql:256-262` | unchanged | `advance_market(L,false)`; `engine_event_flags(L, step)`; `version, last_catchup from market_state where league_id = L`; `market_season(L)`; `engine_regime(L)`; ticks `price_ticks where league_id = L and season_id = S and version > p_since` (index `price_ticks_league_version`); pools and `me` as in the snapshot | - |
| `launch_inner_get_chart(bigint,int)`: `M/20261028230000_chart_catchup_leaderboard_trades.sql:11`; wrapper `public.get_chart` `temporary_beta_access.sql:291` | unchanged | season = L's open season having a pool `(L, p_ticker_id)` of an approved ticker; ticks `league_id = L`; `market_version` of L. Wrapper: drop the ticker `beta_history_visible(t.season_id)` clause (tickers lose `season_id`; the inner now only serves L's open season, never the beta season) | - |
| `launch_inner_get_ticks(bigint,bigint,int)`: `live_market.sql:591`; wrapper `temporary_beta_access.sql:282` | unchanged | `price_ticks where league_id = L and season_id = (L's open season) and ticker_id = p and version > after` (today: any open season, so shared ticker ids would merge both leagues). Wrapper: same as get_chart | - |
| `launch_inner_get_candles(bigint,bigint)`: `live_market.sql:606`; wrapper `temporary_beta_access.sql:272` | unchanged | `'[]'` unless `p_season_id` belongs to L; `price_candles where league_id = L and season_id and ticker_id`. Wrapper keeps `beta_history_visible(p_season_id)`, drops the ticker clause | - |
| `launch_inner_get_leaderboard(bigint,text)`: `chart_catchup_leaderboard_trades.sql:66`; wrapper `temporary_beta_access.sql:264` | unchanged | default season = L's open; explicit `p_season_id` read `where id = p and league_id = L` (another league's season = empty, like a missing one); lazy refresh only when L is active and `try_lock_leaderboard(L)`, then `refresh_leaderboard(L)`; board/trade counts filter `league_id = L` | - |
| `launch_inner_get_seasons()`: `season_display_number.sql:40`; wrapper `:61` | unchanged | `where s.league_id = public.current_league_id()` | - |
| `launch_inner_get_profile()`: `perf_standings_profile.sql:58`; wrapper `temporary_beta_access.sql:308` | unchanged | season of L; status = `market_season(L)` rules; history `where lh.user_id = uid and s.league_id = L and s.status = 'closed'` (a moved player sees only his current league's history). One standings build (Part A) kept | - |
| `launch_inner_get_my_trades(bigint,int)`: `economy.sql:387`; wrapper `temporary_beta_access.sql:300` | unchanged | default = L's latest season; explicit season must be in L else empty; ledger `league_id = L` | - |
| `public.get_cash_leaderboard()`, `M/20261103000000_friends_and_cash_ranking.sql:345` | unchanged | season of L; `wallets w where w.league_id = L and w.season_id = S` | - |
| `public.launch_queue_status()`, `temporary_beta_access.sql:336` + `remove_queue_wait.sql:15-18` | unchanged | `position`/`ahead` count only queue rows of profiles in L (today it reveals total signups across leagues); `launch_at` = L's `opens_at` or pending season start when later than the launch instant | - |
| `public.server_site_paused()`, `school_hours.sql:162`; `public.server_site_status()`, `:167` (service role, no user) | unchanged | `paused` = `TRADING_HALTED` (owner's all-leagues switch). `closed` = true only when at least one non-archived league has a `market_state` row (has had a season) and every such league is `market_closed_at(l, now())`, paused ones included; `reopensAt` = the latest of their reopen times. Pre-split this is exactly home's closure; from LC's first season on (LC has no school hours) it is always false, so a signed-out visitor never gets the closed screen or the school notice, whatever LC's status, and a home player sees closure after signing in (`get_site_status`) | - |
| NEW `public.get_site_status()` (authenticated) | `returns jsonb` | `{paused: TRADING_HALTED<>0, closed: market_closed_at(L, now()), reopensAt: market_reopens_at(L, now()), league: <get_league() object>}`. Requires a live session and a profile; no market gate | - |
| NEW `public.get_league()` (authenticated) | `returns jsonb` | `{slug, name, color, phase, opensAt, schoolHours, serverTime}`; phase, first match wins: `closed` (league archived), `paused` (league paused), `pending` (no open season and `opens_at > now()`, or open season with `now() < starts_at`), `none` (no open season), `closed` (`now() >= ends_at`), `open`; `opensAt` = the pending season's `starts_at`, else `opens_at`, only when pending. Live session + profile; not gated by `market_access_allowed` (so the countdown works) | - |

RLS (M4), replacing `M/20261028220000_access_hardening.sql:39-53` and the tickers part of
`temporary_beta_access.sql:251-253` (restrictive `launch_access`, `ordered_launch_queue.sql:76-81`, and `beta_history`
on seasons and leaderboard_history stay):

```sql
drop policy wallets_read_own on public.wallets;
create policy wallets_read_own on public.wallets for select to authenticated
  using (user_id = (select auth.uid()) and league_id = (select public.current_league_id()));
-- identical form for holdings_read_own, ledger_read_own, leaderboard_history_read_own
drop policy seasons_read on public.seasons;
create policy seasons_read on public.seasons for select to authenticated
  using (league_id = (select public.current_league_id()));                     -- was USING (true)
drop policy tickers_read on public.tickers;
create policy tickers_read on public.tickers for select to authenticated
  using (approved and week_id is not null
         and exists (select 1 from public.seasons s where s.week_id = tickers.week_id));   -- seasons RLS applies inside
drop policy beta_history on public.tickers;    -- superseded: the beta season is hidden by seasons' own beta_history policy
```

No new grants: `leagues`, `weeks`, `pools`, `profiles`, `config`, `invite_codes` stay without API access.

### 3.4 M5: weeks, seasons, jobs, invariants, halts

| Function (last def) | New signature | Change | Locks | Drop |
|---|---|---|---|---|
| NEW `xtal_private.ensure_week(p_now timestamptz, p_ends_at timestamptz default null)` | `returns jsonb` | Section 6.1 | `lock_week()` | - |
| `xtal_private.open_season(timestamptz,timestamptz)`, `M/20261029060000_engine_api_safe_updates.sql:132` + `M/20261101130000_engine_swings.sql:80-92` | replaced by `open_league_season(p_league integer, p_week bigint, p_starts timestamptz, p_ends timestamptz) returns bigint` | Section 6.2 | caller holds season(L) excl + engine(L) | `open_season(timestamptz,timestamptz)` |
| `xtal_private.weekly_reset(timestamptz)`, `accounts_and_polling.sql:124` | replaced by `league_reset(p_league integer, p_now timestamptz default now()) returns jsonb` | Section 6.3 | `lock_season(L,true)` → `lock_engine(L)` → leagues(L) FOR UPDATE → L's open season FOR UPDATE | `weekly_reset(timestamptz)` |
| NEW `xtal_private.apply_league_moves(p_now timestamptz) returns jsonb` | | Section 6.4 | league_moves rows FOR UPDATE → profiles row (trigger) | - |
| `xtal_private.season_clock()`, `live_market.sql:264` | unchanged signature (fallback, one transaction) | `ensure_week` (XT409 → `reset_blocked` alert, return `blocked`) → `apply_league_moves` (failure → alert, no resets) → for each league in id order: `begin league_reset(l); if reset then run_invariant_check(l) and clear a 'reset_failed' halt when clean; exception when others then halt l ('reset_failed') + alert(league_id) end` | week → per league as league_reset | - |
| NEW `procedure xtal_private.season_clock_run()` | `CALL` only | Same steps, `COMMIT` after the week step, after the moves, and after each league (section 6.5) | per transaction | - |
| NEW `procedure xtal_private.invariants_run()` | `CALL` only | for each league in id order: `run_invariant_check(l)`, heartbeat `invariants:<slug>`, `COMMIT` | season(l) excl | - |
| `xtal_private.check_invariants()`, `comeback_floor.sql:82` (+ engine_swings.sql:95-105 patch) | `check_invariants(p_league integer) returns jsonb` + permanent `check_invariants()` = `jsonb_agg` of every league's violations, each tagged `'league'` (used by migration postflights, `admin.ts check`) | Section 6.6 | none (single statement snapshot) | - |
| `xtal_private.run_invariant_check()`, `engine_api_safe_updates.sql:185` | `run_invariant_check(p_league integer) returns jsonb` + `run_invariant_check()` = loop over leagues, each in a `begin/exception` block, returning `{ok, leagues:[...]}` | on violation: `update market_state set halted = true, halt_reason = 'invariant', halted_at = now(), engine_enabled = false where league_id = L` and `admin_alerts (kind 'invariant_violation', league_id L)`; never touches `TRADING_HALTED` or `engine_config` | `lock_season(L,true)` | - |
| `public.server_invariant_check()`, `M/20261027030302_seasons_invariants.sql:220` | unchanged (service role) | `select xtal_private.run_invariant_check()` (the loop) | as above | - |
| `public.server_weekly_reset()`, `seasons_invariants.sql:83` | unchanged (service role; unscheduled, `app/api/cron/weekly-reset/route.ts:10`) | `select xtal_private.season_clock()`; returns `{action: 'reset'|'none'|'blocked', leagues: {slug: result}}` (`action` = reset if any league reset, so callers like `backend/tests/season.test.ts:21` keep working) | as season_clock | - |
| `xtal_private.run_job(text)`, `engine_v2.sql:910` + `M/20261102020107_opening_readiness_fixes.sql:41-54` + `M/20261102065243_restore_season_reset_safety_guard.sql:1-13` | unchanged | the global `update config set TRADING_HALTED = 1` on a season_clock error is removed (per-league halts happen inside); heartbeat/alert as today | - | - |
| `xtal_private.admin_schedule_jobs(boolean)`, `engine_v2.sql:941` | unchanged | unchanged body: it schedules today's exact commands, which now run the fallback loops. M5 does not touch `cron.job` at all. Switching to the procedures is the two `cron.schedule` calls of 12.1, step 4; re-running `admin_schedule_jobs(true)` reverts to the fallback (and still removes `xtal-beta-scrub`, `PRIVACY_AND_RECOVERY.md:85`) | - | - |
| `xtal_private.admin_status()`, `engine_v2.sql:958` | unchanged signature | `{trading_halted, engine_enabled (global), leagues: [{slug, status, halted, halt_reason, engine_enabled, regime: engine_regime(l), last_step_at, version, season:{id, number, status, starts_at, ends_at}, invariant_violations: check_invariants(l)}], scheduled, jobs}`; jobs list adds `reset:<slug>` and `invariants:<slug>` | - | - |
| `xtal_private.admin_set_trading_halted(boolean)`, `seasons_invariants.sql:227` | unchanged (owner's all-leagues kill switch; `staff_trading` keeps calling it) | `lock_season(l,true)` for every league in ascending id, then on resume require `check_invariants(l) = []` for every league that is not `halted` (a halted league stays halted by its own flag); update `TRADING_HALTED` | season(1) excl → season(2) excl | - |
| NEW `xtal_private.admin_set_league_halted(p_league integer, p_halted boolean, p_reason text default 'manual') returns jsonb` | | resume requires `check_invariants(L) = []`; resume moves the baseline (`last_step_no = current step, last_catchup = null`); does not re-enable the engine (`admin_engine_set` does) | `lock_season(L,true)` → `lock_engine(L)` → ms(L) | - |
| `xtal_private.admin_engine_set(boolean)`, `engine_api_safe_updates.sql:204` | `admin_engine_set(p_league integer, p_enabled boolean)` + `admin_engine_set_global(p_enabled boolean)` | per league: `market_state.engine_enabled`, plus baseline to now on enable; global: `engine_config.engine_enabled` (both must be true for the engine to move) | `lock_engine(L)` | old 1-arg kept until M8 as `= admin_engine_set_global(p_enabled)` (today's meaning: `admin.ts engine off/on`, the documented kill switch, keeps working until the new `admin.ts` is in use) |
| `xtal_private.admin_start_first_season(timestamptz)`, `seasons_invariants.sql:99` | `admin_start_first_season(p_league integer, p_ends_at timestamptz) returns bigint` (no default: with one, a one-argument call with an untyped parameter, as `pg` sends it, would be ambiguous against the compat form) | refuses if L has an open season, and if L is not `active` (so it cannot bypass the activation gate of 7.1 and open LC before M8); week = current week, or (no current week) `ensure_week(now(), coalesce(p_ends_at, next_sunday_6pm(now())))`; refuses a non-null `p_ends_at` that differs from the current week's end (no league can drift off the shared clock); `open_league_season(L, w, greatest(now(), coalesce(opens_at, now())), w.ends_at)` | `lock_week()` → `lock_season(L,true)` → `lock_engine(L)` | old 1-arg kept until M8 as `= admin_start_first_season(1, p_ends_at)` |
| `xtal_private.grant_wallet(uuid,bigint)`, `accounts_and_polling.sql:106` + `temporary_beta_access.sql:113-121` | unchanged | `v_league := league_of_season(p_season_id)`; `LEAGUE_MISMATCH` unless the profile's league = v_league; wallet and grant ledger rows carry `league_id` | caller's | - |
| `xtal_private.admit_launch_batch()` (`beta_launch_reset_gate.sql:29` + `season_one_opening_baseline.sql:35-44`) and `xtal_private.launch_market_baseline()` (`season_one_opening_baseline.sql:12`) | dropped | their cron job was removed (`remove_queue_wait.sql:21`); both take old one-arg locks and assume one season | - | both |

M5 also: `drop index public.tickers_symbol_staged; create unique index tickers_symbol_staged on public.tickers (symbol) where week_id is null;`
(`schema.sql:87`; frozen week tickers have `season_id` null from now on). After the new season writers are in place
and the old ones dropped: preflight-in-file `select 1 from public.seasons where week_id is null` and
`select 1 from public.tickers where season_id is not null and week_id is null` (both empty), then
`alter table public.seasons alter column week_id set not null;`, `drop trigger seasons_fill_week on public.seasons;`,
`drop trigger tickers_fill_week on public.tickers;` and both trigger functions (2.4).

### 3.5 M6: join, invites, social, notices, staff

| Function (last def) | New signature | Change | Locks | Drop |
|---|---|---|---|---|
| `xtal_private.on_auth_user_created()`: `temporary_beta_access.sql:199` + `M/20261101203253_operator_boundary.sql:73-79` + `staff_panels.sql:54-61` (the `opening_readiness_fixes.sql:56-63` gate was removed by `M/20261102164246_fix_join_confirm_gate_and_sell_cooldown.sql:7-13`) | unchanged | keeps the operator/moderator skip line verbatim; removes the 64-hex beta branch; `v_code !~ '^[A-HJ-NP-Z2-9]{8}$'` → reject; `update invite_codes set used_by, used_at where code = v_code and used_by is null and revoked_at is null and (expires_at is null or expires_at > now()) returning league_id into v_league` (the league comes only from the code; metadata is ignored); reject when the league is `archived`; `lock_season(v_league, false)`; `insert into profiles (user_id, username, display_name, league_id)`; open season `where league_id = v_league and status = 'open' for share`; `grant_wallet` | invite_codes row → season(L) shared → season row | - |
| NEW `xtal_private.admin_create_invites(p_league integer, p_count integer, p_batch text) returns setof text` | | `p_count` 1..500, batch regex `^[A-Za-z0-9_-]{1,40}$`, batch must be new; codes from `extensions.gen_random_bytes` over the 32-char alphabet; a league with `code_prefix` gets prefix + 6 chars; a league without one rejects candidates starting with any prefix; insert with `league_id`; returns the codes once. Called by `admin.ts invites --league`; Part C wraps it (`p_count <= 200`, role check, TOTP, `admin_actions`) | none | - |
| `xtal_private.social_available(uuid)`, `friends_and_cash_ranking.sql:71` | `social_available(p_user uuid, p_league integer)` | adds `p.league_id = p_league` | - | old 1-arg |
| `xtal_private.social_fresh_ranks()`, `friends...sql:117` | `social_fresh_ranks(p_league integer)` | season of L; `try_lock_leaderboard(L)`; `refresh_leaderboard(L)`; skips the refresh when L is not active | try leaderboard(L) | old 0-arg |
| `xtal_private.social_overview(uuid)`, `friends...sql:141` | unchanged | `v_league := player_league(p_actor)`; every list joins the other party's profile with `league_id = v_league` and uses `social_available(x, v_league)`; ranks from `social_fresh_ranks(v_league)` | - | - |
| `public.find_player(text)`, `friends...sql:180` | unchanged | `select user_id from profiles where username = p_name and league_id = v_league` (another league's player is `null`, indistinguishable from missing) | - | - |
| `public.friend_action(text,text,text,uuid)`, `friends...sql:221` | unchanged | after resolving the ref: `request`/`accept`/`block` on a player of another league → `PLAYER_UNAVAILABLE`; `decline`/`cancel`/`remove`/`unblock` stay allowed (cleanup only) | unchanged user and pair keys | - |
| `xtal_private.social_player(uuid,bigint)`, `friends...sql:132`; `get_friends()` `:172`; `social_forget` `:366` | unchanged | season-keyed cache is league-precise | - | - |
| `xtal_private.live_banner()`, `staff_panels.sql:210` | `live_banner(p_league integer)` | the league's live banner, else a global (`league_id is null`) one | - | old 0-arg |
| `public.player_notices()`, `M/20261103055055_losi_one_time_timed_event.sql:206` + `school_hours.sql:143-145` | unchanged | `banner = live_banner(L)`, `marketEvent = losi_event_notice(L)`, notices `where (n.user_id is null or n.user_id = actor) and (n.league_id is null or n.league_id = L)` | - | - |
| `public.mark_notices_read(bigint[])`, `staff_panels.sql:231` | unchanged | same league predicate | - | - |
| `xtal_private.losi_event_notice()`, `losi...sql:199` | `losi_event_notice(p_league integer)` | `e.league_id = p_league` and the season join filtered to L | - | old |
| `xtal_private.losi_event_staff_glide(bigint)`, `losi...sql:236` | `(p_league integer, p_ticker bigint)` | `e.league_id = p_league` | - | old |
| `xtal_private.admin_cancel_losi_timed_event()`, `M/20261103061351_losi_event_legacy_notice.sql:23` | unchanged | `lock_season(1,false)`, `lock_engine(1)` (the event is home's; was one-arg keys) | season(1) shared → engine(1) | - |
| `xtal_private.admin_engine_glide(text,bigint,interval,interval)`, `engine_target_glide.sql:107` + `losi...sql:244-249` | `admin_engine_glide(p_league integer, p_symbol text, p_target_price bigint, p_glide interval, p_hold interval)` | season of L; coin `tickers t join pools p on p.league_id = L and p.ticker_id = t.id and p.season_id = S where t.symbol = p_symbol`; upsert `(league_id, ticker_id, ...) on conflict (league_id, ticker_id)`. Table PK swapped in this file (2.2) | `lock_engine(L)` (new: a glide changes targets mid-step otherwise) | old 4-arg |
| `xtal_private.admin_engine_glide_stop(text)`, `losi...sql:226` | `admin_engine_glide_stop(p_league integer, p_symbol text)` | delete `where o.league_id = L` and the ticker of L's season; LOSI cancel only for league 1 | `lock_engine(L)` | old 1-arg |
| `xtal_private.staff_online()`, `staff_panels.sql:268` | `staff_online(p_league integer)` | `pr.league_id = p_league` | - | old |
| `public.staff_overview()` `staff_panels.sql:276`, `staff_set_banner(text,text,int)` `:298`, `staff_clear_banner()` `:314`, `staff_notify(text,text,text)` `:325`, `staff_trades(int)` `:345`, `staff_market()` `:363` (+`losi...sql:250-256`), `staff_glide(...)` `:382`, `staff_glide_stop(text)` `:407`, `staff_suspend(text,boolean,text)` `:433` | each gains `p_league_id integer` as FIRST parameter | role check first (unchanged `staff_role()`), then `if v_role <> 'owner' and p_league_id is distinct from 1 then return {error:'DENIED'}` (the moderator is a home-side role: the functions are granted to `authenticated` (`staff_panels.sql:461`), so a moderator's copied JWT could otherwise call PostgREST with `p_league_id = 2` and read LC usernames, presence and trades or post an LC banner; Part C replaces this with league-scoped roles), then `if not exists (select 1 from leagues where id = p_league_id) then return {error:'INVALID'}`; every season/ledger/pool/wallet/banner/notice/presence predicate uses `p_league_id`; `staff_notify` recipient must be in `p_league_id`, a broadcast gets `notices.league_id = p_league_id`; banners `announcements.league_id = p_league_id` (clear only that league's); `staff_overview.tradingPaused` = global halt or league halted/paused; `staff_suspend` requires `profiles.league_id = p_league_id`; audit `detail` adds `league` slug. Messages carry no author (players see "XTAL"; `live_banner` already returns only id/message/style) | `staff_glide`/`_stop`: as admin glide | old signatures kept as `p_league_id = 1` wrappers until M9 (the deployed panel calls them until the deploy; a rolled-back build calls them after it) |
| `public.staff_trading(boolean)`, `staff_panels.sql:419` | unchanged | still the owner's all-leagues kill switch (`admin_set_trading_halted`) | as 3.4 | - |
| `public.operator_inspect(text,int)`, `operator_boundary.sql:160` | `operator_inspect(p_league_id integer, p_search text default '', p_offset integer default 0)` | profiles `league_id = p_league_id`; season of the league; holdings/pools/ledger by league; engine state = global and league flags | - | old kept as home wrapper until M9 |
| `xtal_private.admin_invite_report(text)`, `accounts_and_polling.sql:326` | `admin_invite_report(p_league integer, p_batch text)` | `ic.league_id = p_league` | - | old kept until M8 as `= (1, p_batch)` (today's `admin.ts invites-report`) |
| `xtal_private.admin_trade_overlap(bigint,int)`, `accounts_and_polling.sql:346` | `admin_trade_overlap(p_league integer, p_season_id bigint, p_min_pairs integer)` (no defaults, so a one- or two-argument call can never bind `p_league` to a season id) | null season = L's open season; ledger `league_id = L` | - | old `(p_season_id bigint default null, p_min_pairs integer default 3)` kept until M8 as `= (1, p_season_id, p_min_pairs)` (today's `admin.ts players overlap --season N`, `accounts.test.ts:93`) |
| unchanged: `admin_shared_browsers` (owner CLI, cross-league by design), `admin_erase_player` (`M/20261030000000_player_erasure.sql:16`, keeps the profile's league), `touch_presence`, `strip_invite_code`, `enroll_launch_player`, `server_join_attempt`, `server_record_browser`, `server_beta_*`, `server_prism_*`, `staff_role`, `staff_fresh_code`, `staff_audit*`, `operator_authorized`, `moderator_authorized` | | | | |

M6 also, after the notice and banner writers are replaced: `alter table xtal_private.notices alter column league_id
drop default;`, the same for `announcements`, then `update ... set league_id = 1 where league_id is null` on both
(2.2). The `invite_codes` and `profiles` defaults stay until M8: today's `admin.ts invites` inserts codes without a
league (`backend/scripts/admin.ts:116`) until the deploy ships the new `admin.ts`.

### 3.6 M7: summary, pause and resume, planning

| Function | Signature | Behavior |
|---|---|---|
| `public.get_league_summary()` (authenticated, live session + profile, no market gate) | `returns jsonb` | Section 10 |
| `xtal_private.admin_set_league_status(p_league integer, p_status text, p_mode text default 'continue') returns jsonb` | | Section 7.1 |
| `xtal_private.admin_set_league_opens_at(p_league integer, p_at timestamptz) returns jsonb` | | sets `leagues.opens_at`; if L's open season has not started and has no buy/sell rows, also `seasons.starts_at = greatest(now(), p_at)` and `market_state(L).last_step_no` to that step. Locks: `lock_season(L,true)` → `lock_engine(L)` |
| `xtal_private.admin_plan_league_move(p_username text, p_to_league integer, p_effective_at timestamptz, p_repeat boolean default false) returns jsonb` | | inserts `league_moves (user_id, from_league = current, to_league, effective_at)`; refuses an `effective_at` that is not a future week boundary (an existing `weeks.ends_at` after `now()`, or the next one, `next_season_end(max(weeks.ends_at), now())`), a target league whose `status` is not `active` (so nothing can be planned into LC before its activation, which needs M8), a username that does not exist, a player with a pending move (`league_moves_one_pending`), and a player who already has an applied move unless `p_repeat` (the owner-approved move back, 12.3). Same-week moves do not exist: both leagues use the same ticker ids within a week and holdings are keyed `(user_id, ticker_id)` (2.2), so a mid-week move would let his first buy in the new league update his old league's holding row. Not granted to any API role; called by `admin.ts league move` |

### 3.7 The 63 `status = 'open'` occurrences

`grep -n "status *= *'open'"` over `M/*.sql` finds 63 lines. 31 are in a function's current definition and each is
replaced as below; 23 are in superseded definitions (no action: a later file replaced the body); 9 are one-off
migration statements that never run again.

Live (each becomes `... where league_id = L and status = 'open'` unless noted):

| # | Location | Function | Replaced in |
|---|---|---|---|
| 1 | `economy.sql:245` | `launch_inner_quote_trade` | M3 |
| 2 | `economy.sql:395` (`order by (status='open') desc`) | `launch_inner_get_my_trades` | M4 |
| 3 | `seasons_invariants.sql:104` | `admin_start_first_season` | M5 |
| 4 | `live_market.sql:536` (`order by (status='open') desc`) | `market_season` | M4 |
| 5 | `live_market.sql:600` (join, any open season) | `launch_inner_get_ticks` | M4 |
| 6 | `live_market.sql:669` (+ `:671` fallback `order by id desc limit 1`) | `launch_inner_get_snapshot` | M4 |
| 7 | `engine_v2.sql:543` | `launch_inner_execute_trade` | M3 |
| 8 | `accounts_and_polling.sql:95` | `refresh_leaderboard` | M4 |
| 9 | `accounts_and_polling.sql:135` | `weekly_reset` (dropped) | M5 |
| 10 | `accounts_and_polling.sql:349` (scalar subquery) | `admin_trade_overlap` | M6 |
| 11 | `chart_catchup_leaderboard_trades.sql:25` | `launch_inner_get_chart` | M4 |
| 12 | `chart_catchup_leaderboard_trades.sql:76` | `launch_inner_get_leaderboard` | M4 |
| 13 | `engine_moods_events_tempo.sql:314` | `engine_event_flags` | M2 |
| 14 | `beta_launch_reset_gate.sql:8` | `launch_season_ready` | M4 |
| 15 | `temporary_beta_access.sql:226` | `on_auth_user_created` | M6 |
| 16 | `operator_boundary.sql:180` | `operator_inspect` | M6 |
| 17 | `season_one_opening_baseline.sql:18` | `launch_market_baseline` (dropped) | M5 |
| 18 | `friends_and_cash_ranking.sql:121` | `social_fresh_ranks` | M6 |
| 19 | `friends_and_cash_ranking.sql:352` | `get_cash_leaderboard` | M4 |
| 20 | `engine_target_glide.sql:116` | `admin_engine_glide` | M6 |
| 21 | `staff_panels.sql:282` | `staff_overview` | M6 |
| 22 | `staff_panels.sql:358` (scalar subquery, raises with 2 open seasons) | `staff_trades` | M6 |
| 23 | `staff_panels.sql:377` (scalar subquery) | `staff_market` | M6 |
| 24 | `staff_panels.sql:393` (scalar subquery) | `staff_glide` | M6 |
| 25 | `losi_one_time_timed_event.sql:203` | `losi_event_notice` | M6 |
| 26 | `losi_one_time_timed_event.sql:232` (scalar subquery) | `admin_engine_glide_stop` | M6 |
| 27 | `engine_retire_event_wrappers.sql:300` | `advance_market` | M2 |
| 28 | `comeback_floor.sql:167` (`having count(*) > 1`) | `check_invariants` (`v_single_open` grouped per league) | M5 |
| 29 | `comeback_floor.sql:218` | `get_comeback` | M3 |
| 30 | `comeback_floor.sql:263` | `claim_comeback` | M3 |
| 31 | `perf_standings_profile.sql:75` | `launch_inner_get_profile` | M4 |

Plus the index `schema.sql:73` (`seasons_one_open`, re-keyed in M1, 2.2). Other unkeyed singletons replaced in the
same files: `market_state` reads/updates at `live_market.sql:143, :685`, `chart_catchup...sql:40`,
`engine_v2.sql:453, :965, :967`, `engine_api_safe_updates.sql:177`, `retire.sql:270, :288, :305, :311, :328`,
`season_one_opening_baseline.sql:23`, `season_display_number.sql:117`; `engine_config.engine_enabled` at
`engine_api_safe_updates.sql:194, :201, :208`, `engine_v2.sql:963`, `operator_boundary.sql:200`; all season reads of
`launch_inner_get_seasons` (`season_display_number.sql:53-56`, every season).

Superseded (no action): `economy.sql:157, :298, :331`, `join.sql:74`, `seasons_invariants.sql:61, :191`,
`snapshot_season_change.sql:19`, `profile.sql:23`, `live_market.sql:208, :230, :326 (rotation_tick, dropped engine_v2.sql:153), :420, :628`,
`invite_hardening.sql:51`, `chart_window.sql:28`, `engine_v2.sql:413, :637, :656, :750, :862`,
`accounts_and_polling.sql:48`, `engine_api_safe_updates.sql:32`, `engine_target_glide.sql:140`,
`losi...sql:66, :165` (dropped `retire.sql:467-468`). One-off statements: `engine_v2.sql:97, :106`,
`season_display_number.sql:13`, `losi...sql:246` (a needle string), `engine_daytime_events.sql:29`,
`school_hours.sql:31`.

### 3.8 Old overloads dropped (M8 unless noted)

Compat forms: `advance_market(boolean)`, `engine_touch_ema(bigint)`, `price_band_check(bigint)`,
`engine_event_flags(bigint)`, `engine_regime()`, `market_season()`, `launch_season_ready()`,
`refresh_leaderboard()`, `market_school_day(date)`, `market_closed_at(timestamptz)`, `market_reopens_at(timestamptz)`,
`market_closure_end_step(timestamptz,integer)`, the operator-facing compat forms `admin_engine_set(boolean)`,
`admin_start_first_season(timestamptz)` (M5), `admin_invite_report(text)`, `admin_trade_overlap(bigint,integer)` (M6),
and the key functions `season_lock_key()`, `engine_lock_key()`, `leaderboard_lock_key()` (`economy.sql:7`,
`engine_v2.sql:161, :163`). M8 runs only after the deploy has shipped the new `admin.ts`, which calls none of them.
Dropped in M9 (after LC's first week, so a rollback of the deploy still has a working panel): the zero-league staff
wrappers (`staff_overview()`, `staff_set_banner(text,text,integer)`, `staff_clear_banner()`,
`staff_notify(text,text,text)`, `staff_trades(integer)`, `staff_market()`, `staff_glide(text,bigint,integer,integer,text)`,
`staff_glide_stop(text)`, `staff_suspend(text,boolean,text)`) and `operator_inspect(text,integer)`, all `= league 1`.
Dropped at the point of replacement (no operator procedure or deployed caller uses them): the engine internals' old
arities (M2), `engine_log_error(text,text)` (M2), `open_season`, `weekly_reset`, `admit_launch_batch`,
`launch_market_baseline` (M5), `social_available(uuid)`, `social_fresh_ranks()`, `live_banner()`, `staff_online()`,
`losi_event_notice()`, `losi_event_staff_glide(bigint)`, `admin_engine_glide(text,...)`, `admin_engine_glide_stop(text)`
(M6). `check_invariants()` and `run_invariant_check()` stay as all-league aggregates.

### 3.9 M8 cleanup and its postflight scans

```sql
-- lock switch (wrapper bodies only; section 4.3): see 2.5 for the bodies
-- defaults
alter table public.seasons alter column league_id drop default;   -- and: profiles, invite_codes, pools, wallets, holdings,
-- ledger, leaderboard_history, xtal_private.market_state, price_ticks, price_candles, leaderboard_cache, engine_secret,
-- engine_round_anchor, engine_target_override, comeback_claims, trade_requests, losi_timed_event
alter table public.holdings alter column season_id set not null;
drop trigger holdings_fill_market on public.holdings; drop function xtal_private.holdings_fill_market();
alter table public.holdings drop constraint holdings_ticker_id_fkey;
alter table xtal_private.market_state drop column id;
alter table xtal_private.price_ticks drop constraint price_ticks_pkey,
  add constraint price_ticks_pkey primary key using index price_ticks_league_version;
alter table public.tickers drop column season_id;               -- with tickers_symbol_per_season and its FK
drop index public.pools_season, public.holdings_ticker, xtal_private.price_ticks_ticker, xtal_private.price_ticks_ticker_time;
delete from public.config where key in ('SCHOOL_HOURS_ENABLED', 'SCHOOL_CLOSE_START_MIN', 'SCHOOL_CLOSE_END_MIN', 'SCHOOL_DAYS');
```

Postflight (each must return no row):

```sql
select table_schema, table_name from information_schema.columns
 where table_schema in ('public', 'xtal_private') and column_name = 'league_id' and column_default is not null;
select 'notices', id from xtal_private.notices where league_id is null              -- nothing wrote an every-league row
union all select 'announcements', id from xtal_private.announcements where league_id is null;
-- Each pattern is a call shape that only the old signatures use (every new call passes the league first).
select p.oid::regprocedure, m.pattern from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  cross join (values
    ('(season|engine|leaderboard)_lock_key\('),
    ('pg_(try_)?advisory_xact_lock(_shared)?\(\s*7305421'),          -- old one-arg constants
    ('advance_market\(\s*(true|false|p_wait)\s*\)'),
    ('engine_regime\(\s*\)'), ('market_season\(\s*\)'), ('refresh_leaderboard\(\s*\)'), ('launch_season_ready\(\s*\)'),
    ('engine_touch_ema\(\s*p_ticker'), ('price_band_check\(\s*p_ticker'), ('engine_event_flags\(\s*floor'),
    ('market_(closed_at|reopens_at|closure_end_step)\(\s*now\(\)'), ('market_school_day\(\s*(date|t\.)'),
    ('cfg\(''SCHOOL_'),
    ('market_state[^;]*\mwhere\s+(true|id)\M'),
    ('\mtickers\.season_id\M'), ('\mt\.season_id\M')                 -- review hits: t must alias tickers
  ) m(pattern)
 where n.nspname in ('public', 'xtal_private') and p.prosrc ~ m.pattern;
```

The scan is a guard, not a proof (plpgsql does not record dependencies); the full suite on the final schema is the
proof. Also: `check_invariants(1) = '[]'`, `check_invariants(2) = '[]'`, and `count(*)` of `market_state` = number
of leagues that have had a season.

## 4. Locking

### 4.1 Keys

`pg_advisory_xact_lock(int4 class, int4 league_id)` through the wrappers of 2.5. Classes: season `730542101`, engine
`730542103`, leaderboard `730542104`, week `730542105` (key 0). The two-int4 space never collides with the one-bigint
keys still used elsewhere (user request `hashtextextended(uid:request)` `trade_request_identity.sql:54/78`, social
`friends...sql:245/261`, prism `prism_link.sql:83`, join IP `join.sql:92`, launch/beta literals 8202437760xx), which
stay unchanged.

### 4.2 Order per operation (L = one league; nothing but the global halt, global unapprove and the M5 fallback loop ever holds two leagues' locks, and those take them in ascending id)

| Operation | Order |
|---|---|
| Trade (`launch_inner_execute_trade`) | profile row FOR SHARE → season(L) shared → [`advance_market(L,true)`: engine(L) → live pools of L FOR UPDATE ascending ticker → market_state(L) FOR UPDATE] → leagues(L) FOR SHARE → L's open season row FOR SHARE → pool (L,ticker) FOR UPDATE → wallet FOR UPDATE → holding FOR UPDATE → writes (pool UPDATE fires `on_pool_change`: market_state(L), already held or taken now) |
| Quote | no locks (stable function) |
| Comeback claim | profile FOR SHARE → season(L) shared → [advance_market(L)] → leagues(L) FOR SHARE → season row FOR SHARE → config `COMEBACK_FLOOR_CASH` FOR SHARE → wallet FOR UPDATE |
| Engine step on a poll (`get_market` → `advance_market(L,false)`) | try season(L) shared → try engine(L) → live pools of L ascending → market_state(L) |
| Catch-up | same as an engine step (inside advance_market) |
| Join | invite_codes row (UPDATE ... RETURNING league_id) → season(L) shared → L's open season row FOR SHARE → wallet insert |
| League reset (`league_reset`) | season(L) exclusive → engine(L) → leagues(L) FOR UPDATE → L's open season FOR UPDATE → (open) market_state(L) upsert → pools of L inserted (trigger: market_state(L)) |
| Week step (`ensure_week`) | week (0) → tickers rows. Runs in its own transaction (procedure) or before any league lock (fallback) |
| League moves | league_moves rows FOR UPDATE → profile row → social rows (no advisory lock; runs after the week step, before resets) |
| Invariant check (`run_invariant_check(L)`) | season(L) exclusive → (on violation) market_state(L) |
| Pause / resume / archive | season(L) exclusive → engine(L) → leagues(L) FOR UPDATE → L's open season FOR UPDATE (resume after a missed reset) → market_state(L) FOR UPDATE |
| League halt / unhalt | season(L) exclusive → engine(L) → market_state(L) |
| School-hours change (`admin_set_school_hours`, 7.3) | season(L) exclusive → engine(L) → leagues(L) UPDATE → market_state(L) UPDATE → (pre-split only) engine_config row |
| Activation / opens-at change | as pause: season(L) exclusive → engine(L) → leagues(L) FOR UPDATE |
| Global halt / resume (`admin_set_trading_halted`) | season(1) exclusive → season(2) exclusive → ... → config row |
| Unapprove a live ticker | season(1..n) exclusive ascending → tickers row |
| First season (`admin_start_first_season`) | week → season(L) exclusive → engine(L) |
| Glide start/stop | engine(L) → engine_target_override |
| Leaderboard refresh (get_leaderboard, social) | try leaderboard(L) only |

Why no deadlocks: within a league every path takes season before engine before pools (ascending) before
market_state; a trade's single pool lock precedes market_state just like the engine's pool locks do (this is the
code's order, `engine_v2.sql:14-17` and `retire.sql:298-299`; `docs/ENGINE_SPEC.md:206-207` says market_state before
pools and is wrong; fix the doc). Exclusive season holders (reset, check, pause, halt) never run concurrently with a
shared holder of the same league. Cross-league paths always ascend. Trades no longer take row locks on shared rows:
the global `TRADING_HALTED` row and the shared `tickers` rows are read plainly, and their writers serialize through
every league's season lock instead (today's FOR SHARE at `engine_v2.sql:548` and `:552` would otherwise couple the two
leagues through MultiXacts). The leagues row FOR SHARE is per league. Because a trade takes `market_state(L)` (in
advance_market's slow path) before `leagues(L)` FOR SHARE, a writer that updated `leagues(L)` and then
`market_state(L)` without the season lock would deadlock with it (40P01, a failed trade). So the leagues row is written
only under season(L) exclusive (reset, pause/resume/archive and activation, opens-at, school hours), never by hand: the operator
procedures of 7.3 and section 12 call the functions, and no doc tells anyone to `update public.leagues` directly.

### 4.3 The switch (M8)

M8 first takes the OLD keys (`pg_advisory_xact_lock(7305421001)` and `(7305421003)` exclusively), which waits for every
in-flight holder, then redefines the six wrappers to the two-arg bodies, drops the key functions, commits. A
transaction that blocked on M8 inside a wrapper call may resume holding the old season key while its later wrapper
calls use the new keys; the window is milliseconds and only matters if a reset runs at that moment, hence "apply at
night, not near `:01`".

### 4.4 `advance_market(p_league, p_wait)` body

```sql
create or replace function xtal_private.advance_market(p_league integer, p_wait boolean)
returns integer language plpgsql set search_path = '' set lock_timeout = '1s' as $$
declare
  c xtal_private.engine_config%rowtype; ms xtal_private.market_state%rowtype;
  v_cur bigint; v_last bigint; v_season public.seasons%rowtype; v_secret bytea; v_live bigint[];
  v_gap bigint; s bigint; v_moved integer := 0; v_ah boolean; v_close_end bigint; v_start bigint;
begin
  select * into c from xtal_private.engine_config;
  v_cur := floor(extract(epoch from now()) / c.step_seconds)::bigint;
  select * into ms from xtal_private.market_state where league_id = p_league;
  if not found or v_cur <= ms.last_step_no then return 0; end if;
  -- a paused or archived league is never written to (byte-identical while paused; resume moves the baseline)
  if (select status from public.leagues where id = p_league) <> 'active' then return 0; end if;
  if p_wait then
    perform xtal_private.lock_season(p_league, false);
    perform xtal_private.lock_engine(p_league);
  else
    if not xtal_private.try_lock_season(p_league) then return 0; end if;
    if not xtal_private.try_lock_engine(p_league) then return 0; end if;
  end if;
  if (select status from public.leagues where id = p_league) <> 'active' then return 0; end if;
  select * into v_season from public.seasons where league_id = p_league and status = 'open';
  select array_agg(p.ticker_id order by p.ticker_id) into v_live
    from public.pools p join public.tickers t on t.id = p.ticker_id
   where p.league_id = p_league and p.season_id = v_season.id and t.approved;
  perform 1 from public.pools where league_id = p_league and ticker_id = any (v_live) order by ticker_id for update;
  select * into ms from xtal_private.market_state where league_id = p_league for update;
  if v_cur <= ms.last_step_no then return 0; end if;
  v_last := ms.last_step_no;
  if not c.engine_enabled or not ms.engine_enabled or ms.halted or v_season.id is null
     or now() < v_season.starts_at or now() >= v_season.ends_at
     or xtal_private.cfg('TRADING_HALTED') <> 0 or xtal_private.market_closed_at(p_league, now()) then
    update xtal_private.market_state set last_step_no = v_cur, last_step_at = now() where league_id = p_league;
    return 0;
  end if;
  select secret into v_secret from xtal_private.engine_secret where league_id = p_league and season_id = v_season.id;
  if v_secret is null then raise exception 'ENGINE_NO_SECRET: season %', v_season.id; end if;
  -- Market time starts when the season starts (LC's first season is seeded 13 h before it opens).
  v_start := floor(extract(epoch from v_season.starts_at) / c.step_seconds)::bigint;
  if v_last < v_start then v_last := v_start; end if;
  -- School hours are not market time (unchanged rule, per league).
  v_close_end := xtal_private.market_closure_end_step(p_league, now(), c.step_seconds);
  if v_close_end is not null and v_last < v_close_end and v_close_end <= v_cur then v_last := v_close_end; end if;
  v_gap := v_cur - v_last;
  if v_gap > c.quiet_gap_steps then
    v_moved := xtal_private.engine_catchup(p_league, v_season.id, v_cur, v_gap, v_secret, v_live);
  else
    for s in v_last + 1 .. v_cur loop
      v_ah := xtal_private.engine_after_hours(s, c.step_seconds, c.ah_start_hour, c.ah_end_hour);
      continue when v_ah and s % c.ah_every_steps <> 0;
      if xtal_private.engine_step(p_league, v_season.id, s, v_ah, v_secret, v_live) > 0 then v_moved := v_moved + 1; end if;
    end loop;
  end if;
  update xtal_private.market_state set last_step_no = v_cur, last_step_at = now(), season_id = v_season.id
   where league_id = p_league;
  return v_moved;
end $$;
```

## 5. RLS and `current_league_id()`

`public.current_league_id()` (2.5) is the only helper; policies wrap it as `(select public.current_league_id())` so it
is evaluated once per statement. Staff identities and anon have no profile, so the predicate is false for them.
Changes are in 3.3: `wallets_read_own`, `holdings_read_own`, `ledger_read_own`, `leaderboard_history_read_own` add
`league_id = current league`; `seasons_read` becomes `league_id = current league` (was `USING (true)`);
`tickers_read` becomes "approved, frozen, and in a week where the caller's league has a season"; the tickers
`beta_history` policy is dropped (the seasons subquery already hides the beta week). SECURITY DEFINER functions bypass
RLS (`access_hardening.sql:18-19`), so every function filters by league explicitly (section 3); RLS only covers the
direct-PostgREST reads a copied player JWT could make.

## 6. Weekly reset and the week freeze

### 6.1 `ensure_week(p_now, p_ends_at default null)` (global, once, idempotent)

```sql
perform xtal_private.lock_week();
select * into w from public.weeks where ends_at > p_now order by ends_at limit 1;
if found then return jsonb_build_object('action', 'none', 'week_id', w.id::text, 'ends_at', w.ends_at); end if;
select * into v_prev from public.weeks order by ends_at desc limit 1;
v_starts := coalesce(v_prev.ends_at, p_now);
v_ends := case when v_prev.id is null then coalesce(p_ends_at, xtal_private.next_sunday_6pm(p_now))
               else xtal_private.next_season_end(v_prev.ends_at, p_now) end;    -- seasons_invariants.sql:37, the same boundary weekly_reset used
select count(*) into v_count from public.tickers where week_id is null and approved;
if v_count = 0 and v_prev.id is not null then                                   -- nothing staged: reuse last week's list (as open_season did)
  insert into public.tickers (symbol, name, start_price, approved, approved_at)
    select t.symbol, t.name, t.start_price, true, now() from public.tickers t where t.week_id = v_prev.id and t.approved;
  select count(*) into v_count from public.tickers where week_id is null and approved;
end if;
if v_count < 2 or v_count > 10 then
  raise exception 'NEXT_TICKERS_NOT_READY: % approved staged tickers (need 2-10)', v_count using errcode = 'XT409';
end if;
insert into public.weeks (starts_at, ends_at) values (v_starts, v_ends) returning * into w;
update public.tickers set week_id = w.id where week_id is null and approved;
return jsonb_build_object('action', 'frozen', 'week_id', w.id::text, 'ends_at', w.ends_at, 'tickers', v_count);
```

A retried league reset an hour later reuses the frozen week, so both leagues always get the same list, even if a
ticker is staged in between (it waits for the next week).

### 6.2 `open_league_season(p_league, p_week, p_starts, p_ends)`

Caller holds season(L) exclusive and engine(L). Same rules as `open_season` (`engine_api_safe_updates.sql:132` +
`engine_swings.sql:80-92`), keyed to the league and the frozen week:

1. `v_seed := cfg('POOL_SEED_CASH')` (global, owner decision); `band_bps`, `band_up_bps`, `step_seconds` from `engine_config`.
2. Require 2-10 approved tickers in the week (XT409 otherwise).
3. `insert into seasons (league_id, week_id, starts_at, ends_at, status) values (L, w, p_starts, p_ends, 'open')` (number per league by trigger).
4. Upsert `market_state(L)`: `season_id`, `last_step_no = floor(epoch(greatest(now(), p_starts))/step)`, `last_step_at = now()`, `last_catchup = null`; `version`, `engine_enabled`, `halted`, `event_since_step` kept (new row: version 0, enabled, not halted). Must precede the pool insert (the tick trigger needs the row).
5. Pools `(league_id, ticker_id, season_id, cash = seed, coins = div(seed*10^6, start_price), seed_*, rot_net 0, rot_limit = div(seed*band_bps,10000), rot_up_limit = div(seed*band_up_bps,10000), ema_* = seed/coins, ema_at = now())` for every approved ticker of the week.
6. Seed ledger rows `(league_id, season_id, ticker_id, 'seed', ...)`.
7. `engine_secret (league_id, season_id, gen_random_bytes(32))`.
8. `perform grant_wallet(p.user_id, v_season) from public.profiles p where p.league_id = L`.

### 6.3 `league_reset(p_league, p_now)`

```sql
perform xtal_private.lock_season(p_league, true);
perform xtal_private.lock_engine(p_league);
select * into l from public.leagues where id = p_league for update;
select * into w from public.weeks where ends_at > p_now order by ends_at limit 1;
if not found then return {league, action:'none', reason:'WEEK_NOT_READY'}; end if;
if l.status = 'paused' and l.resume_at is not null and w.starts_at >= l.resume_at then   -- resume mode 'next_reset'
  update public.leagues set status = 'active', resume_at = null, status_changed_at = p_now where id = p_league;
  l.status := 'active';
end if;
if l.status <> 'active' then return {league, action:'none', reason:'LEAGUE_' || upper(l.status)}; end if;   -- paused leagues are skipped
select * into v_old from public.seasons where league_id = p_league and status = 'open' for update;
if found then
  if p_now < v_old.ends_at then return {league, action:'none', reason:'NOT_DUE', season_id, ends_at}; end if;
  insert into public.leaderboard_history (league_id, season_id, user_id, pct_return_bps, rank)
    select p_league, v_old.id, s.user_id, s.pct_return_bps, s.rank
      from xtal_private.season_standings(v_old.id) s where s.rank is not null;
  insert into xtal_private.price_candles (league_id, season_id, ticker_id, hour, open_e8, high_e8, low_e8, close_e8, ticks)
    select p_league, v_old.id, ... from xtal_private.price_ticks pt
     where pt.league_id = p_league and pt.season_id = v_old.id ...;   -- same aggregation as accounts_and_polling.sql:148-155
  delete from xtal_private.price_ticks where league_id = p_league and season_id = v_old.id;
  update public.seasons set status = 'closed', closed_at = p_now where id = v_old.id;
elsif l.opens_at is not null and w.ends_at <= l.opens_at then
  return {league, action:'none', reason:'OPENS_LATER', opens_at};   -- first season only in the week that ends after opens_at
end if;
if exists (select 1 from public.seasons where league_id = p_league and week_id = w.id) then
  raise exception 'WEEK_TAKEN: league % already has a season in week %', p_league, w.id;   -- rolls the close back
end if;
v_new := xtal_private.open_league_season(p_league, w.id, greatest(p_now, coalesce(l.opens_at, p_now)), w.ends_at);
perform xtal_private.refresh_leaderboard(p_league);
return {league, action: case when v_old.id is null then 'opened' else 'reset' end, closed_season_id, new_season_id, starts_at, ends_at};
```

LC on the split night (activated with `opens_at = 2026-11-09 15:00` by runbook step 3): no open season; week 3 ends
`2026-11-16 02:00` > `opens_at`, so LC Season 1 opens PENDING with `starts_at = 2026-11-09 15:00:00+00`. Mid-week the
same call returns `LEAGUE_PAUSED` every hour before activation, and `OPENS_LATER` after it (current week ends
`2026-11-09 02:00` < `opens_at`). If activation never happened (M8 not applied), LC stays paused through the Sunday
reset and home resets alone.

### 6.4 `apply_league_moves(p_now)`

For each planned move with `applied_at is null and cancelled_at is null and effective_at <= p_now` (FOR UPDATE):
require the player's profile to be in `from_league` and `from_league` to have no open season with
`ends_at > effective_at` (trading in the old league is over); `update profiles set league_id = to_league` (allowed by
the immutability trigger only for this row); delete every `friendships`, `friend_requests` and `player_blocks` row
between the player and anyone outside `to_league` (so no home username ever shows in his LC lists); set
`applied_at = p_now`. His money rows, history, trade requests, presence and notices are left as they are (they keep
their old `league_id`, and every reader filters by the current league). A move takes effect only at a week boundary
(3.6): every week's ticker list is new `tickers` rows (6.1), so his old league's holding rows never share a
`(user_id, ticker_id)` key with anything he trades in the new league. Any failure aborts the whole step and blocks
every league's reset that hour (6.5); the remedy is in 12.3.

### 6.5 Transactions: procedure first, fallback ready

Primary (pg_cron command is exactly `call xtal_private.season_clock_run()`, nothing else in the string):

```sql
create procedure xtal_private.season_clock_run() language plpgsql as $$   -- no SET clause: it would forbid COMMIT
declare r record; v_week jsonb; v_res jsonb; v_msg text;
begin
  perform set_config('search_path', '', true); perform set_config('lock_timeout', '10s', true);
  begin v_week := xtal_private.ensure_week(now());
  exception when sqlstate 'XT409' then
    get stacked diagnostics v_msg = message_text;
    insert into xtal_private.admin_alerts (kind, detail) values ('reset_blocked', jsonb_build_object('message', v_msg));
    v_week := null;
  end;
  commit;
  if v_week is null then return; end if;
  perform set_config('search_path', '', true);
  begin perform xtal_private.apply_league_moves(now());
  exception when others then
    get stacked diagnostics v_msg = message_text;
    insert into xtal_private.admin_alerts (kind, detail) values ('reset_blocked', jsonb_build_object('reason', 'LEAGUE_MOVE_FAILED', 'message', v_msg));
    commit; return;                      -- no league resets this hour: a home grant for a player who must move would be permanent
  end;
  commit;
  for r in select id, slug from public.leagues order by id loop
    perform set_config('search_path', '', true); perform set_config('lock_timeout', '10s', true);
    begin
      v_res := xtal_private.league_reset(r.id, now());
      if v_res->>'action' in ('reset', 'opened') then
        v_res := v_res || jsonb_build_object('invariants', xtal_private.run_invariant_check(r.id));
        if (v_res->'invariants'->>'ok')::boolean then
          update xtal_private.market_state set halted = false, halt_reason = null, halted_at = null
           where league_id = r.id and halt_reason = 'reset_failed';
        end if;
      end if;
      insert into xtal_private.job_heartbeat (job, last_ok_at, last_result) values ('reset:' || r.slug, now(), v_res)
        on conflict (job) do update set last_ok_at = excluded.last_ok_at, last_result = excluded.last_result;
    exception when others then
      get stacked diagnostics v_msg = message_text;
      insert into xtal_private.market_state (league_id, version, last_step_no, halted, halt_reason, halted_at)
        values (r.id, 0, 0, true, 'reset_failed', now())
        on conflict (league_id) do update set halted = true, halt_reason = 'reset_failed', halted_at = now()
         where not xtal_private.market_state.halted;
      insert into xtal_private.admin_alerts (kind, league_id, detail) values ('reset_failed', r.id, jsonb_build_object('message', v_msg));
      insert into xtal_private.job_heartbeat (job, last_error, last_error_at) values ('reset:' || r.slug, v_msg, now())
        on conflict (job) do update set last_error = excluded.last_error, last_error_at = excluded.last_error_at;
    end;
    commit;                              -- outside the exception block, as plpgsql requires
  end loop;
  insert into xtal_private.job_heartbeat (job, last_ok_at, last_result) values ('season_clock', now(), '{"mode":"procedure"}')
    on conflict (job) do update set last_ok_at = excluded.last_ok_at, last_result = excluded.last_result;
  commit;
end $$;
```

Fallback (today's command, unchanged: `set statement_timeout = '120s'; select xtal_private.run_job('season_clock')`):
`season_clock()` runs the same steps in one transaction, each league inside a `begin ... exception` subtransaction
with the same halt-and-alert handler. A failing league rolls back alone; the other league's reset commits with the
job. Only an outer failure (statement timeout, which `when others` does not catch) rolls everything back; the next
`:01` retries.

M5 schedules the fallback (zero change to the cron strings). The procedure is switched on by the runbook (12.1,
step 4) only after the hosted probe proves that pg_cron runs a `CALL` with `COMMIT`. The invariants job follows
the same pattern (`call xtal_private.invariants_run()` vs today's `run_job('invariants')`).

Retry semantics: `ensure_week` is a no-op once the week exists; applied moves are skipped; a reset league returns
`NOT_DUE`; a failed league (rolled back, halted `reset_failed`) retries each hour and its halt is cleared by the first
successful reset whose invariant check is clean; a paused league is skipped every hour; LC's first season, once
created, is `NOT_DUE`.

### 6.6 `check_invariants(p_league)`

The current body (`comeback_floor.sql:82-191`) with every CTE scoped: `season_totals` over `seasons where league_id = L`
(sums by `season_id`, league-unique); `v_wallets` = wallets of L full join ledger user sums of L; `v_start`,
`v_comeback_claims` (ledger `comeback` rows of L full join `comeback_claims` of L); `v_pools` = pools of L full join
`ledger where league_id = L and ticker_id is not null group by ticker_id` on `ticker_id`; `v_seeds` joins seed rows on
`(league_id, ticker_id)`; `v_holdings` = holdings of L full join ledger `(user_id, ticker_id)` sums of L; `v_coins` =
pools of L left join holdings on `(league_id, ticker_id)`; `v_negative` per table filtered to L; `v_single_open` =
`seasons where league_id = L and status = 'open' having count(*) > 1`; `v_engine_steps` and `v_rot_net` on ledger of
L. Cross-league agreement (a ledger row's season, a holding's pool and wallet in the same league) is enforced by the
composite FKs of 2.2, so it costs no extra scan here.

## 7. Pause, halts, school hours, `LEAGUE_PAUSED`

### 7.1 `admin_set_league_status(p_league, p_status, p_mode)`

Locks: season(L) exclusive → engine(L) → leagues(L) FOR UPDATE.

- `'paused'`: `status = 'paused'`, `resume_at = null`. No other write: the league's seasons, pools, wallets, holdings,
  ledger, ticks, standings and `market_state` stay byte-identical (advance_market's paused exit writes nothing; the
  reset skips it; lazy leaderboard refresh skips it). Reads keep working (`launch_season_ready` accepts a paused
  league's season even past `ends_at`). Trades, quotes and claims: `LEAGUE_PAUSED`.
- `'active'` on a league that has never had a season (LC before its first reset): refused with `LEAGUES_NOT_READY`
  (XT409) while any `public`/`xtal_private` column named `league_id` still has a default or `lock_season`'s body does
  not yet take the two-arg key (`pg_get_functiondef` contains `730542101, p_league`), i.e. before M8; this is what
  makes M8 the gate of the split (section 1, point 5). Also refused with `OPENS_AT_REQUIRED` while `opens_at` is null,
  so a first season never opens at an unplanned reset time. Otherwise `status = 'active'`, `resume_at = null` and
  nothing else (its `market_state` row, season and pools are created by its first `open_league_season`).
- `'active'`: if L's open season is still in its window, `status = 'active'`. If it missed a reset (`now() >= ends_at`):
  mode `'continue'` sets `seasons.ends_at` to the current week's `ends_at` (same pools and tickers, ends at the next
  shared boundary; requires the current week row, else `WEEK_NOT_READY`); mode `'next_reset'` keeps `status = 'paused'`
  and sets `resume_at = now()`, so the first reset whose week starts after it reactivates and resets the league fresh.
  Every activation sets `market_state(L)`: `last_step_no = current step`, `last_step_at = now()`, `last_catchup = null`
  (no catch-up burst).
- `'archived'`: like paused, and joins with its codes are rejected; never reset again. Its existing players are
  stranded (profiles are immutable), so archiving is never a rollback step; calling a league off is `'paused'`.

### 7.2 Halts

`TRADING_HALTED` (global, `public.config`) stays the owner-only all-leagues kill switch: written only by
`admin_set_trading_halted` (`staff_trading`, `admin.ts season halt --all`); it still drives the site-wide paused
screen (`server_site_status`). Per-league halts live on `market_state(L).halted` with `halt_reason`: `invariant`
(`run_invariant_check(L)`, which also sets `market_state.engine_enabled = false` for L only), `reset_failed` (season
clock), `manual` (`admin_set_league_halted`). Trades and claims answer `TRADING_HALTED` for either kind; the cards
show "Trading halted".

### 7.3 School hours per league

Settings are `leagues.school_hours_enabled`, `school_close_start_min`, `school_close_end_min`, `school_days`
(home copied from config in M1: on, 465, 855, 31; lc off). Every consumer passes the league: `advance_market` (no
movement, closure not market time), trade and claim (`MARKET_CLOSED`), `engine_day_events` (window starts after the
closure on school days), `engine_event_flags` (no warnings), `get_site_status` (closed screen for that viewer),
`server_site_status` (anonymous rule of 3.3).

Changing the settings goes through one function, created in M1 (two hand-written UPDATEs of `leagues(L)` and
`market_state(L)` in one batch would deadlock with in-flight trades, 4.2):

```sql
create function xtal_private.admin_set_school_hours(p_league integer, p_enabled boolean,
    p_start_min integer default null, p_end_min integer default null, p_days integer default null) returns jsonb
language plpgsql set search_path = '' as $$
declare
  v_step bigint := floor(extract(epoch from now()) / (select step_seconds from xtal_private.engine_config))::bigint;
  l public.leagues%rowtype;
begin
  perform xtal_private.lock_season(p_league, true);   -- no trade or claim of L is in flight (they hold it shared)
  perform xtal_private.lock_engine(p_league);
  update public.leagues
     set school_hours_enabled = coalesce(p_enabled, school_hours_enabled),
         school_close_start_min = coalesce(p_start_min, school_close_start_min),
         school_close_end_min = coalesce(p_end_min, school_close_end_min),
         school_days = coalesce(p_days, school_days)
   where id = p_league returning * into l;               -- the table's CHECKs refuse a bad window or mask
  if not found then raise exception 'league % not found', p_league; end if;
  -- The recomputed day schedule's earlier events never ran: restart event anchoring for this league only.
  update xtal_private.market_state set event_since_step = v_step where league_id = p_league;
  -- While no other league has a season, home is the whole market and the pre-M2 engine reads only the global
  -- anchor: set it too, exactly as today's procedure does (ENGINE_OPS.md:39-44). Never after the split.
  if not exists (select 1 from public.seasons s where s.league_id <> p_league) then
    update xtal_private.engine_config set swing_event_since_step = v_step, updated_at = now() where true;
  end if;
  return jsonb_build_object('league', l.slug, 'enabled', l.school_hours_enabled, 'startMin', l.school_close_start_min,
                            'endMin', l.school_close_end_min, 'days', l.school_days, 'eventSinceStep', v_step::text);
end $$;
revoke all on function xtal_private.admin_set_school_hours(integer, boolean, integer, integer, integer)
  from public, anon, authenticated, service_role;
```

Operator procedure (replaces `docs/ENGINE_OPS.md:32-44`, shipped with M1; same timing advice as today: change it in
the evening): `select xtal_private.admin_set_school_hours(1, false);` for a holiday week, `(1, true)` to switch back;
after the deploy, `admin.ts school-hours home off|on [--start 07:45 --end 14:15 --days 31]`.

### 7.4 `LEAGUE_PAUSED` end to end

DB: `raise_code('LEAGUE_PAUSED')` in trade and claim, `{ok:false, code:'LEAGUE_PAUSED'}` in quote.
`lib/server/http.ts:7-14`: add `'LEAGUE_PAUSED'` to `BUSINESS_CODES` (409; otherwise reads/quote/comeback would map it
to 503 and `/trade` to `TRADE_REJECTED`). Frontend: `lib/wire-api.ts:19` messages and `lib/api.ts:13-16` messages
`LEAGUE_PAUSED: "Trading is paused right now."`; `lib/pending-trade.ts:9-11` add it to `definite`;
`components/live-trade-ticket.tsx:135` and `:205` treat it like `TRADING_HALTED`. Season status for a paused league is
`halted` (no wire change).

## 8. Join and invites

- League comes only from the redeemed code (3.5 join trigger). Metadata is never read for the league;
  `strip_invite_code` (`M/20261028003720_invite_hardening.sql:11`) is unchanged.
- LC codes: `LC` + 6 characters of the existing alphabet (`A-H J-N P-Z 2-9`, `schema.sql:51-53`), so they still pass
  the column check `^[A-HJ-NP-Z2-9]{8}$`, the trigger's format check, and the join route's check
  `app/api/xtal/join/route.ts:30`, which already accepts them (L and C are in the alphabet). Keep the route regex; add
  a comment and a test (13.12). The `invite_code_prefix` trigger (2.4) guarantees an lc code starts with `LC` and a home
  code never does (new codes only).
- Generation: `xtal_private.admin_create_invites(p_league, p_count, p_batch)` (3.5). `backend/scripts/admin.ts`
  `invites` (`:97-136`) requires `--league home|lc` and calls it instead of `randomCode()` (`:60`) plus a direct
  insert; `invites-revoke/-expire/-report/-status` (`:141-177, :218-228`) take `--league` and filter by it; `players`
  (`:181-216`) shows the league.
- Existing codes: all home (M1 default). Home codes that already start with `LC` (preflight count; expected 0-1) stay
  valid home codes; the league comes from the row, never from the prefix.
- Beta paths: the beta join branch is removed (dead since `2026-11-02 02:00 UTC`); `server_prepare_beta_slot` etc.
  stay closed (`BETA_CLOSED`); beta and scrubbed profiles are home (M1 default); beta history stays hidden by the
  seasons policy.
- Joining a paused league is allowed (wallet granted in its open season); an archived league rejects joins.

## 9. Player reads and social: leak paths closed

| Path | Closed by |
|---|---|
| Direct table reads with a copied JWT | RLS (5) |
| `get_snapshot`, `get_market` (version, ticks, pools, me, events, regime, catch-up) | league season, `market_state(L)`, `price_ticks.league_id` (3.3) |
| `get_ticks(ticker id)`, `get_chart(ticker id)` (ids shared between leagues) | league + L's open season (3.3) |
| `get_candles(season id)`, `get_leaderboard(season id)`, `get_my_trades(season id)` | a season outside L = empty (3.3) |
| `get_seasons`, `get_profile` history | league filter; a moved player sees only his current league's history |
| `get_cash_leaderboard` | league wallets |
| `find_player` | same league only, else `null` |
| `friend_action` | request/accept/block across leagues: `PLAYER_UNAVAILABLE` |
| `get_friends` | other party in the actor's league only; the split deletes every cross-league social row |
| presence | players never read it; `staff_online(L)` |
| trade feeds | no player feed exists; `staff_trades(L)`; any future feed (docs/GLOBAL_TRADES_HANDOFF.md) must filter `ledger.league_id` |
| notices, banner, LOSI notice | `league_id` null or = L; existing ones backfilled to home; rows written by the old writers between M1 and M6 are home (`DEFAULT 1`); M6 backfills any null to home and M8 checks none is left |
| school-hours notice and texts outside the DB | Rules page and closed screen show them only to signed-in viewers of a school-hours league; signed-out visitors never get the closed screen after LC's first season (3.3, 11) |
| staff panel reads by a moderator | moderator limited to `p_league_id = 1` in the DB (3.5) |
| `launch_queue_status` | same-league counts |
| `get_league_summary` | no usernames, no ids, averages only at 5+ players (10) |
| staff broadcasts | no author field anywhere ("XTAL") |

Accepted residuals (no usernames): global identity ids (`ledger.id` receipts, `seasons.id`, `tickers.id`) let a player
infer the other league's activity volume; global usernames mean a signup with a taken name fails (the join route's
single generic error hides why).

## 10. `get_league_summary()`

```sql
create function public.get_league_summary() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_uid uuid := auth.uid();
begin
  if v_uid is null or not exists (select 1 from auth.sessions s where s.id::text = (auth.jwt()->>'session_id') and s.user_id = v_uid) then
    perform xtal_private.raise_code('NOT_AUTHENTICATED');
  end if;
  perform xtal_private.player_league(v_uid);
  return jsonb_build_object('leagues', coalesce((
    select jsonb_agg(jsonb_build_object(
             'slug', l.slug, 'name', l.display_name, 'color', l.color,
             'status', case when l.status <> 'active' then l.status
                            when s.id is null or now() < s.starts_at then 'pending' else 'open' end,
             'players', x.players::text,
             'top5AvgReturnBps', case when x.players >= 5 then x.top5::text end) order by l.id)
      from public.leagues l
      left join public.seasons s on s.league_id = l.id and s.status = 'open'
      cross join lateral (
        select count(*) as players,
               (select xtal_private.floor_div(sum(t.pct_return_bps), 5)
                  from (select c2.pct_return_bps from xtal_private.leaderboard_cache c2
                         where c2.league_id = l.id and c2.season_id = s.id
                         order by c2.rank, c2.pct_return_bps desc limit 5) t) as top5
          from xtal_private.leaderboard_cache c where c.league_id = l.id and c.season_id = s.id) x
     where l.status <> 'archived'), '[]'::jsonb));
end $$;
grant execute on function public.get_league_summary() to authenticated;
```

Players = ranked (non-suspended) players in the league's open-season cache. It never refreshes another league's cache
(a read by one league must not write the other), so a league nobody polls shows its last refresh. Route:
`GET /api/xtal/leagues` (`app/api/xtal/leagues/route.ts`, `hasSession`, `fromDbError`).

## 11. Frontend and tooling

| Where | Change |
|---|---|
| `lib/server/site-pause.ts:9-15` | `readViewerStatus()`: with a player session cookie, `userClient().rpc('get_site_status')`; else `secretClient().rpc('server_site_status')`; still fails closed |
| `lib/site-pause.ts:7-18` | `SiteStatus` gains `league?: {slug, name, color, phase, opensAt, schoolHours}`; parser validates it |
| `app/layout.tsx:23-31`, `app/api/site-status/route.ts:4-9` | use `readViewerStatus()`; pass `league` to `SitePause` and to a new `LeagueProvider` (`components/league-context.tsx`) |
| `components/site-pause.tsx:5-63` | closed screen (and its `SCHOOL_NOTICE` section, `:56-61`) only when the viewer's status says `closed`: for a signed-in viewer that means a league with school hours; for a signed-out visitor it can only happen before LC's first season (3.3), when home is the only market. As a second guard, the notice section renders only when `league?.schoolHours !== false`. New branch: `league.phase === 'pending'` renders `<LeagueCountdown>` instead of the children (with Sign out, Rules, Privacy, Support links) |
| NEW `components/countdown-clock.tsx` | the clock block of `components/prelaunch-preview.tsx:115-124` (wordmark, date line, time line, `countdownParts` grid), parametrized by instant and labels; `PrelaunchPreview` uses it unchanged in output |
| NEW `components/league-countdown.tsx` | `CountdownClock` with `league.name`, the opening date and "7:00 AM Pacific" formatted from `opensAt` in `America/Los_Angeles`; ticks from a server time base like `prelaunch-preview.tsx:37-58`; polls `GET /api/xtal/league` every 60 s (and on focus/visibility) and calls `router.refresh()` once `opensAt` passes. `lib/prelaunch.ts:6-14` `countdownParts` reused as is |
| NEW `app/api/xtal/league/route.ts` | `GET`: `hasSession`, `rpc('get_league')`, `ok({league})` |
| `components/brand.tsx:3-18` | optional league chip from `LeagueProvider` (`<span className="league-chip">` with `--league-color`), shown in every topbar that renders `Brand` (`trading-app.tsx:186`, `profile-page.tsx:136`, `friends-page.tsx:248`, `settings-page.tsx:109`, `inspect-ticker.tsx:28`, `live-account.tsx:94`) |
| `app/rules/page.tsx` | reads the viewer's league server-side (`readViewerStatus().league`; signed out = no league). Three school-hours texts depend on it: the notice section (`:15-17`, `SCHOOL_NOTICE`), the "Market hours" paragraph (`:25`, closed 7:45 AM to 2:15 PM on school days) and the big-move sentence (`:31`, "after 2:15 PM Pacific on school days"). League with school hours: today's texts, unchanged. League without (LC): no notice; "Market hours: your league's market is open every day."; big moves "between 8 AM and 9 PM Pacific". Signed out: no notice; "Market hours depend on your league; sign in to see yours."; the big-move sentence without times. LC players reach this page signed out from the sign-in page's Rules link, so signed-out text must carry nothing of home's |
| `lib/server/http.ts`, `lib/wire-api.ts`, `lib/api.ts`, `lib/pending-trade.ts`, `components/live-trade-ticket.tsx` | `LEAGUE_PAUSED` (7.4) |
| `lib/server/operator.ts:114-142` | every `STAFF_CALLS` entry and `operator_inspect` (`:65`) pass `p_league_id: 1` (`HOME_LEAGUE_ID`) until Part C's switcher; validators unchanged |
| `app/api/cron/invariant-check/route.ts:11-17` | log failing league slugs from `data.leagues`; 500 if any |
| `app/api/cron/weekly-reset/route.ts:10-16` | report per-league results; stays unscheduled (`vercel.json` has only invariant-check and beta-cleanup) |
| `app/api/xtal/join/route.ts:30` | regex unchanged (accepts `LC...`); comment |
| `backend/scripts/admin.ts` | `--league` on invites (8), `invites-report` (`admin_invite_report(league, batch)`), `season start-first|status|halt|resume` (per league; `halt --all` = global; `start-first` passes `p_ends_at` explicitly, null for "the current week"), `check` (per league or all), `engine on|off` (per league; `--all` = global switch), `engine status` (`:390-392`: today's scalar `(select last_step_at from market_state)` fails with two rows after the split and `engine_regime()` is dropped in M8; prints the global config plus, per league, `market_state` flags, `engine_regime(l)`, `last_step_at` and `engine_errors` of the last day), `players overlap` (`admin_trade_overlap(league, season, 3)`), `export-trades` (`:409`), `players`; new `league list|pause|resume [--mode continue|next_reset]|archive|opens-at|move --user U --to SLUG --at ISO [--repeat]` and `school-hours SLUG on|off [--start HH:MM --end HH:MM --days MASK]` (7.3). `market seed` (`:326-353`): `--suggest` and its count query are removed (the query reads `tickers.season_id`, dropped in M8, and a per-league player count is the dropped rule-7 formula); only `market seed XT` remains, the explicit-amount UPDATE of the global `POOL_SEED_CASH` with the existing positive check, and its help says one seed applies to every league. Until the deploy ships this file, today's commands run on the compat wrappers (3.8) |
| `backend/scripts/perf-seed.ts:17,23`, `restore-rehearsal.ts:22-44`, `provision-staff-local.ts` | school hours via `leagues`; fingerprint adds `leagues`, `weeks`, `league_moves`; seeding per league |
| Docs | `ENGINE_OPS.md` (school hours: shipped with M1, 7.3; halts, engine switches, jobs, procedure: with the deploy), `ENGINE_SPEC.md:206-207` (lock order), `BACKEND.md:53-54` (2-10 tickers), `PRIVACY_AND_RECOVERY.md:84` (per-league halts), `backend-contract.md` (`LEAGUE_PAUSED`, `get_league`, `get_site_status`, `get_league_summary`, `player.league`) |

## 12. Sunday split runbook and rollback

### 12.1 Before (by Sat 7 Nov)

0. Preconditions: tonight's release and Part A (`20261104074109`) applied and verified on production (section 0).
1. Backup: `cd backend && XTAL_DATABASE_URL=... ./scripts/backup.sh` (Free plan: no other copy exists,
   `docs/PRIVACY_AND_RECOVERY.md:90-108`). Repeat right before M1 and on Sunday afternoon.
2. For each of M1..M7 (night, section 1 windows; any number per night, in order): run its read-only check
   `supabase/preflight/leagues_<n>_check.sql` against production (no pin mismatch, data preflights clean), apply it,
   then `select xtal_private.check_invariants();` = `[]`; its down file (12.4) is the way back. The `ENGINE_OPS.md`
   school-hours change goes live with M1. Deploy the app (and start using the new `admin.ts`) after M7. Apply M8 (same
   check first) no earlier than a full day after the deploy; it has no down file.
3. Activate LC, only after M8's postflight passed (the database refuses earlier, 7.1):
   `npx tsx scripts/admin.ts league opens-at lc 2026-11-09T15:00:00Z --yes` (`admin_set_league_opens_at(2, ...)`), then
   `npx tsx scripts/admin.ts league resume lc --yes` (`admin_set_league_status(2, 'active')`). If M8 is not in by
   Sunday 17:00, skip steps 3, 5 and 6: home resets alone and the split moves to the next Sunday.
4. Cron probe (owner-approved, harmless):
   ```sql
   create table xtal_private.cron_probe (n int, at timestamptz default now());
   create procedure xtal_private.cron_probe_run() language plpgsql as $$
   begin insert into xtal_private.cron_probe (n) values (1); commit; insert into xtal_private.cron_probe (n) values (2); commit; end $$;
   select cron.schedule('xtal-cron-probe', '* * * * *', 'call xtal_private.cron_probe_run()');
   -- two minutes later:
   select status, return_message from cron.job_run_details
    where jobid = (select jobid from cron.job where jobname = 'xtal-cron-probe') order by start_time desc limit 2;
   select n, count(*) from xtal_private.cron_probe group by n;     -- both 1 and 2, status 'succeeded'
   select cron.unschedule('xtal-cron-probe'); drop procedure xtal_private.cron_probe_run(); drop table xtal_private.cron_probe;
   ```
   If it succeeded: `select cron.schedule('xtal-season-clock', '1 * * * *', 'call xtal_private.season_clock_run()');`
   and `select cron.schedule('xtal-invariants', '31 * * * *', 'call xtal_private.invariants_run()');`. Otherwise keep
   the fallback commands.
5. Plan the move, typing the username from the owner's private notes (it never goes into the repository, a commit
   message or a shared log): `npx tsx scripts/admin.ts league move --user <moved player> --to lc --at
   2026-11-09T02:00:00Z --yes` (`admin_plan_league_move`; refused while LC is not active). Check:
   ```sql
   select p.username, p.league_id, m.* from xtal_private.league_moves m join public.profiles p using (user_id);  -- 1 row, 1 -> 2, applied_at null
   select slug, status, opens_at, code_prefix, school_hours_enabled from public.leagues order by id;
   -- home active null null true; lc active 2026-11-09 15:00:00+00 LC false
   select count(*) from public.tickers where week_id is null and approved;   -- 0 = reuse last week's list; else 2-10
   ```
6. LC codes: `npx tsx scripts/admin.ts invites --league lc --batch lc-1 --count N --target nabjcpynsvmafijknawd`.
   Early LC signups get an LC profile, no season, and the countdown.

### 12.2 The split

Sunday 8 Nov 18:01 PST (02:01 UTC), automatic: week 3 frozen → move applied (profile 2, cross-league social rows
deleted) → home: Season 1 closed (history includes the moved player as a home row), Season 2 opened (home profiles
only, 1,500 XT pools) → lc: Season 1 opened PENDING (`starts_at 2026-11-09 15:00`), pools seeded at 1,500 XT, LC
profiles granted → invariants per league.

Checks at 18:05 PST:

```sql
select l.slug, s.id, s.number, s.status, s.starts_at, s.ends_at, s.week_id
  from public.seasons s join public.leagues l on l.id = s.league_id where s.status = 'open' order by l.id;
-- home number 2, starts ~02:01Z; lc number 1, starts 2026-11-09 15:00Z; both end 2026-11-16 02:00Z, same week_id
select league_id, count(*), min(seed_cash), max(seed_cash) from public.pools
 where season_id in (select id from public.seasons where status = 'open') group by 1;   -- same count, 150000 each
select p.league_id, m.applied_at from xtal_private.league_moves m join public.profiles p using (user_id);  -- 2, set
select w.league_id, count(*) from public.wallets w join public.seasons s on s.id = w.season_id and s.status = 'open' group by 1;
select xtal_private.check_invariants(1), xtal_private.check_invariants(2);               -- [], []
select league_id, halted, halt_reason, last_step_no, version from xtal_private.market_state order by 1;   -- not halted
select * from xtal_private.admin_alerts where created_at > now() - interval '1 hour';    -- none
select jobname, status, start_time from cron.job_run_details d join cron.job j using (jobid)
 where j.jobname = 'xtal-season-clock' order by start_time desc limit 1;                  -- succeeded
```

Leak spot-check as the moved player (SQL session with `request.jwt.claims` set to his user id, taken from
`league_moves`, and a live session id, the way `backend/tests/helpers.ts:62` `asUser` does): `get_friends()` has no home player; `find_player('<owner
username>')` is null; `get_league()` phase `pending`; `get_seasons()` lists only LC Season 1.

Monday 07:00 PST: LC opens by its season's `starts_at`. First LC poll: no catch-up (market time starts at
`starts_at`). Check at 07:05: `select type, count(*) from public.ledger where league_id = 2 group by 1;` (no
`engine_catchup` row).

### 12.3 Rollback

- Before Sunday 18:00, to call the split off: `update xtal_private.league_moves set cancelled_at = now() where
  applied_at is null and cancelled_at is null;` and `select xtal_private.admin_set_league_status(2, 'paused');` (LC
  never opens; home runs exactly as today). Never `'archived'`: LC players who already joined with step-6 codes
  would be stranded, while `'paused'` is undone by step 3 later.
- The move failed at 18:01 (alert `reset_blocked` with reason `LEAGUE_MOVE_FAILED`; by design no league resets that
  hour, home included, 6.5): read the message. If it cannot be fixed within minutes, cancel the move
  (`update xtal_private.league_moves set cancelled_at = now() where applied_at is null and cancelled_at is null;`)
  and run `select xtal_private.run_job('season_clock');` (or wait for the next `:01`): every league resets, the
  player stays home and gets a home wallet. If he must still move, plan it for the next boundary (next bullet).
- After the split, to stop LC: `select xtal_private.admin_set_league_status(2, 'paused');` (instant, reads keep working).
- Home reset failed: home is halted `reset_failed`, alert written, retried at every `:01`; fix the cause; the first
  clean reset clears the halt; or `select xtal_private.admin_set_league_halted(1, false);` after a clean check.
- LC reset failed: same for league 2; home unaffected.
- Move the player back (needs an owner decision): plan 2 → 1 at the next week boundary,
  `npx tsx scripts/admin.ts league move --user <moved player> --to home --at <next weeks.ends_at> --repeat --yes`.
  The existing guards accept it (a week boundary; LC's season ends at it), the season clock applies it before any
  reset, LC's reset no longer grants him, home's reset grants him a normal wallet (no hand-run `grant_wallet`). His
  LC rows stay in LC and close with LC's season; the new week's tickers are new rows, so none of his LC holding rows
  shares a key with his home trades. A same-week move back is not supported: holdings are keyed
  `(user_id, ticker_id)` and both leagues trade the same ticker ids within a week, so his first home buy of a coin he
  holds in LC would update his LC holding row (home's pool pays coins out, LC's holdings stop matching LC's ledger,
  both leagues halt at the next `:31`). Until the boundary, pause LC if he must not trade there.
- A migration Mk (M1..M7) misbehaves before LC's first season: apply its down file (12.4), which restores M(k-1)'s
  exact functions and schema without touching rows; fix; re-apply. After LC's first season, or for M8: fix forward
  (pause LC if needed); restoring a dump would lose every trade since it was taken.
- Procedure misbehaves: reschedule the fallback commands (today's strings).
- Data damage: restore the Sunday afternoon backup (`PRIVACY_AND_RECOVERY.md:110-118`).

### 12.4 Down files (M1..M7)

Each of M1..M7 ships with `supabase/rollback/<same timestamp>_leagues_<n>_down.sql`, outside `supabase/migrations/`
so no tool applies it by accident. It is generated, not hand-written, from the database built through M(n-1): the
`pg_get_functiondef` text of every function Mn replaces, the definition of every function Mn drops (restored), a
`drop function` for every function Mn creates, and the reverse of Mn's DDL (M1: drop its triggers, functions, the new
indexes, constraints and composite FKs; restore the old PKs, uniques, single-column FKs and indexes, including
`seasons_one_open`, `ledger_one_seed_per_ticker`, `pools_pkey (ticker_id)` and `price_candles_pkey (ticker_id, hour)`;
drop the `league_id`, `week_id`, `holdings.season_id` and new `market_state` columns, which is metadata only and fires
no row trigger on the append-only ledger; drop `league_moves`, `weeks`, `leagues`; restore the `SCHOOL_*`-reading
function bodies; M6: swap `engine_target_override`'s PK back and restore the `notices`/`announcements` defaults).
Each down file has its own md5 preflight (the live bodies must be exactly Mn's, so it never runs on anything else)
and refuses when any row has `league_id <> 1` (valid only before LC's first season). Rehearsal on the local
production copy, for every n: up, suite, down, fingerprints equal to the M(n-1) build, up again, suite (test 14).

## 13. Test plan

Harness changes (`backend/tests/helpers.ts`): `wipe` (`:108-138`) also truncates `public.weeks`,
`xtal_private.league_moves`, deletes `market_state` rows other than league 1 and resets league 1's new columns, resets
`leagues` to test defaults (both active, `opens_at` null, `resume_at` null, school hours off); `TEST_CONFIG` (`:99-106`)
loses the `SCHOOL_*` keys; `addCode(c, code, league = 1)` (lc codes get the prefix); `addPlayer(c, name, {league})`;
`freshSeason(c, n, {league})` uses `admin_start_first_season(league, now() + 1 hour)` (`:235-241`); new
`freshLeagues(c, n)` (home, then lc with `p_ends_at = null`: same week, same tickers); `endWeekNow(c)` moves both the
current week and the open seasons into the past (replaces `season.test.ts:22`); the launch-function count in
`setLaunchClock` (`:196`) is updated. Every existing suite runs unchanged on top (one league = today) except the
callers of a changed or dropped signature. Until M8 the compat forms keep un-updated callers working (so the suite
runs at every step of the rollout, test 14); after M8 an un-updated call fails with "function does not exist". The
list is every file that `grep -rlE "admit_launch_batch|launch_market_baseline|admin_start_first_season|admin_trade_overlap|admin_engine_set|admin_invite_report|engine_(step|catchup|apply|regime|event_flags)\(|weekly_reset|open_season\(|advance_market\(|market_season\(|refresh_leaderboard\(|staff_[a-z_]+\(|operator_inspect|SCHOOL_" backend --include=*.ts`
prints (excluding `node_modules`), which today is:

- tests: `helpers.ts`, `access.test.ts`, `access-matrix.test.ts`, `accounts.test.ts` (`:93` `admin_trade_overlap(null, 3)`
  becomes `(1, null, 3)`; with the old form gone it would otherwise fail, and with a defaulted new form it would have
  bound `p_league = null, p_season_id = 3`), `beta-fifth-slot.test.ts` (`:53`), `engine.test.ts`, `engine-glide`,
  `engine-rest`, `engine-retune`, `engine-swings`, `engine-v3`, `launch-rehearsal.test.ts` (delete the
  `admit_launch_batch` cases, `:123-246`: the function is dropped in M5; keep the rest), `lockdown.test.ts`,
  `market.test.ts` (`:88`, `:158`), `profile.test.ts`, `queue-beta-http.test.ts` (`:44`, `:81`), `season.test.ts`,
  `school-hours.test.ts`, `staff-panels.test.ts`, `operator*.test.ts`, `perf-equivalence.test.ts`;
- e2e: `e2e/support.ts` (`:27`), `e2e/security.spec.ts`;
- scripts: `perf-seed.ts` (`:31`, old `admin_start_first_season` and `engine_step` arities; needed for test 13),
  `engine-sim.ts`, `sim-swings.ts`, `upgrade-swings.ts`, `restore-rehearsal.ts` (remove the
  `cron.schedule('xtal_launch_queue_admit', ...)` line, `:144`: after M5 it would fail every minute in the rehearsal
  stack), `admin.ts` (section 11).

Every updated call passes the league explicitly (`admin_start_first_season(1, ...)`, `admin_trade_overlap(1, ...)`,
`engine_step(1, ...)`). League-scoped table hash used below:
`md5(string_agg(row::text, ',' order by row::text))` over each table of 2.2 filtered `league_id = X` (seasons, pools,
wallets, holdings, ledger, leaderboard_history, market_state, price_ticks, price_candles, leaderboard_cache,
engine_secret, engine_round_anchor, engine_target_override, comeback_claims).

| # | Required test | File: cases |
|---|---|---|
| 1 | Two leagues seeded | `backend/tests/leagues-world.test.ts`: both seasons share `week_id` and tickers; separate pools, each seeded at `POOL_SEED_CASH`; numbers per league (LC 1); 2 `market_state` rows; seed ledger rows per league; `check_invariants(1/2)` = `[]` |
| 2 | Trades in one never touch the other | `leagues-isolation.test.ts`: hash league 2, run trades, claims, engine steps, refreshes in league 1, hash unchanged; then the reverse |
| 3 | Isolation of every client function and table | `leagues-client-isolation.test.ts`: enumerate `pg_proc` functions executable by `authenticated`, fail on any function without a case; call each as an LC player and assert the response contains no home username, home season id or home receipt id; direct RLS reads (`set role authenticated` + claims) of the six granted tables return only league 2 rows |
| 4 | Cross-league trade by id refused | `leagues-isolation.test.ts`: LC paused across a reset and resumed `continue` (LC on week N, home on N+1): LC trade and quote of a week N+1 id → `TICKER_UNAVAILABLE`, no row written anywhere; shared id trades only L's pool; `get_my_trades`/`get_candles`/`get_leaderboard` with a home season id → empty |
| 5 | Engine isolation | `leagues-engine.test.ts`: engine on in both; steps in league 1 leave league 2's hash unchanged; same step numbers give different moves (different secrets); a glide in league 1 leaves `engine_round_targets(2, ...)` identical; `engine_errors` throttle per league; school closure of home does not stop LC |
| 6 | 100,000 mixed random trades, invariants per league | `leagues-stress.test.ts` (runs with `LEAGUES_STRESS=1`): 20 players per league, 16 connections, random buy/sell/claim/quote across both leagues with engine on; `check_invariants(1/2)` = `[]` every 10,000 and at the end; per-league closed-economy totals equal grants + comebacks + seeds |
| 7 | Forced reset failure in one league | `leagues-reset.test.ts`: test-only trigger on `public.seasons` raising for `league_id = 2`; run `season_clock()` and (where pg_cron allows in the stack) `call season_clock_run()`: home reset committed, LC old season still open, `market_state(2).halted` with `reset_failed`, alert with `league_id = 2`; drop the trigger, rerun: LC reset, halt cleared; rerun again: both `NOT_DUE` |
| 8 | Paused league byte-identical; no catch-up burst | `leagues-pause.test.ts`: pause LC; hash; in home: trades, engine steps, `endWeekNow` + reset; LC reads (`get_market`, `get_snapshot`, `get_leaderboard`, `get_profile`) succeed; LC hash unchanged and LC skipped by the reset; resume `continue`: `ends_at` = current week end, `last_step_no` = current step, `last_catchup` null; next LC polls add no `engine_catchup` ledger row. Also `next_reset`: stays paused until the next week, then reset fresh |
| 9 | `LEAGUE_PAUSED` with reads working | `leagues-pause.test.ts` (DB) and `trade-http.test.ts` (HTTP): trade 409 `LEAGUE_PAUSED`, quote `{ok:false, code:'LEAGUE_PAUSED'}`, comeback claim 409; snapshot/market/leaderboard/profile 200; `tests/trade-errors.test.ts` and `tests/pending-trade.test.ts`: message and definite handling |
| 10 | 30 clients per league, 5 minutes, no deadlocks, p95 | `backend/scripts/load-leagues.ts` (local only, from `load-engine.ts`): phase A 30 home clients, LC idle, 5 min; phase B 30 + 30, 5 min; report p50/p95 of home `get_market` and trades in both phases; assert `pg_stat_database.deadlocks` delta 0 and no `40P01`; target home p95 B ≤ 1.2 × A |
| 11 | Summary leaks nothing | `leagues-summary.test.ts`: key whitelist; no username or id anywhere in the JSON; 4 ranked players → `top5AvgReturnBps` null; 5+ → equals the hand-computed floor average; calling it from league 1 does not change league 2's cache |
| 12 | Code → league, reuse fails | `join.test.ts` + `join-http.test.ts`: an lc code (prefix `LC`) makes an lc player, a home code a home player; reuse of either fails; `raw_user_meta_data` with a league is ignored; an lc code inserted without the prefix (or a home code with it) fails `INVITE_PREFIX`; route accepts `LC` codes; archived league rejects; `admin_create_invites` prefix and alphabet |
| 13 | Part A timings do not regress | `backend/scripts/perf-profile.ts` on the local perf dataset (`perf-seed.ts`), compared with the Part A after-report: every profiled function p95 within +10%; `perf-equivalence.test.ts` still equal on one league; `season_standings` per league equals a hand computation on the two-league world |
| 14 | Safe to stop after any file (section 1, point 6) | `backend/scripts/leagues-rollout.ts` (local only, on the production copy): for k = 0..8, a fresh database built through Mk (k = 0: today) with the `admin.ts` and cron command of that stage; move the week into the past and run the cron command (`run_job('season_clock')`): home reset normally (new season with `week_id`, frozen tickers with `week_id`, pools at `POOL_SEED_CASH`, wallets granted, history and candles written), `TRADING_HALTED` = 0, `check_invariants()` = `[]`, LC has no season and no `market_state` row; then one home trade, `get_market`, a join with a home code, a banner and a broadcast through the panel's signatures of that stage (stored `league_id = 1`), and today's `admin.ts` commands `engine off/on`, `season start-first` (on a wiped copy), `invites`, `invites-report`, `players overlap --season N`. For k = 1..7 also up, down (12.4), fingerprints = the k-1 build, up. For k < 8: `admin_set_league_status(2, 'active')` → `LEAGUES_NOT_READY`, `admin_plan_league_move` into LC → refused; for k = 8 both succeed |

Decisions covered as well:

| Decision | Test |
|---|---|
| LC codes start with `LC` | 12 above |
| School hours per league | `school-hours.test.ts`: home closed (window around now): home trade `MARKET_CLOSED`, home engine idle, LC trades and moves; `get_site_status` closed for home viewers only; anonymous `server_site_status` closed with only home having a market, and never once LC has a season (LC active or paused); `engine_day_events` window shift only for home; `admin_set_school_hours` writes the league and its `event_since_step`, sets the global anchor only while no other league has a season. `load-leagues.ts` (test 10) adds a phase that toggles `admin_set_school_hours(1, ...)` 100 times during 30 trading home clients: no `40P01` |
| LC sees no home school-hours text | `tests/rules.test.ts` and `tests/site-pause.test.ts`: signed out and LC viewer: no `SCHOOL_NOTICE` line, no "7:45", "2:15" or "school days" anywhere on the Rules page; home viewer: today's text; closed screen with the notice only for `closed` with a school-hours league |
| Moderator stays on home | `staff-panels.test.ts`: as the moderator, `staff_overview(2)`, `staff_trades(2, 50)`, `staff_set_banner(2, ...)`, `staff_clear_banner(2)` → `DENIED` (no audit row, no banner); league 1 unchanged; the owner gets league 2 |
| Countdown | DB (`leagues-reset.test.ts`): LC with `opens_at` in the future returns `OPENS_LATER` in an earlier week and opens PENDING in the week ending after it, `starts_at = opens_at`; `get_league` phase `pending` with `opensAt`; first poll after `starts_at` applies no catch-up. Frontend: `tests/league-countdown.test.ts` (renders the clock from `opensAt`, refreshes at zero) and `tests/site-pause.test.ts` (pending branch) |
| Owner identity never cross-league | `leagues-client-isolation.test.ts`: the home owner-like account's username never appears in any LC response; `find_player` null; `friend_action` request/accept/block → `PLAYER_UNAVAILABLE`; after `apply_league_moves`, the moved player's friends/requests/blocks with home players are gone; staff broadcasts reach only their league and carry no author |
| Split mechanics | `leagues-split.test.ts`: planned move refused before `effective_at`, refused while the old league's season runs past it, refused into a paused league and at a non-boundary `effective_at`; at the boundary the clock moves the profile before the home grant (no home wallet in the new season, one LC wallet); his home history row exists in home; `LEAGUE_IMMUTABLE` for any other change; `row_league_check` rejects a home wallet for an lc profile. Move back: a second plan without `p_repeat` refused; with it, at the next boundary he gets a home wallet and no LC wallet, his old LC holding rows are untouched by his home trades, both leagues' invariants clean; a failed move blocks every reset until `cancelled_at` is set, then the next run resets every league |

## 14. Open risks and contradictions (what I chose)

0. **Added after this blueprint (4 Nov, 08:16-08:23 PT, owner requests), every builder must account for them:**
   (a) production's `SCHOOL_HOURS_ENABLED` is now 0 (closure off by owner request); M1's copy of the `SCHOOL_*`
   settings into `leagues` must copy the live value, so home starts with school hours off in production, and tests set
   it explicitly. (b) `20261104162356_owner_settings_pause.sql` adds `xtal_private.owner_accounts`,
   `xtal_private.owner_caller()`, `public.owner_controls()` and `public.owner_set_paused(boolean)` (owner's own pause
   switch in Settings; the owner account keeps the site while paused, `lib/server/owner.ts`, `app/layout.tsx`,
   `app/api/site-status/route.ts`). `owner_set_paused` calls `season_lock_key()` / `engine_lock_key()` (dropped in M8)
   and updates `market_state ... where true` for the baseline: rewrite it in M5 next to `admin_set_trading_halted` (it
   stays the global all-leagues pause; resume moves every league's baseline to now, through the lock wrappers), pin it,
   and keep `backend/tests/owner-pause*.test.ts` passing. The owner's Settings switch is global (both leagues).
1. Plan item 11 says school hours stay global; the owner's later correction (04:44 UTC) makes them per league. Chose
   per league (7.3).
2. Plan item 8 (seed per league) was an owner question; answered "keep 1500": global `POOL_SEED_CASH`, no per-league
   math (6.2). The map's rule-7 recommendations (`.partb_map.json` seasons area) are not implemented.
3. The map proposes composite FKs to `profiles(league_id, user_id)`; decision 9 forbids them (they would break the
   one-time move of a player whose history stays home). Chose market-side composite FKs plus `row_league_check` (2.2, 2.4).
4. The plan's build order (B2 reads before B3/B4) is reordered to engine → trade → reads with compat wrappers and lock
   wrappers (section 1), because the one-arg and two-arg advisory key spaces do not overlap.
5. `docs/ENGINE_SPEC.md:206-207` lock order (market_state before pools) contradicts the code
   (`engine_v2.sql:14-17`, `retire.sql:298-299`). Followed the code; the doc gets fixed.
6. `tickers.approved` is global: unapproving a live ticker stops it in every league. Kept as the one documented
   all-leagues ticker action, serialized through every league's season lock (3.2, rewritten in M3 with the trade).
7. M5 changes one mid-week failure mode: an invariant violation halts the league instead of setting the global flag
   and site-wide paused screen (section 1, M5 row). Trades are refused either way.
8. Hosted pg_cron transaction control is unverified. The fallback (subtransactions in one statement) is scheduled by
   default; the procedure is opt-in after the probe (12.1, step 4). In fallback mode an outer timeout rolls back every league
   (retried next hour).
9. Every earlier md5-pinned migration (`comeback_floor.sql:15-38`, `school_hours.sql:15-34`, `losi...sql:5-17`,
   `engine_retire...sql:23-41`, `perf_standings_profile.sql:14-26`) must never be re-run; `docs/PRODUCTION_PARITY.md`
   fingerprints change for every rewritten function.
10. Free plan, no backups: three dumps are part of the runbook; M1 rewrites indexes on `ledger` and `price_ticks`
    under `ACCESS EXCLUSIVE` (seconds); apply at night with `lock_timeout 3s`, retry if it times out.
11. A home code that already starts with `LC` stays a home code (1/1024 per code); the prefix check applies to new
    codes only (8).
12. LC with very few players against 1,500 XT pools: prices barely react to trades; engine moves dominate. Owner
    accepted (seed decision).
13. `get_league_summary` reads caches as they are; a league nobody polls shows its last refresh (10).
14. The owner panel is home-only until Part C (`p_league_id = 1` in `lib/server/operator.ts`); pausing LC in Part B is
    `admin.ts league pause lc`. Part C replaces `staff_role()` with league-scoped roles and adds `admin_actions`,
    `admin_create_invites` with TOTP, and the league switcher; the Part B staff signatures already take `p_league_id`
    first so Part C only changes the role check.
15. `quote_trade` still has no `MARKET_CLOSED` check (today's behavior, kept for mid-week parity); add it after the
    split if wanted.
16. Engine tunables (`engine_config`, including `band_bps` at season open and event settings) are shared by both
    leagues by design ("share code"); only `engine_enabled`, the event-anchor restart and school hours are per league.
17. `supabase/xtal_schema.sql` is stale; `docs/BACKEND.md:53-54` says 5-10 tickers but the code requires 2-10; both left
    for the docs pass (11).
18. The schedule is tight: M1..M7 on Wed..Fri nights, the deploy, a full day, M8 on Saturday night, LC activation
    after it. If M8 slips past Sunday 17:00, the database keeps LC closed and nobody moves (section 1, point 5); the
    split then happens at the 15 Nov reset and the owner must move LC's announced opening (`opens_at`).
19. The moderator is limited to home in the database until Part C (3.5). If the owner wants the moderator on LC
    before Part C, that is a new decision, not a configuration change.
20. Signed-out visitors no longer see the school-hours notice on the Rules page, and after LC's first season they
    never get the closed screen; home players see both after signing in (3.3, 11). Accepted so that nothing of home's
    reaches LC's signed-out players.
21. Between M1 and the deploy, today's `admin.ts invites` fails a whole batch (rolled back, loud) when a random code
    starts with `LC` (1 in 1,024 per code, about 1 batch in 10 of 100 codes); re-run it.
22. Down files (12.4) work only before LC's first season. After it, a misbehaving M1..M7 function is fixed forward;
    M8 is never undone. The zero-league staff wrappers live until M9 for the same reason (a Vercel rollback).
23. `admin_set_school_hours` also writes the global `engine_config.swing_event_since_step` while home is the only
    league with a season (so the pre-M2 engine sees today's restart); it never does once LC has a season.

## 15. Rejected review findings (and fixes adapted)

The 4 Nov review (money, isolation and apply lenses, 17 findings) was checked against the repository. Every finding
is correct in substance and has been fixed above; none is rejected outright. Two sub-claims are rejected, and five
fixes differ from the one proposed:

Rejected:

1. "run_job's season-clock halt has the same gap" (M3..M5, trades no longer FOR SHARE `TRADING_HALTED`): not a gap
   that matters. `run_job` writes `TRADING_HALTED` after any `season_clock` error (`engine_v2.sql:932` as restored by
   `restore_season_reset_safety_guard.sql:9-12`). When that error is a failed due reset, the open season is already
   past `ends_at` and every in-flight trade fails `SEASON_CLOSED` regardless (`engine_v2.sql:543-546`); in the rare
   not-due case (say a deadlock while waiting for the season lock) the halt is a precaution after a failed job, not a
   stop for unbalanced books, so a trade committing a moment after it is no different from one committing a moment
   before. M5 removes that write. The owner's halt, `admin_set_trading_halted`, already takes the season key
   exclusively today (`seasons_invariants.sql:232`), so it still waits for in-flight trades. Only the unapprove path
   had a real gap; it moved to M3 (3.2).
2. "Have the preflight write `pg_get_functiondef` to a `*_down.sql` file": a migration runs inside the database and
   cannot write repository files. The down files are generated at authoring time from the M(n-1) build and pinned
   (12.4), which gives the same result.

Adapted:

1. LC gate (the "M1 inserts lc as active" and "no migration is safe across a Sunday reset" findings propose two
   different gates): LC is inserted `paused` with `opens_at` null (as the second proposes), activated by a runbook
   step after M8, and the database enforces the order: activation is refused before M8 (`LEAGUES_NOT_READY`) and a
   move cannot be planned into a league that is not active. Activating LC as M8's last statement (the first proposal)
   would have hard-coded the opening and opened LC at an unplanned time if M8 slipped past 8 Nov.
2. `seasons.week_id`: kept nullable until M5 as proposed, plus a ticker-side fill trigger no finding asked for:
   without `tickers.week_id` on a season opened by the old `open_season`, the M3 trade (ticker by `week_id`),
   `launch_season_ready` and the tickers RLS would refuse every coin of that week.
3. Moving a player back: the proposal deletes the applied `league_moves` row and re-plans. That loses the record of
   a league change; instead the table has an id key, at most one pending move per player, and `p_repeat` for an
   owner-approved second move at a later boundary.
4. Anonymous closure: of the two proposed options, the rule change (signed-out `closed` only while every
   non-archived league with a market is closed, so never once LC has a season), with the notice render also guarded
   by the viewer's league.
5. Compat signatures: beyond keeping the old forms until M8, the new `admin_start_first_season` and
   `admin_trade_overlap` lose their defaults. Postgres cannot choose between `f(timestamptz)` and
   `f(integer, timestamptz default null)` for an untyped one-argument call (as `pg` sends parameters), and a
   defaulted `admin_trade_overlap(integer, bigint default null, integer default 3)` would still bind
   `(null, 3)` as `p_league = null, p_season_id = 3` after M8 instead of failing. The old staff wrappers stay past
   the split, until M9 after LC's first week, because the previous build stays a rollback target that long.
