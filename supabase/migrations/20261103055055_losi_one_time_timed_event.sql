-- Owner-approved, disclosed, ONE-TIME LOSI event. Installed inert; explicit postgres activation only.
-- No new public controls, cron, grants, money creation, wallet edits, or changed global engine parameters.
-- Stop before any change if another release has changed the reviewed integration points.
do $preflight$ declare r record; actual text; begin
  for r in select * from (values
    ('xtal_private.engine_step(bigint,bigint,boolean,bytea,bigint[])','935d4d76ed86fab55dc3ea9eefee2012'),
    ('xtal_private.engine_catchup(bigint,bigint,bigint,bytea,bigint[])','fab39171e5ecc4b44746dde68a0c8761'),
    ('xtal_private.advance_market(boolean)','634aa64ccba4d28091189fe255d8f8e3'),
    ('xtal_private.engine_apply(bigint,bigint,smallint,text,bigint[],bigint[])','3b88d0a8e115a4511d54f37386f156d6'),
    ('xtal_private.admin_engine_glide(text,bigint,interval,interval)','fe9f9c60c4388b2fb9df24cfb70351ea'),
    ('xtal_private.admin_engine_glide_stop(text)','bf97f356fe39f0a6200dded319d3b342'),
    ('public.player_notices()','139493a02eda20dbb3eb46584b7bafe6'),
    ('public.staff_market()','4f556fa02e6d359a3d97ce2e263089a1')
  ) as expected(signature,body_hash) loop
    select md5(prosrc) into actual from pg_proc where oid=to_regprocedure(r.signature);
    if actual is distinct from r.body_hash then raise exception 'Integration point changed: %',r.signature; end if;
  end loop;
end $preflight$;

create table xtal_private.losi_timed_event (
  singleton boolean primary key default true check (singleton),
  ticker_id bigint not null references public.tickers(id) on delete cascade,
  season_id bigint not null references public.seasons(id) on delete cascade,
  start_step bigint not null,
  end_step bigint not null check (end_step = start_step + 60),
  step_seconds integer not null check (step_seconds = 15),
  start_price numeric(30,12) not null check (start_price > 5000), -- hundredths XT / whole coin
  target_price bigint not null default 5000 check (target_price = 5000),
  last_step bigint,
  status text not null default 'running' check (status in ('running','completed','limited','expired','cancelled')),
  created_at timestamptz not null default clock_timestamp(),
  finished_at timestamptz
);
alter table xtal_private.losi_timed_event enable row level security;
revoke all on xtal_private.losi_timed_event from public, anon, authenticated, service_role;

create function xtal_private.losi_event_live(p_season bigint, p_step bigint) returns boolean
language sql stable set search_path = '' as $$
  select exists(select 1 from xtal_private.losi_timed_event e where e.season_id=p_season
    and e.status='running' and p_step > e.start_step and p_step <= e.end_step)
$$;

-- The scheduled descent is log-linear; fractional prices are internal only.
create function xtal_private.losi_event_price(p_start numeric, p_progress numeric) returns numeric
language sql immutable set search_path = '' as $$
  select exp(ln(p_start)+(ln(5000::numeric)-ln(p_start))*greatest(0,least(1,p_progress)))
$$;

-- Called only by the already locked engine path. Same slot is never applied twice.
create function xtal_private.losi_event_advance(p_season bigint,p_step bigint,p_live bigint[],p_kind text)
returns integer language plpgsql set search_path = '' as $$
declare
  e xtal_private.losi_timed_event%rowtype; pk public.pools%rowtype; r record;
  ids bigint[]; ds bigint[]; caps bigint[]; weights bigint[]; n integer; i integer;
  wanted bigint; amount bigint; left_over bigint; total_room numeric:=0; total_weight numeric:=0;
  given bigint; target_cash bigint; px numeric; max_bps integer;
