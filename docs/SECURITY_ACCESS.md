# XTAL database access: audit, matrix and verification (2026-10-28)

**Scope:**
- XTAL Supabase project `nabjcpynsvmafijknawd`, org "XTAL", inventoried **read-only**;
- the local stack, which has all 14 migrations, including the unreleased chart, engine, accounts and this access
  migration.

**Change:** `supabase/migrations/20261028220000_access_hardening.sql`. It's applied locally only, **not** to the
live project.

## Architecture this protects

- The browser never talks to Supabase. The app's server routes call the Data API with the player's own session
  (`authenticated`), and use the secret key (`service_role`) only for invite redemption, the join rate limit, the
  browser flag, and the Vercel cron fallback.
- Money moves only inside SECURITY DEFINER Postgres functions. They take identity from `auth.uid()` (the verified
  JWT `sub`) and never from an argument; no player function has a user-id parameter.
- Admin, engine, reset and job functions live in `xtal_private`, which no API role can use. They run as `postgres`,
  through the admin CLI and pg_cron.

## Findings (before)

| # | Severity | Finding | Where |
|---|---|---|---|
| F1 | Medium | `public.config` readable by every signed-in player (`config_read USING (true)`): rate limits, halt flag | live + local |
| F2 | Medium | `public.pools` direct read exposed the engine's private state (`rot_net`, `rot_limit`, `ema_fast`, `ema_slow`), making engine direction easier to predict | local (engine not yet live) |
| F3 | Low | `public.profiles` own-row read exposed `suspended_at` / `suspended_note` (an admin note could name another account) | local (accounts not yet live) |
| F4 | Low | Default privileges: future **sequences** created by `postgres` in `public` would be granted to `anon`, `authenticated` and `service_role` (live: USAGE, SELECT, UPDATE). PUBLIC keeps default EXECUTE on new functions outside `public`. | live + local |
| F5 | Info | `graphql_public` is an exposed schema, but `pg_graphql` isn't installed. Realtime publishes no tables. Storage has 0 buckets and 0 policies. | live |
| F6 | Warn | Auth "leaked password protection" is off (advisor) | live (dashboard setting) |

Already correct (re-verified):
- RLS is on for all tables; no API role has any write privilege;
- `xtal_private` has no USAGE for API roles;
- every SECURITY DEFINER function pins `search_path = ''` and schema-qualifies its references;
- anon can execute nothing;
- the ledger is append-only by trigger (UPDATE/DELETE/TRUNCATE are refused even for the owner).

## Access matrix (after)

| Resource | anon | authenticated (player) | service_role (server) |
|---|---|---|---|
| `wallets`, `holdings`, `ledger`, `leaderboard_history` | none | SELECT **own rows** (`user_id = (select auth.uid())`) | none |
| `seasons` | none | SELECT all (`USING (true)`: season dates/status are shown to everyone) | none |
| `tickers` | none | SELECT live ones (`approved and season_id is not null`) | none |
| `pools`, `profiles`, `config`, `invite_codes` | none | none: data only through functions | none |
| any `xtal_private` table | none | none (no schema USAGE) | none |
| any table write (INSERT/UPDATE/DELETE/TRUNCATE) | none | none | none |
| `get_snapshot`, `get_market`, `get_chart`, `get_ticks`, `get_candles`, `get_leaderboard`, `get_seasons`, `get_profile`, `get_my_trades`, `quote_trade`, `execute_trade` | none | EXECUTE | none |
| `server_join_attempt`, `server_record_browser`, `server_weekly_reset`, `server_invariant_check` | none | none | EXECUTE |
| all `xtal_private` functions (admin, engine, reset, jobs) | none | none | none |

**Projections players get through functions:**
- the leaderboard: `rank, username, pct_return_bps, is_you` only, with suspended accounts excluded;
- their own snapshot and profile: no other player ids, no internal emails, no admin fields;
- market data: pools and ticks, with no engine state.

## Decisions and references

