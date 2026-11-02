-- Public display number for seasons (identity id stays the FK key).
-- Beta (id=1) stays unlabeled (NULL). Open public season (id=2) is Season 1.
-- Future inserts auto-assign max(number)+1 when number is omitted.

alter table public.seasons
  add column if not exists number integer;

create unique index if not exists seasons_number_unique
  on public.seasons (number)
  where number is not null;

update public.seasons set number = null where id = 1;
update public.seasons set number = 1 where id = 2 and status = 'open';

create or replace function xtal_private.seasons_assign_number()
returns trigger
language plpgsql
set search_path to ''
as $$
begin
  if new.number is null then
    new.number := coalesce((select max(s.number) from public.seasons s), 0) + 1;
  end if;
  return new;
end;
$$;

drop trigger if exists seasons_assign_number on public.seasons;
create trigger seasons_assign_number
  before insert on public.seasons
  for each row
  execute function xtal_private.seasons_assign_number();

revoke all on function xtal_private.seasons_assign_number() from public, anon, authenticated, service_role;

-- Return type change requires drop/recreate.
drop function if exists public.get_seasons();
drop function if exists xtal_private.launch_inner_get_seasons();

create function xtal_private.launch_inner_get_seasons()
returns table(
  id text,
  starts_at timestamp with time zone,
  ends_at timestamp with time zone,
  status text,
  number integer
)
language sql
stable
security definer
set search_path to ''
as $$
  select s.id::text, s.starts_at, s.ends_at, s.status, s.number
    from public.seasons s
   where auth.uid() is not null
   order by s.id desc
$$;

revoke all on function xtal_private.launch_inner_get_seasons() from public, anon, authenticated, service_role;

create function public.get_seasons()
returns table(
  id text,
  starts_at timestamp with time zone,
  ends_at timestamp with time zone,
  status text,
  number integer
)
language plpgsql
security definer
set search_path to ''
as $$
begin
  if not public.market_access_allowed() then
    perform xtal_private.raise_code('SEASON_CLOSED');
  end if;
  return query
    select s.id, s.starts_at, s.ends_at, s.status, s.number
      from xtal_private.launch_inner_get_seasons() s
     where xtal_private.beta_history_visible(s.id::bigint);
end;
$$;

revoke all on function public.get_seasons() from public, anon, service_role;
grant execute on function public.get_seasons() to authenticated;

-- get_market wraps launch_inner_get_market; add number on the season object without removing id/status.
create or replace function xtal_private.launch_inner_get_market(p_since bigint default null::bigint)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_uid uuid := xtal_private.require_player();
  v_version bigint;
  v_season record;
  v_number integer;
  v_ticks jsonb;
  v_count integer;
  v_catchup jsonb;
  v_poll integer;
  v_events jsonb := '[]'::jsonb;
  v_season_json jsonb;
begin
  begin
    perform xtal_private.advance_market(false);
  exception when others then
    perform xtal_private.engine_log_error('get_market', sqlerrm);
  end;
  begin
    v_events := xtal_private.engine_event_flags(
      floor(extract(epoch from now()) / (select step_seconds from xtal_private.engine_config))::bigint);
  exception when others then
    v_events := '[]'::jsonb;
  end;
  select version, last_catchup into v_version, v_catchup from xtal_private.market_state;
  select * into v_season from xtal_private.market_season();
  v_poll := coalesce(xtal_private.suggested_poll_ms(v_season.id), 15000);
  if v_season.id is null then
    v_season_json := null;
  else
    select s.number into v_number from public.seasons s where s.id = v_season.id;
    v_season_json := jsonb_build_object(
      'id', v_season.id::text,
      'status', v_season.status,
      'number', v_number
    );
  end if;
  if p_since is not null and p_since >= v_version then
    return jsonb_build_object(
      'version', v_version::text, 'changed', false, 'server_time', now(),
      'regime', xtal_private.engine_regime(), 'poll_ms', v_poll, 'events', v_events,
      'season', v_season_json);
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('version', x.version::text, 'ticker_id', x.ticker_id::text,
                                               'cash', x.cash::text, 'coins', x.coins::text,
                                               'at', x.created_at,
                                               'catchup', x.source = 'catchup') order by x.version), '[]'::jsonb),
         count(*)
    into v_ticks, v_count
    from (select pt.* from xtal_private.price_ticks pt
           where p_since is not null and pt.version > p_since and pt.season_id = v_season.id
           order by pt.version limit 501) x;
  return jsonb_build_object(
    'version', v_version::text, 'changed', true, 'server_time', now(),
    'regime', xtal_private.engine_regime(), 'poll_ms', v_poll, 'events', v_events,
    'season', v_season_json,
    'pools', coalesce((
      select jsonb_agg(jsonb_build_object('ticker_id', p.ticker_id::text, 'cash', p.cash::text,
                                          'coins', p.coins::text,
                                          'paused_until', case when p.paused_until > now() then p.paused_until end) order by p.ticker_id)
        from public.pools p join public.tickers t on t.id = p.ticker_id
       where p.season_id = v_season.id and t.approved), '[]'::jsonb),
    'ticks', case when v_count > 500 then '[]'::jsonb else v_ticks end,
    'ticks_truncated', v_count > 500,
    'catchup', case when v_catchup is not null and p_since is not null
                     and (v_catchup ->> 'version')::bigint > p_since then v_catchup end,
    'me', (select jsonb_build_object(
             'cash', w.cash::text,
             'holdings', coalesce((select jsonb_agg(jsonb_build_object('ticker_id', h.ticker_id::text, 'coins', h.coins::text,
                                                    'sellable_at', xtal_private.sellable_at(v_uid, v_season.id, h.ticker_id))
                                                    order by h.ticker_id)
                                     from public.holdings h join public.pools p on p.ticker_id = h.ticker_id
                                    where h.user_id = v_uid and p.season_id = v_season.id and h.coins > 0), '[]'::jsonb),
             'last_receipt_id', (select max(l.id)::text from public.ledger l
                                  where l.user_id = v_uid and l.season_id = v_season.id and l.type in ('buy', 'sell')))
             from public.wallets w where w.user_id = v_uid and w.season_id = v_season.id));
end
$function$;

revoke all on function xtal_private.launch_inner_get_market(bigint) from public, anon, authenticated, service_role;