begin
  select * into e from xtal_private.losi_timed_event where singleton for update;
  if not found or e.status<>'running' or e.season_id<>p_season then return 0; end if;
  if p_step>e.end_step then
    update xtal_private.losi_timed_event set status='expired',finished_at=now() where singleton;
    return 0; -- Never replay an unattended event after its deadline.
  end if;
  if p_step<=e.start_step or p_step<=coalesce(e.last_step,e.start_step) then return 0; end if;
  if p_kind not in ('engine','engine_catchup') then raise exception 'INVALID_EVENT_KIND'; end if;
  if not exists(select 1 from public.seasons where id=p_season and status='open' and now()>=starts_at and now()<ends_at)
     or xtal_private.cfg('TRADING_HALTED')<>0
     or not exists(select 1 from xtal_private.engine_config where engine_enabled and swings_enabled) then return 0; end if;
  if not(e.ticker_id=any(p_live)) then
    update xtal_private.losi_timed_event set status='cancelled',finished_at=now() where singleton;
    return 0;
  end if;
  select * into pk from public.pools where ticker_id=e.ticker_id and season_id=p_season;
  select max_jump_bps into max_bps from xtal_private.engine_config;
  px:=xtal_private.losi_event_price(e.start_price,(p_step-e.start_step)::numeric/(e.end_step-e.start_step));
  target_cash:=floor(px*pk.coins/1000000)::bigint;
  wanted:=greatest(0,pk.cash-target_cash); -- Do not pump it back up after a player sells below the path.
  amount:=least(wanted,floor(pk.cash::numeric*max_bps/10000)::bigint,pk.rot_net+pk.rot_limit,pk.cash-1);
  ids:=array[e.ticker_id]; ds:=array[0::bigint]; caps:=array[0::bigint]; weights:=array[0::bigint];
  for r in select p.* from public.pools p join public.tickers t on t.id=p.ticker_id
      where p.season_id=p_season and p.ticker_id=any(p_live) and p.ticker_id<>e.ticker_id and t.approved order by p.ticker_id loop
    ids:=array_append(ids,r.ticker_id); ds:=array_append(ds,0::bigint);
    caps:=array_append(caps,greatest(0,least(r.rot_up_limit-r.rot_net,999999999999-r.cash,floor(r.cash::numeric*max_bps/10000)::bigint)));
    weights:=array_append(weights,r.cash);
    total_room:=total_room+caps[cardinality(caps)]; total_weight:=total_weight+r.cash;
  end loop;
  amount:=greatest(0,least(amount,total_room)); left_over:=amount; n:=cardinality(ids);
  if amount>0 and n>1 and total_weight>0 then
    -- Proportional first pass; a second bounded pass assigns rounding/cap remainders.
    for i in 2..n loop
      given:=least(caps[i],floor(amount::numeric*weights[i]/total_weight)::bigint);
      ds[i]:=given; left_over:=left_over-given;
    end loop;
    for i in 2..n loop
      given:=least(caps[i]-ds[i],left_over); ds[i]:=ds[i]+given; left_over:=left_over-given;
    end loop;
    if left_over<>0 then raise exception 'EVENT_ALLOCATION_FAILED'; end if;
    ds[1]:=-amount;
    perform xtal_private.engine_apply(p_season,p_step,32760::smallint,p_kind,ids,ds);
  end if;
  update xtal_private.losi_timed_event set last_step=p_step,
    status=case when p_step=e.end_step then case when wanted<=amount then 'completed' else 'limited' end else 'running' end,
    finished_at=case when p_step=e.end_step then now() else null end where singleton;
  return case when amount>0 then 1 else 0 end;
end $$;

-- No event: byte-for-byte existing algorithms and arguments. During the event only LOSI is excluded from
-- normal random movement (both as the moving coin and as a donor); the event then transfers its cash normally.
alter function xtal_private.engine_step(bigint,bigint,boolean,bytea,bigint[]) rename to engine_step_before_losi_event;
create function xtal_private.engine_step(p_season bigint,p_step bigint,p_after_hours boolean,p_secret bytea,p_live bigint[])
returns integer language plpgsql set search_path = '' as $$
declare normal_live bigint[]:=p_live; controlled bigint; moves integer:=0; cadence integer;
begin
  if xtal_private.losi_event_live(p_season,p_step) then
    select ticker_id into controlled from xtal_private.losi_timed_event where singleton;
    normal_live:=array_remove(p_live,controlled);
  end if;
  select ah_every_steps into cadence from xtal_private.engine_config;
  if controlled is null or not p_after_hours or p_step%cadence=0 then
    moves:=xtal_private.engine_step_before_losi_event(p_season,p_step,p_after_hours,p_secret,normal_live);
  end if;
  return moves+xtal_private.losi_event_advance(p_season,p_step,p_live,'engine');
end $$;
alter function xtal_private.engine_catchup(bigint,bigint,bigint,bytea,bigint[]) rename to engine_catchup_before_losi_event;
create function xtal_private.engine_catchup(p_season bigint,p_step bigint,p_gap bigint,p_secret bytea,p_live bigint[])
returns integer language plpgsql set search_path = '' as $$
declare normal_live bigint[]:=p_live; controlled bigint; moves integer; event_moves integer;
  before_cash bigint[]; final_moves jsonb;
