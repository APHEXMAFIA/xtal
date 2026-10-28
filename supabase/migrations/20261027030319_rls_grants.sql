-- Row level security on every table, and least-privilege grants.
-- Players never write tables directly; all changes go through functions.

alter table public.config enable row level security;
alter table public.profiles enable row level security;
alter table public.invite_codes enable row level security;
alter table public.seasons enable row level security;
alter table public.tickers enable row level security;
alter table public.pools enable row level security;
alter table public.wallets enable row level security;
alter table public.holdings enable row level security;
alter table public.ledger enable row level security;
alter table public.leaderboard_history enable row level security;
alter table xtal_private.name_filter_terms enable row level security;
alter table xtal_private.admin_alerts enable row level security;
alter table xtal_private.join_attempts enable row level security;

-- Supabase grants broad default table privileges to API roles; remove them all first.
revoke all on all tables in schema public from anon, authenticated, service_role;
revoke all on all sequences in schema public from anon, authenticated, service_role;
revoke all on all tables in schema xtal_private from anon, authenticated, service_role;

-- Read-only access for signed-in players, narrowed by policies below.
grant select on public.config, public.seasons, public.tickers, public.pools,
                public.profiles, public.wallets, public.holdings, public.ledger,
                public.leaderboard_history
  to authenticated;

create policy config_read on public.config for select to authenticated using (true);
create policy seasons_read on public.seasons for select to authenticated using (true);
create policy tickers_read on public.tickers for select to authenticated
  using (approved and season_id is not null);
create policy pools_read on public.pools for select to authenticated
  using (exists (select 1 from public.tickers t where t.id = ticker_id and t.approved));
create policy profiles_read_own on public.profiles for select to authenticated
  using (user_id = (select auth.uid()));
create policy wallets_read_own on public.wallets for select to authenticated
  using (user_id = (select auth.uid()));
create policy holdings_read_own on public.holdings for select to authenticated
  using (user_id = (select auth.uid()));
create policy ledger_read_own on public.ledger for select to authenticated
  using (user_id = (select auth.uid()));
create policy leaderboard_history_read_own on public.leaderboard_history for select to authenticated
  using (user_id = (select auth.uid()));
-- invite_codes and xtal_private tables: no policies => no API access.

-- Ledger immutability also at the privilege level, for every role that can reach it.
revoke update, delete, truncate on public.ledger from public;

-- Functions: revoke the default PUBLIC/API execute grants, then grant precisely.
revoke execute on all functions in schema public from public, anon, authenticated, service_role;
revoke execute on all functions in schema xtal_private from public, anon, authenticated, service_role;

grant execute on function public.execute_trade(bigint, text, bigint) to authenticated;
grant execute on function public.quote_trade(bigint, text, bigint) to authenticated;
grant execute on function public.get_snapshot() to authenticated;
grant execute on function public.get_leaderboard(bigint) to authenticated;
grant execute on function public.get_my_trades(bigint, integer) to authenticated;
grant execute on function public.get_seasons() to authenticated;

grant execute on function public.server_join_attempt(text) to service_role;
grant execute on function public.server_weekly_reset() to service_role;
grant execute on function public.server_invariant_check() to service_role;

-- Future objects created by migrations must not silently become API-executable.
alter default privileges in schema public revoke execute on functions from public, anon, authenticated, service_role;
alter default privileges in schema public revoke all on tables from anon, authenticated, service_role;
