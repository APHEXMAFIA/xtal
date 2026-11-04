-- Who is online, for the green dot on the leaderboard (owner request, 4 Nov 2026).
-- get_online_players() lists the usernames of this season's unsuspended players whose market page polled in the last
-- 2 minutes (xtal_private.presence, written by get_market at most every 20 seconds). Only players already on the
-- leaderboard can appear, so it reveals nothing the leaderboard doesn't, except that they are on right now.
-- Same access gate as get_leaderboard. Read-only; no game behavior, balances or rules change.
-- One transaction whichever way this is applied (the Supabase CLI runs statements one by one).
begin;
select set_config('lock_timeout', '3s', true);

do $$
begin
  if to_regprocedure('public.market_access_allowed()') is null or to_regclass('xtal_private.presence') is null then
    raise exception 'leaderboard_online preflight: market_access_allowed or presence is missing';
  end if;
  if to_regprocedure('public.get_online_players()') is not null then
    raise exception 'leaderboard_online preflight: get_online_players already exists';
  end if;
end $$;

create function public.get_online_players() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.market_access_allowed() then perform xtal_private.raise_code('SEASON_CLOSED'); end if;
  return coalesce((
    select jsonb_agg(pr.username order by pr.username)
      from xtal_private.presence p
      join public.profiles pr on pr.user_id = p.user_id
      join public.wallets w on w.user_id = p.user_id
                           and w.season_id = (select s.id from public.seasons s where s.status = 'open')
     where p.last_seen > clock_timestamp() - interval '2 minutes' and pr.suspended_at is null), '[]'::jsonb);
end $$;
revoke all on function public.get_online_players() from public, anon, authenticated, service_role;
grant execute on function public.get_online_players() to authenticated;

notify pgrst, 'reload schema';
commit;
