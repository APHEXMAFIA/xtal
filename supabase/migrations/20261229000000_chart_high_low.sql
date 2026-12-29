-- Candlestick charts need each sample's high and low: get_chart returned only the last price of each sample (6 minutes
-- apart on the 1-day window), so shorter spikes were lost. Points now carry high_e8 / low_e8 when they differ from
-- price_e8. Nothing else changes: same samples, same price_e8, and a page that ignores the new fields is unaffected.
-- Only the function body is replaced; the public get_chart wrapper and its grants stay.
begin;
select set_config('lock_timeout', '3s', true);

do $$
begin
  if (select md5(prosrc) from pg_proc where oid = to_regprocedure('xtal_private.launch_inner_get_chart(bigint,integer)'))
     is distinct from '6237961278f9e432b76c8ef9dde32cff' then
    raise exception 'chart_high_low preflight: launch_inner_get_chart changed';
  end if;
end $$;

create or replace function xtal_private.launch_inner_get_chart(p_ticker_id bigint, p_minutes integer)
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
      select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
                         't', p.t, 'version', p.version::text, 'price_e8', p.price_e8::text, 'catchup', p.catchup,
                         'high_e8', nullif(p.high_e8, p.price_e8)::text, 'low_e8', nullif(p.low_e8, p.price_e8)::text))
                       order by p.version)
        from (
          select v_from as t, v_start.version as version,
                 div(v_start.cash::numeric * 100000000, v_start.coins) as price_e8, false as catchup,
                 null::numeric as high_e8, null::numeric as low_e8
           where v_start.version is not null
          union all
          select last_in_bucket.t, last_in_bucket.version, last_in_bucket.price_e8, last_in_bucket.catchup,
                 last_in_bucket.high_e8, last_in_bucket.low_e8
            from (select distinct on (b.bucket) b.created_at as t, b.version,
                         div(b.cash::numeric * 100000000, b.coins) as price_e8,
                         bool_or(b.source = 'catchup') over (partition by b.bucket) as catchup,
                         max(div(b.cash::numeric * 100000000, b.coins)) over (partition by b.bucket) as high_e8,
                         min(div(b.cash::numeric * 100000000, b.coins)) over (partition by b.bucket) as low_e8
                    from (select pt.version, pt.cash, pt.coins, pt.created_at, pt.source,
                                 floor(extract(epoch from pt.created_at) / v_bucket)::bigint as bucket
                            from xtal_private.price_ticks pt
                           where pt.ticker_id = p_ticker_id and pt.season_id = v_season
                             and pt.created_at >= v_from) b
                   order by b.bucket, b.version desc) last_in_bucket
        ) p), '[]'::jsonb));
end $$;

commit;