- **Direct reads trimmed instead of column grants.** Supabase calls column-level privileges an advanced feature
  that isn't recommended for most cases, and notes that restricted roles can't `select *`
  ([Column Level Security](https://supabase.com/docs/guides/database/postgres/column-level-security)). The app never
  reads `pools`, `profiles` or `config` directly, so removing those reads entirely is simpler and safer than
  per-column grants.
- **No FORCE ROW LEVEL SECURITY.**
  - The tables are owned by `postgres`, which has `BYPASSRLS` on both databases (verified in `pg_roles`).
  - Postgres: superusers and roles with BYPASSRLS always bypass row security; FORCE only applies RLS to a table
    owner that doesn't have BYPASSRLS ([Postgres row security](https://www.postgresql.org/docs/current/ddl-rowsecurity.html)).
  - FORCE would therefore change nothing, and the SECURITY DEFINER functions deliberately rely on running as the
    owner.
- **SECURITY DEFINER player functions stay in the exposed schema.** That's the controlled-access boundary, and the
  advisor warning `0029` is expected for them. Each one checks `auth.uid()` (or `require_player`) first, takes no
  identity argument, pins `search_path = ''`, and qualifies every reference.
- **Default privileges.**
  - Per-schema default privileges can only add to the global ones
    ([ALTER DEFAULT PRIVILEGES](https://www.postgresql.org/docs/current/sql-alterdefaultprivileges.html)).
  - So PUBLIC's EXECUTE on new functions is revoked globally for objects created by `postgres`, and the per-schema
    `public` defaults also drop table and sequence access for API roles.
  - Objects created by `supabase_admin` (Supabase's own) keep Supabase's defaults. We can't change those and don't
    create objects as that role.

## Verification (local stack, real Data API: PostgREST + GoTrue)

`backend/tests/access-matrix.test.ts` (9 tests, all passing). It uses two synthetic players with real sessions, an
anon client, and forged, expired and unknown-user JWTs. Every denied write is followed by a checksum of all ten
XTAL tables, which must be unchanged, so an empty result can't hide a write.

| Test | Shows |
|---|---|
| anonymous | Error (not just empty) on all 10 tables; no player, server or admin RPC; `xtal_private` not reachable |
| anonymous writes | insert/update/delete/upsert/bulk all refused; checksum unchanged |
| own rows, both directions (A and B) | each sees only their own wallet, holdings and ledger, even with `eq('user_id', other)`; no seed or engine ledger rows; `get_my_trades` returns own only |
| projections | `config`, `pools` (and `pools.rot_net` / `ema_fast` by name), `invite_codes`, `profiles` are denied; `get_profile`, `get_leaderboard`, `get_snapshot`, `get_market` expose no other ids, internal emails, admin fields or engine state |
| player writes | 15 attempts (own and other's wallet, upsert, ledger insert/delete, pools, profile `user_id`/`username`/`suspended_at`, seasons, tickers, invites, config, history) all refused; checksum unchanged |
| trades and admin | a trade as A changes only A's wallet; an extra `p_user_id` argument matches no function; all `server_*` and `xtal_private` functions refused; checksum unchanged |
| sessions | forged and expired JWTs refused for reads, RPCs and trades; a valid JWT for a non-existent user sees no rows and gets `NOT_A_PLAYER` |
| Realtime and Storage | no published tables, no buckets |
| catalog | privileges equal the matrix exactly: RLS on all, no anon privilege, no player write, no service_role table access, player and server function sets exact, every SECURITY DEFINER pinned, no `xtal_private` USAGE |

**Negative control:** re-adding the old `config` and `pools` read policies locally made exactly the projection and
catalog tests fail. The leaks were then removed again.

**Regression on a clean database** (all 14 migrations from scratch): authorization 9/9, accounts 5/5, engine 13/13
(fast tests), and the rest of the backend, including the real Next.js routes, all passing. `access.test.ts` was
updated: an own profile row is now read through `get_profile`, not directly.

**Not covered by these tests:**
- the live project (nothing applied there);
- the Supabase Realtime and Storage services themselves; they're unused, and only the database side was checked;
- the dashboard Auth settings.

## Limits of these protections

- **`postgres` and `supabase_admin`** (and anyone with the database password or the secret key) can bypass RLS. The
  database password was rotated after it appeared in chat.
- **Ledger immutability** is a trigger. The table owner could disable it; the protection is against mistakes and
  API roles, not against the owner.
- **The secret key** is server-only (never a `NEXT_PUBLIC_` variable, never in the browser bundle, scanned in each
  release). Whoever holds it can call the `server_*` functions.
- **After sign-out**, a copied access token can still read its own rows until it expires (audit stage 1 trade-off).
  It can never trade or write.

## Live-only items for you (dashboard)

1. **Leaked password protection** (Auth → Passwords). It may require a paid plan. Recommended if available.
2. **Optional: remove `graphql_public` from the exposed schemas** (API settings). GraphQL isn't installed, so this
   only tidies the surface.
3. **Optional: Realtime "private channels only".** XTAL doesn't use Realtime, and no database data flows through it.

## Production rollout

- **Order:** the migration depends on objects from the unreleased migrations (`get_chart`, `server_record_browser`,
  `profiles.suspended_*`). Apply all four, in order, in the next combined release:
  1. `20261028170000_chart_window`
  2. `20261028200000_engine_v2`
  3. `20261028210000_accounts_and_polling`
  4. `20261028220000_access_hardening`
- **Before:** run `backend/scripts/verify-remote.sql` to capture a baseline.
- **After:** run `verify-remote.sql` again; every row must be true. Then run the security advisor. Expect only the
  INFO "RLS no policy" items and the WARN `0029` items for the player functions.
- **Compatibility:** the app never reads `pools`, `profiles` or `config` directly; its routes use functions. Any
  external script that did would now get `permission denied`. None is known.
- **Rollback:** don't restore the removed reads. If a specific feature needs a field, add it to a function's output
  instead. A schema rollback isn't needed to undo the trimmed reads; the old grants were what leaked.