begin
  if xtal_private.losi_event_live(p_season,p_step) then
    select ticker_id into controlled from xtal_private.losi_timed_event where singleton;
    normal_live:=array_remove(p_live,controlled);
    select array_agg(p.cash order by x.i) into before_cash from unnest(p_live) with ordinality x(id,i)
      join public.pools p on p.ticker_id=x.id;
  end if;
  moves:=xtal_private.engine_catchup_before_losi_event(p_season,p_step,p_gap,p_secret,normal_live);
  event_moves:=xtal_private.losi_event_advance(p_season,p_step,p_live,'engine_catchup');
  if controlled is not null and (moves>0 or event_moves>0) then
    select jsonb_agg(jsonb_build_object('ticker_id',p.ticker_id::text,
      'bps',round((p.cash-b.cash)*10000.0/b.cash)::integer) order by x.i) into final_moves
      from unnest(p_live) with ordinality x(id,i) join public.pools p on p.ticker_id=x.id
      join unnest(before_cash) with ordinality b(cash,i) on b.i=x.i;
    update xtal_private.market_state set last_catchup=jsonb_build_object('step_no',p_step::text,
      'gap_minutes',round(p_gap*15/60.0)::integer,'version',version::text,'at',now(),'moves',final_moves) where true;
  end if;
  return moves+event_moves;
end $$;
-- Preserve other coins' after-hours cadence while allowing LOSI's event its 15-second slots.
do $patch$ declare d text; needle text:='continue when v_ah and s % c.ah_every_steps <> 0;'; begin
  select pg_get_functiondef('xtal_private.advance_market(boolean)'::regprocedure) into d;
  if length(d)-length(replace(d,needle,''))<>length(needle) then raise exception 'Unexpected advance_market; stop for contract review'; end if;
  execute replace(d,needle,'continue when v_ah and s % c.ah_every_steps <> 0 and not xtal_private.losi_event_live(v_season.id,s);');
end $patch$;

-- Installation is inert. Repeated calls return the original event, never restart it.
create function xtal_private.admin_start_losi_timed_event() returns jsonb
language plpgsql set search_path = '' as $$
declare pk public.pools%rowtype; ss public.seasons%rowtype; st bigint; start_px numeric; room numeric; needed numeric;
begin
  perform pg_advisory_xact_lock_shared(xtal_private.season_lock_key());
  perform pg_advisory_xact_lock(xtal_private.engine_lock_key());
  if exists(select 1 from xtal_private.losi_timed_event) then
    return (select to_jsonb(e)-'from_mult' from xtal_private.losi_timed_event e where singleton);
  end if;
  select * into ss from public.seasons where status='open';
  perform 1 from public.pools where season_id=ss.id order by ticker_id for update;
  select p.* into pk from public.pools p join public.tickers t on t.id=p.ticker_id
    where p.season_id=ss.id and t.symbol='LOSI' and t.approved;
  if pk.ticker_id is null then raise exception 'LOSI_NOT_AVAILABLE'; end if;
  if xtal_private.cfg('TRADING_HALTED')<>0 or not exists(select 1 from xtal_private.engine_config where engine_enabled and swings_enabled and step_seconds=15) then
    raise exception 'ENGINE_NOT_AVAILABLE'; end if;
  if xtal_private.check_invariants()<>'[]'::jsonb then raise exception 'ACCOUNTING_CHECK_FAILED'; end if;
  start_px:=pk.cash::numeric*1000000/pk.coins;
  if start_px<=5000 then raise exception 'LOSI_ALREADY_AT_OR_BELOW_TARGET'; end if;
  if power(5000/start_px,1::numeric/60)<1-(select max_jump_bps::numeric/10000 from xtal_private.engine_config) then
    raise exception 'EVENT_EXCEEDS_STEP_LIMIT'; end if;
  needed:=pk.cash-floor(5000::numeric*pk.coins/1000000);
  select coalesce(sum(greatest(0,least(p.rot_up_limit-p.rot_net,999999999999-p.cash))),0) into room
    from public.pools p join public.tickers t on t.id=p.ticker_id where p.season_id=ss.id and p.ticker_id<>pk.ticker_id and t.approved;
  if needed>room or needed>pk.rot_net+pk.rot_limit then raise exception 'EVENT_EXCEEDS_POOL_LIMITS'; end if;
  -- At least 60 seconds for the visible disclosure before any controlled movement.
  st:=ceil(extract(epoch from now()+interval '60 seconds')/15)::bigint;
  if now()<ss.starts_at or to_timestamp((st+60)*15)>=ss.ends_at then raise exception 'SEASON_WINDOW_TOO_SHORT'; end if;
  delete from xtal_private.engine_target_override where ticker_id=pk.ticker_id and season_id=ss.id;
  insert into xtal_private.losi_timed_event(singleton,ticker_id,season_id,start_step,end_step,step_seconds,start_price)
    values(true,pk.ticker_id,ss.id,st,st+60,15,start_px);
  return (select to_jsonb(e) from xtal_private.losi_timed_event e where singleton);
