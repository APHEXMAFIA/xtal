-- Two read-contract additions requested by the frontend (docs/backend-contract.md):
--
-- 1. get_chart points carry `catchup`: true when the point's bucket contains a "while everyone was away"
--    catch-up move, so charts loaded from history can draw that segment dashed, like live /market ticks.
-- 2. get_leaderboard adds `trades` (the player's completed buys + sells in that season) and a server-side
--    sort: 'return' (default, unchanged) or 'trades'. Ranks are always computed here, never in the browser.
--    User decision D4: season return and trade count are public; wealth stays hidden; no biggest-gain ranking.
--    Tie rule for both sorts: equal values share a rank (1, 2, 2, 4), rows ordered by rank then username.
--    Suspended accounts are excluded, as before.

create or replace function public.get_chart(p_ticker_id bigint, p_minutes integer)
returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_bucket integer := case p_minutes when 10 then 5 when 30 then 10 when 60 then 15
                                     when 1440 then 360 when 10080 then 2520 end;
  v_now timestamptz := now();
  v_from timestamptz;
  v_season bigint;
  v_start record;
begin
  perform xtal_private.require_player();
  if v_bucket is null then perform xtal_private.raise_code('INVALID_RANGE'); end if;
  select s.id into v_season from public.seasons s join public.tickers t on t.season_id = s.id
   where s.status = 'open' and t.id = p_ticker_id and t.approved;
  if v_season is null then perform xtal_private.raise_code('TICKER_UNAVAILABLE'); end if;
  v_from := v_now - make_interval(mins => p_minutes);

  -- Price in effect at the start of the window: the last change before it (or the seed).
  select pt.version, pt.cash, pt.coins into v_start from xtal_private.price_ticks pt
   where pt.ticker_id = p_ticker_id and pt.season_id = v_season and pt.created_at < v_from
   order by pt.version desc limit 1;

  return jsonb_build_object(
    'ticker_id', p_ticker_id::text,
    'minutes', p_minutes,
    'bucket_seconds', v_bucket,
    'from', v_from,
    'to', v_now,
    'market_version', (select ms.version::text from xtal_private.market_state ms),
    'points', coalesce((
      select jsonb_agg(jsonb_build_object('t', p.t, 'version', p.version::text, 'price_e8', p.price_e8::text,
                                          'catchup', p.catchup)
                       order by p.version)
        from (
          select v_from as t, v_start.version as version,
                 div(v_start.cash::numeric * 100000000, v_start.coins) as price_e8, false as catchup
           where v_start.version is not null
          union all
          select last_in_bucket.t, last_in_bucket.version, last_in_bucket.price_e8, last_in_bucket.catchup
            from (select distinct on (b.bucket) b.created_at as t, b.version,
                         div(b.cash::numeric * 100000000, b.coins) as price_e8,
                         bool_or(b.source = 'catchup') over (partition by b.bucket) as catchup
                    from (select pt.version, pt.cash, pt.coins, pt.created_at, pt.source,
                                 floor(extract(epoch from pt.created_at) / v_bucket)::bigint as bucket
                            from xtal_private.price_ticks pt
                           where pt.ticker_id = p_ticker_id and pt.season_id = v_season
                             and pt.created_at >= v_from) b
                   order by b.bucket, b.version desc) last_in_bucket
        ) p), '[]'::jsonb));
end $$;

-- The return type changes (new `trades` column, new `p_sort` argument), so the old function is replaced.
drop function public.get_leaderboard(bigint);

create function public.get_leaderboard(p_season_id bigint default null, p_sort text default 'return')
returns table (rank bigint, username text, pct_return_bps text, trades text, is_you boolean)
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_season public.seasons%rowtype;
begin
  if v_uid is null then perform xtal_private.raise_code('NOT_AUTHENTICATED'); end if;
  if p_sort is null or p_sort not in ('return', 'trades') then perform xtal_private.raise_code('INVALID_SORT'); end if;
  if p_season_id is null then
    select * into v_season from public.seasons where status = 'open';
  else
    select * into v_season from public.seasons where id = p_season_id;
  end if;
  if not found then return; end if;

  if v_season.status <> 'closed'
     and coalesce((select max(lc.refreshed_at) from xtal_private.leaderboard_cache lc where lc.season_id = v_season.id),
                  '-infinity'::timestamptz) < now() - interval '60 seconds'
     and pg_try_advisory_xact_lock(xtal_private.leaderboard_lock_key()) then
    perform xtal_private.refresh_leaderboard();
  end if;

  return query
    with board as (
      -- closed season: final standings; open season: the minute cache. Both exclude suspended accounts.
      select lh.user_id, lh.rank::bigint as return_rank, lh.pct_return_bps
        from public.leaderboard_history lh where v_season.status = 'closed' and lh.season_id = v_season.id
      union all
      select lc.user_id, lc.rank, lc.pct_return_bps
        from xtal_private.leaderboard_cache lc where v_season.status <> 'closed' and lc.season_id = v_season.id
    ), counted as (
      select b.*, (select count(*) from public.ledger l
                    where l.user_id = b.user_id and l.season_id = v_season.id and l.type in ('buy', 'sell')) as n_trades
        from board b
    ), ranked as (
      select c.*, case when p_sort = 'trades' then rank() over (order by c.n_trades desc) else c.return_rank end as r
        from counted c
    )
    select x.r, pr.username, x.pct_return_bps::text, x.n_trades::text, x.user_id = v_uid
      from ranked x join public.profiles pr on pr.user_id = x.user_id
     order by x.r, pr.username;
end $$;

revoke execute on function public.get_leaderboard(bigint, text) from public, anon, authenticated, service_role;
grant execute on function public.get_leaderboard(bigint, text) to authenticated;
