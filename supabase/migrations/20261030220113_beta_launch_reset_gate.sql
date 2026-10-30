-- The launch queue must stay closed if Sunday's season reset has not completed.
-- A successfully opened season and all its pools are created atomically by open_season.
-- The beta cutoff is 2026-11-01 18:00 America/Los_Angeles (02:00 UTC Monday).
create function xtal_private.launch_season_ready() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.seasons s
     where s.status = 'open'
       and s.starts_at >= timestamptz '2026-11-02 02:00:00+00'
       and s.starts_at <= now() and s.ends_at > now()
       and (select count(*) from public.tickers t where t.season_id = s.id and t.approved) between 2 and 10
       and not exists (
         select 1 from public.tickers t
          where t.season_id = s.id and t.approved
            and not exists (select 1 from public.pools p where p.ticker_id = t.id and p.season_id = s.id)
       )
  )
$$;
revoke all on function xtal_private.launch_season_ready() from public, anon, authenticated, service_role;

create or replace function public.market_access_allowed() returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null and now() >= timestamptz '2026-11-02 15:00:00+00'
    and xtal_private.launch_season_ready()
    and exists(select 1 from auth.sessions s where s.id::text = (auth.jwt()->>'session_id') and s.user_id = auth.uid())
    and exists(select 1 from xtal_private.launch_queue q where q.user_id = auth.uid() and q.admitted_at is not null)
$$;

create or replace function xtal_private.admit_launch_batch() returns integer
language plpgsql security definer set search_path = '' as $$
declare v_count integer;
begin
  if now() < timestamptz '2026-11-02 15:00:00+00' then return 0; end if;
  perform pg_advisory_xact_lock(820243776012);
  -- Hold the same lock that the weekly reset takes exclusively while deciding
  -- whether the new season is ready and recording admissions.
  perform pg_advisory_xact_lock_shared(xtal_private.season_lock_key());
  if not xtal_private.launch_season_ready() then return 0; end if;
  if exists(select 1 from xtal_private.launch_queue where admitted_at >= date_trunc('minute', now())) then return 0; end if;
  with next_batch as (
    select queue_no from xtal_private.launch_queue where admitted_at is null order by queue_no limit 100 for update
  ) update xtal_private.launch_queue q set admitted_at = now() from next_batch b where q.queue_no = b.queue_no;
  get diagnostics v_count = row_count;
  return v_count;
end $$;

notify pgrst, 'reload schema';