end $$;
create function xtal_private.admin_cancel_losi_timed_event() returns boolean
language plpgsql set search_path = '' as $$
begin
  perform pg_advisory_xact_lock_shared(xtal_private.season_lock_key());
  perform pg_advisory_xact_lock(xtal_private.engine_lock_key());
  update xtal_private.losi_timed_event set status='cancelled',finished_at=now() where singleton and status='running';
  return found;
end $$;

-- Public projection is read-only and available only through the existing authenticated notices RPC.
create function xtal_private.losi_event_notice() returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('symbol','LOSI','target','50.00',
    'startsAt',to_timestamp(e.start_step*15),'endsAt',to_timestamp(e.end_step*15))
  from xtal_private.losi_timed_event e join public.seasons s on s.id=e.season_id and s.status='open'
  where e.singleton and e.status='running' and clock_timestamp()<to_timestamp(e.end_step*15)
$$;
create or replace function public.player_notices() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v_actor uuid:=xtal_private.social_actor();
begin
  return jsonb_build_object('banner',xtal_private.live_banner(),'marketEvent',xtal_private.losi_event_notice(),'notices',coalesce((
    select jsonb_agg(jsonb_build_object('id',n.id::text,'title',n.title,'body',n.body,'at',n.created_at) order by n.created_at desc)
    from(select * from xtal_private.notices n where(n.user_id is null or n.user_id=v_actor) and n.expires_at>clock_timestamp()
      and not exists(select 1 from xtal_private.notice_reads r where r.user_id=v_actor and r.notice_id=n.id)
      order by n.created_at desc limit 10)n),'[]'::jsonb));
end $$;
do $grants$ declare f record; begin
  for f in select p.oid::regprocedure::text as sig from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='xtal_private' and p.proname in ('losi_event_live','losi_event_price','losi_event_advance',
      'engine_step','engine_step_before_losi_event','engine_catchup','engine_catchup_before_losi_event',
      'admin_start_losi_timed_event','admin_cancel_losi_timed_event','losi_event_notice') loop
    execute format('revoke all on function %s from public,anon,authenticated,service_role',f.sig);
  end loop;
end $grants$;

-- Existing owner/TOTP stop control also cancels this event; normal glides cannot replace it accidentally.
create or replace function xtal_private.admin_engine_glide_stop(p_symbol text) returns boolean
language plpgsql set search_path = '' as $$
declare v_rows integer; cancelled boolean:=false;
begin
  if p_symbol='LOSI' then cancelled:=xtal_private.admin_cancel_losi_timed_event(); end if;
  delete from xtal_private.engine_target_override o using public.tickers t
    where t.id=o.ticker_id and t.symbol=p_symbol and t.season_id=(select id from public.seasons where status='open');
  get diagnostics v_rows=row_count;
  return cancelled or v_rows>0;
end $$;
create function xtal_private.losi_event_staff_glide(p_ticker bigint) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object('targetPrice',e.target_price::text,'glideUntil',to_timestamp(e.end_step*15),
    'holdUntil',to_timestamp(e.end_step*15),'oneTime',true)
  from xtal_private.losi_timed_event e where e.ticker_id=p_ticker and e.status='running'
    and clock_timestamp()<to_timestamp(e.end_step*15)
$$;
revoke all on function xtal_private.losi_event_staff_glide(bigint) from public,anon,authenticated,service_role;
do $staff_patch$ declare d text; needle text; replacement text; begin
  select pg_get_functiondef('xtal_private.admin_engine_glide(text,bigint,interval,interval)'::regprocedure) into d;
  needle:='  select id into v_season from public.seasons where status = ''open'';';
  if length(d)-length(replace(d,needle,''))<>length(needle) then raise exception 'Unexpected admin glide; review contract'; end if;
  replacement:='  if p_symbol=''LOSI'' and exists(select 1 from xtal_private.losi_timed_event where singleton and status=''running'' and now()<to_timestamp(end_step*15)) then raise exception ''TIMED_EVENT_ACTIVE: stop the one-time event first''; end if;' || chr(10) || needle;
  execute replace(d,needle,replacement);
  select pg_get_functiondef('public.staff_market()'::regprocedure) into d;
  needle:='''glide'', (select jsonb_build_object(';
  if length(d)-length(replace(d,needle,''))<>length(needle) then raise exception 'Unexpected staff market; review contract'; end if;
  d:=replace(d,needle,'''glide'', coalesce(xtal_private.losi_event_staff_glide(t.id), (select jsonb_build_object(');
  needle:='and o.hold_until > clock_timestamp()))';
  if length(d)-length(replace(d,needle,''))<>length(needle) then raise exception 'Unexpected staff market ending; review contract'; end if;
  execute replace(d,needle,'and o.hold_until > clock_timestamp())))');
end $staff_patch$;
