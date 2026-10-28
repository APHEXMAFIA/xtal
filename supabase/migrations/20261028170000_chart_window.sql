-- Bounded chart history for the open season.
--
-- get_ticks returns every price change since the season started (about 5,800 per ticker per week),
-- and clients were downloading all of it to draw a 10-60 minute chart. get_chart returns one window,
-- bucketed server-side to at most 240 points (plus one starting point), so a chart load is about 10 KB.
--
-- Points are real prices only. Each bucket's point is the LAST price change inside that bucket, with the
-- time that change happened (no averaging, no interpolation). The first point carries the price in effect
-- when the window opened, so a quiet window still draws a flat line at the right level. Incremental updates come from /market
-- (its ticks are version-ordered); `version` lets clients join the two without gaps or duplicates.

create index if not exists price_ticks_ticker_time on xtal_private.price_ticks (ticker_id, created_at);

create function public.get_chart(p_ticker_id bigint, p_minutes integer)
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
      select jsonb_agg(jsonb_build_object('t', p.t, 'version', p.version::text, 'price_e8', p.price_e8::text)
                       order by p.version)
        from (
          select v_from as t, v_start.version as version,
                 div(v_start.cash::numeric * 100000000, v_start.coins) as price_e8
           where v_start.version is not null
          union all
          select last_in_bucket.t, last_in_bucket.version, last_in_bucket.price_e8
            from (select distinct on (b.bucket) b.created_at as t, b.version,
                         div(b.cash::numeric * 100000000, b.coins) as price_e8
                    from (select pt.version, pt.cash, pt.coins, pt.created_at,
                                 floor(extract(epoch from pt.created_at) / v_bucket)::bigint as bucket
                            from xtal_private.price_ticks pt
                           where pt.ticker_id = p_ticker_id and pt.season_id = v_season
                             and pt.created_at >= v_from) b
                   order by b.bucket, b.version desc) last_in_bucket
        ) p), '[]'::jsonb));
end $$;

revoke execute on function public.get_chart(bigint, integer) from public, anon, authenticated, service_role;
grant execute on function public.get_chart(bigint, integer) to authenticated;
