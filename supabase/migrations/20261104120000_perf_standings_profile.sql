-- Part A (speed only: same standings). season_standings values every holding of every player at its after-fee sale
-- value. It called liquidation_value per holding, which looked up FEE_BPS in public.config and ran calc_sell (plpgsql)
-- each time: about 200 nested calls per leaderboard build on a production-sized copy. get_profile built the standings
-- twice per call (once to count players, once for the caller's rank), get_snapshot once.
-- 1. season_standings reads FEE_BPS once and does calc_sell's arithmetic inline, with calc_sell's exact rounding:
--    gross = div(pool_cash * coins, pool_coins + coins) truncated to bigint, fee = ceil_div(gross * fee_bps, 10000)
--    truncated to bigint, value = gross - fee. calc_sell is STRICT; a null FEE_BPS still values a holding as null,
--    which sum() skips, as before.
-- 2. launch_inner_get_profile builds the standings once and takes the player count and the caller's rank from it.
-- One transaction whichever way this is applied (the Supabase CLI runs statements one by one).
begin;
select set_config('lock_timeout', '3s', true);

do $$
declare
  v_pins jsonb := '{
    "xtal_private.season_standings(bigint)": "9bf41e0438066c2112645b4200d440b0",
    "xtal_private.launch_inner_get_profile()": "881d46d9c1e28e9822f572c8773b47be",
    "xtal_private.liquidation_value(bigint,bigint,bigint)": "cd888b5591e88858649260519dcf593f"}';
  k text; v_got text;
begin
  for k in select jsonb_object_keys(v_pins) loop
    select md5(prosrc) into v_got from pg_proc where oid = to_regprocedure(k);
    if v_got is distinct from v_pins->>k then raise exception 'perf_standings_profile preflight: % changed (md5 %)', k, v_got; end if;
  end loop;
end $$;

create or replace function xtal_private.season_standings(p_season_id bigint)
returns table(user_id uuid, username text, cash bigint, start_cash bigint, net_worth bigint, pct_return_bps bigint, rank bigint)
language sql stable set search_path = '' as $$
  with f as (
    select xtal_private.cfg('FEE_BPS') as bps
  ), nw as (
    select w.user_id, w.cash, w.start_cash,
           w.cash + coalesce((
             select sum(g.gross - xtal_private.ceil_div(g.gross::numeric * f.bps, 10000)::bigint)
               from public.holdings h
               join public.pools p on p.ticker_id = h.ticker_id
               cross join lateral (select div(p.cash::numeric * h.coins, p.coins::numeric + h.coins)::bigint as gross) g
              where h.user_id = w.user_id and p.season_id = w.season_id and h.coins > 0), 0)::bigint as net_worth
      from public.wallets w cross join f
     where w.season_id = p_season_id
  ), pct as (
    select nw.*, xtal_private.floor_div((nw.net_worth - nw.start_cash)::numeric * 10000, nw.start_cash)::bigint as pct_return_bps
      from nw
  ), ranked as (
    select pct.user_id, pr.username, pct.cash, pct.start_cash, pct.net_worth, pct.pct_return_bps,
           pr.suspended_at is not null as suspended,
           rank() over (order by (pr.suspended_at is not null), pct.pct_return_bps desc) as r
      from pct join public.profiles pr on pr.user_id = pct.user_id
  )
  select user_id, username, cash, start_cash, net_worth, pct_return_bps,
         case when suspended then null else r end
    from ranked
   order by suspended, r, username
$$;

create or replace function xtal_private.launch_inner_get_profile()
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
    -- One standings build: every row counts as a player; the caller has at most one row.
    select count(*), max(s.rank) filter (where s.user_id = v_uid), max(s.pct_return_bps) filter (where s.user_id = v_uid)
      into v_players, v_rank, v_pct
      from xtal_private.season_standings(v_season.id) s;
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

commit;
