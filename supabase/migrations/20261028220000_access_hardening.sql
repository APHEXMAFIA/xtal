-- Access hardening (security audit 2026-10-28, docs/SECURITY_ACCESS.md).
--
-- Model: the browser never talks to the database. Players reach the Data API only through the app's
-- server routes, with their own session, and almost everything goes through SECURITY DEFINER player
-- functions that derive identity from auth.uid(). Direct table reads are kept only for data that is purely
-- the player's own (wallet, holdings, ledger rows, final standings) and for public game data (seasons, live
-- tickers). Nothing can write a table directly.
--
-- Changes:
--   F1  config: no direct reads (operational settings; the trading rules come from get_snapshot).
--   F2  pools: no direct reads (they carry the engine's private state; market data comes from get_market,
--       get_snapshot, get_chart and get_ticks).
--   F3  profiles: no direct reads (they carry admin suspension fields; the own profile comes from get_profile).
--   F4  default privileges: future tables, sequences and functions created by postgres in public are
--       private unless granted explicitly; no new function created by postgres is executable by PUBLIC.
--   +   every grant and policy below is restated explicitly, so a clean database and an upgraded one end in
--       the same state.
-- Forced RLS is deliberately NOT used: the tables are owned by postgres, which has BYPASSRLS, and BYPASSRLS
-- overrides FORCE ROW LEVEL SECURITY. It would protect nothing here.

-- ---------------------------------------------------------------------------
-- Tables: RLS on, nothing granted except the reads listed in the access matrix
-- ---------------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array['config', 'profiles', 'invite_codes', 'seasons', 'tickers', 'pools', 'wallets',
                           'holdings', 'ledger', 'leaderboard_history'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from public, anon, authenticated, service_role', t);
  end loop;
end $$;

drop policy if exists config_read on public.config;
drop policy if exists pools_read on public.pools;
drop policy if exists profiles_read_own on public.profiles;

-- Own rows only. (select auth.uid()) is evaluated once per statement; NULL for anon never matches.
drop policy if exists wallets_read_own on public.wallets;
create policy wallets_read_own on public.wallets for select to authenticated using (user_id = (select auth.uid()));
drop policy if exists holdings_read_own on public.holdings;
create policy holdings_read_own on public.holdings for select to authenticated using (user_id = (select auth.uid()));
drop policy if exists ledger_read_own on public.ledger;
create policy ledger_read_own on public.ledger for select to authenticated using (user_id = (select auth.uid()));
drop policy if exists leaderboard_history_read_own on public.leaderboard_history;
create policy leaderboard_history_read_own on public.leaderboard_history for select to authenticated
  using (user_id = (select auth.uid()));
-- Public game data for signed-in players. USING (true) is intentional: season dates and status are shown to
-- every player and contain nothing private.
drop policy if exists seasons_read on public.seasons;
create policy seasons_read on public.seasons for select to authenticated using (true);
drop policy if exists tickers_read on public.tickers;
create policy tickers_read on public.tickers for select to authenticated using (approved and season_id is not null);

grant select on public.wallets, public.holdings, public.ledger, public.leaderboard_history,
                public.seasons, public.tickers to authenticated;

revoke all on all sequences in schema public from public, anon, authenticated, service_role;

do $$
declare t record;
begin
  for t in select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'xtal_private' and c.relkind in ('r', 'p') loop
    execute format('alter table xtal_private.%I enable row level security', t.relname);
  end loop;
end $$;
revoke all on all tables in schema xtal_private from public, anon, authenticated, service_role;
revoke all on all sequences in schema xtal_private from public, anon, authenticated, service_role;
revoke all on schema xtal_private from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Future objects (F4): private unless a migration grants them explicitly
-- ---------------------------------------------------------------------------
alter default privileges for role postgres in schema public revoke all on tables from public, anon, authenticated, service_role;
alter default privileges for role postgres in schema public revoke all on sequences from public, anon, authenticated, service_role;
alter default privileges for role postgres in schema public revoke execute on functions from public, anon, authenticated, service_role;
-- Per-schema default privileges can only add to the global ones (Postgres: ALTER DEFAULT PRIVILEGES), so
-- PUBLIC's default EXECUTE on new functions is removed globally for objects created by postgres. API roles
-- also have no USAGE on xtal_private, so this is defense in depth.
alter default privileges for role postgres revoke execute on functions from public;

-- ---------------------------------------------------------------------------
-- Functions: an explicit list per role; everything else in public is not callable by API roles
-- ---------------------------------------------------------------------------
revoke execute on all functions in schema public from public, anon, authenticated, service_role;
revoke execute on all functions in schema xtal_private from public, anon, authenticated, service_role;

-- Player functions. Each takes identity from auth.uid() and checks it itself; none accepts a user id.
grant execute on function public.get_snapshot() to authenticated;
grant execute on function public.get_market(bigint) to authenticated;
grant execute on function public.get_chart(bigint, integer) to authenticated;
grant execute on function public.get_ticks(bigint, bigint, integer) to authenticated;
grant execute on function public.get_candles(bigint, bigint) to authenticated;
grant execute on function public.get_leaderboard(bigint) to authenticated;
grant execute on function public.get_seasons() to authenticated;
grant execute on function public.get_profile() to authenticated;
grant execute on function public.get_my_trades(bigint, integer) to authenticated;
grant execute on function public.quote_trade(bigint, text, bigint) to authenticated;
grant execute on function public.execute_trade(bigint, text, bigint, bigint) to authenticated;

-- Server-only functions (secret key; called by the app's server routes and the Vercel cron route).
grant execute on function public.server_join_attempt(text) to service_role;
grant execute on function public.server_record_browser(text, uuid) to service_role;
grant execute on function public.server_weekly_reset() to service_role;
grant execute on function public.server_invariant_check() to service_role;
