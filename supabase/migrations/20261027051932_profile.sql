-- Own profile for the signed-in player: username, current-season standing, own past results.
-- Read-only. Reuses season_standings (live) and leaderboard_history (final standings written by
-- the weekly reset); no new formula and no new stored state. Never returns other players' rows,
-- money, holdings or the internal auth email. A missing profile is an error, never created here.

create function public.get_profile()
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_profile public.profiles%rowtype;
  v_season public.seasons%rowtype;
  v_rank bigint;
  v_pct bigint;
  v_players bigint;
  v_status text;
begin
  if v_uid is null then perform xtal_private.raise_code('NOT_AUTHENTICATED'); end if;
  select * into v_profile from public.profiles where user_id = v_uid;
  if not found then perform xtal_private.raise_code('NOT_A_PLAYER'); end if;

  -- Current season = the open season row, with the same derived status as get_snapshot.
  select * into v_season from public.seasons where status = 'open';
  if found then
    v_status := case
      when now() >= v_season.ends_at then 'closed'
      when now() < v_season.starts_at then 'pending'
      when xtal_private.cfg('TRADING_HALTED') <> 0 then 'halted'
      else 'open' end;
    select count(*) into v_players from xtal_private.season_standings(v_season.id);
    select s.rank, s.pct_return_bps into v_rank, v_pct
      from xtal_private.season_standings(v_season.id) s where s.user_id = v_uid;
  end if;

  return jsonb_build_object(
    'username', v_profile.username,
    'current', jsonb_build_object(
      'season', case when v_season.id is null then null else jsonb_build_object(
        'id', v_season.id::text, 'starts_at', v_season.starts_at, 'ends_at', v_season.ends_at,
        'status', v_status) end,
      'ranked', v_rank is not null,
      'rank', v_rank::text,
      'pct_return_bps', v_pct::text,
      'players', coalesce(v_players, 0)::text),
    'history', coalesce((
      select jsonb_agg(jsonb_build_object(
               'season_id', s.id::text, 'starts_at', s.starts_at, 'ends_at', s.ends_at,
               'rank', lh.rank::text, 'pct_return_bps', lh.pct_return_bps::text,
               'players', (select count(*) from public.leaderboard_history o
                            where o.season_id = s.id)::text)
             order by s.id desc)
        from public.leaderboard_history lh
        join public.seasons s on s.id = lh.season_id
       where lh.user_id = v_uid and s.status = 'closed'), '[]'::jsonb));
end $$;

revoke execute on function public.get_profile() from public, anon, authenticated, service_role;
grant execute on function public.get_profile() to authenticated;
