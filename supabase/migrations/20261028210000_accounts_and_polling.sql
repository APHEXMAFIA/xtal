-- Account safety (no device fingerprinting) and lighter polling.
--
-- Invites: codes can be cancelled (revoked) and given an expiry, so a lost or leftover card stops working.
-- Suspension: an admin can suspend an account confirmed to be an extra/alt account. It can still sign in and
--   read, but can't trade, isn't ranked, and isn't granted cash in later seasons.
-- Shared-browser flag: the sign-in and join routes keep a random first-party browser token (not a fingerprint)
--   and record HMAC(token) per account. Admins see browsers used by more than one account. Nothing is blocked
--   automatically; shared family or school computers are normal. Rows older than 30 days are deleted.
-- Polling: get_market tells each client how long to wait before its next poll (peak / normal / after hours /
--   quiet), and a changed response carries the caller's own cash and holdings so clients rarely need /snapshot.

-- ---------------------------------------------------------------------------
-- 1. Invites: revoke and expire
-- ---------------------------------------------------------------------------
alter table public.invite_codes
  add column revoked_at timestamptz,
  add column expires_at timestamptz,
  add constraint invite_not_revoked_after_use check (used_by is null or revoked_at is null);

create or replace function xtal_private.on_auth_user_created() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_username text := new.raw_user_meta_data ->> 'username';
  v_code text := coalesce(current_setting('xtal.join_code', true), '');
  v_season public.seasons%rowtype;
begin
  -- One code per inserted row: clear it so a later insert in the same transaction cannot reuse it.
  perform set_config('xtal.join_code', '', true);

  -- Same lock as trades: waits for an in-progress weekly reset to finish so the new
  -- player is granted exactly once, in whichever season is open after it.
  perform pg_advisory_xact_lock_shared(xtal_private.season_lock_key());

  if not xtal_private.username_valid(v_username)
     or new.email is distinct from v_username || '@xtal.local'
     or v_code !~ '^[A-HJ-NP-Z2-9]{8}$' then
    raise exception 'JOIN_REJECTED' using errcode = 'XT403';
  end if;

  -- Revoked and expired codes fail exactly like unknown or used ones (same generic error to the player).
  update public.invite_codes set used_by = new.id, used_at = now()
   where code = v_code and used_by is null and revoked_at is null and (expires_at is null or expires_at > now());
  if not found then raise exception 'JOIN_REJECTED' using errcode = 'XT403'; end if;

  -- Unique violation on username also aborts the whole user creation.
  insert into public.profiles (user_id, username, display_name) values (new.id, v_username, v_username);

  select * into v_season from public.seasons where status = 'open' for share;
  if found then perform xtal_private.grant_wallet(new.id, v_season.id); end if;
  return new;
end $$;

-- ---------------------------------------------------------------------------
-- 2. Suspension
-- ---------------------------------------------------------------------------
alter table public.profiles
  add column suspended_at timestamptz,
  add column suspended_note text check (suspended_note is null or char_length(suspended_note) <= 200);

-- Same columns as before; a suspended account gets rank NULL and is ranked after everyone else, so the
-- ranks of everyone else stay 1..n with no gaps. Callers that build leaderboards skip rank IS NULL.
create or replace function xtal_private.season_standings(p_season_id bigint)
returns table (user_id uuid, username text, cash bigint, start_cash bigint,
               net_worth bigint, pct_return_bps bigint, rank bigint)
language sql stable set search_path = '' as $$
  with nw as (
    select w.user_id, w.cash, w.start_cash,
           w.cash + coalesce((
             select sum(xtal_private.liquidation_value(p.cash, p.coins, h.coins))
               from public.holdings h
               join public.pools p on p.ticker_id = h.ticker_id
              where h.user_id = w.user_id and p.season_id = w.season_id and h.coins > 0), 0)::bigint as net_worth
      from public.wallets w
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

create or replace function xtal_private.refresh_leaderboard()
returns jsonb
language plpgsql set search_path = '' as $$
declare v_season_id bigint; v_rows integer;
begin
  select id into v_season_id from public.seasons where status = 'open';
  delete from xtal_private.leaderboard_cache where true;
  if v_season_id is null then return jsonb_build_object('action', 'none', 'reason', 'NO_OPEN_SEASON'); end if;
  insert into xtal_private.leaderboard_cache (season_id, user_id, rank, pct_return_bps, refreshed_at)
    select v_season_id, s.user_id, s.rank, s.pct_return_bps, now()
      from xtal_private.season_standings(v_season_id) s where s.rank is not null;
  get diagnostics v_rows = row_count;
  return jsonb_build_object('action', 'refreshed', 'season_id', v_season_id::text, 'rows', v_rows);
end $$;

-- Suspended accounts aren't granted cash in new seasons (their past seasons stay as they were).
create or replace function xtal_private.grant_wallet(p_user_id uuid, p_season_id bigint) returns boolean
language plpgsql set search_path = '' as $$
declare v_start bigint := xtal_private.cfg('START_BALANCE'); v_rows integer;
begin
  if exists (select 1 from public.profiles where user_id = p_user_id and suspended_at is not null) then
    return false;
  end if;
  insert into public.wallets (user_id, season_id, cash, start_cash)
    values (p_user_id, p_season_id, v_start, v_start)
    on conflict (user_id, season_id) do nothing;
  get diagnostics v_rows = row_count;
  if v_rows = 0 then return false; end if;
  insert into public.ledger (season_id, user_id, type, cash_delta, coin_delta, fee, pool_cash_delta, pool_coin_delta)
    values (p_season_id, p_user_id, 'grant', v_start, 0, 0, 0, 0);
  return true;
end $$;

-- Final standings at the reset skip suspended accounts. Everything else is as in engine_v2.
create or replace function xtal_private.weekly_reset(p_now timestamptz default now())
returns jsonb
language plpgsql set search_path = '' as $$
declare
  v_old public.seasons%rowtype;
  v_new_id bigint;
  v_ends timestamptz;
begin
  perform pg_advisory_xact_lock(xtal_private.season_lock_key());
  perform pg_advisory_xact_lock(xtal_private.engine_lock_key());

  select * into v_old from public.seasons where status = 'open' for update;
  if not found then
    return jsonb_build_object('action', 'none', 'reason', 'NO_OPEN_SEASON');
  end if;
  if p_now < v_old.ends_at then
    return jsonb_build_object('action', 'none', 'reason', 'NOT_DUE',
                              'season_id', v_old.id::text, 'ends_at', v_old.ends_at);
  end if;

  insert into public.leaderboard_history (season_id, user_id, pct_return_bps, rank)
    select v_old.id, s.user_id, s.pct_return_bps, s.rank from xtal_private.season_standings(v_old.id) s
     where s.rank is not null;

  insert into xtal_private.price_candles (season_id, ticker_id, hour, open_e8, high_e8, low_e8, close_e8, ticks)
    select v_old.id, t.ticker_id, t.hour,
           (array_agg(t.p order by t.version))[1], max(t.p), min(t.p),
           (array_agg(t.p order by t.version desc))[1], count(*)
      from (select pt.ticker_id, pt.version, date_trunc('hour', pt.created_at) as hour,
                   div(pt.cash::numeric * 100000000, pt.coins)::bigint as p
              from xtal_private.price_ticks pt where pt.season_id = v_old.id) t
     group by t.ticker_id, t.hour;
  delete from xtal_private.price_ticks where season_id = v_old.id;

  update public.seasons set status = 'closed', closed_at = p_now where id = v_old.id;

  v_ends := xtal_private.next_season_end(v_old.ends_at, p_now);
  v_new_id := xtal_private.open_season(p_now, v_ends);
  perform xtal_private.refresh_leaderboard();

  return jsonb_build_object('action', 'reset', 'closed_season_id', v_old.id::text,
                            'new_season_id', v_new_id::text, 'ends_at', v_ends);
end $$;

-- ---------------------------------------------------------------------------
-- 3. Shared-browser flag (admin review only)
-- ---------------------------------------------------------------------------
create table xtal_private.browser_signins (
  browser_hash text not null check (browser_hash ~ '^[0-9a-f]{64}$'),
  user_id uuid not null references public.profiles (user_id),
  first_at timestamptz not null default now(),
  last_at timestamptz not null default now(),
  times integer not null default 1,
  primary key (browser_hash, user_id)
);
create index browser_signins_last on xtal_private.browser_signins (last_at);
alter table xtal_private.browser_signins enable row level security;
revoke all on xtal_private.browser_signins from anon, authenticated, service_role;

-- Called by the sign-in and join routes with the secret key, after a successful sign-in. Best effort.
create function public.server_record_browser(p_browser_hash text, p_user_id uuid)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_browser_hash is null or p_browser_hash !~ '^[0-9a-f]{64}$' or p_user_id is null then return; end if;
  insert into xtal_private.browser_signins (browser_hash, user_id) values (p_browser_hash, p_user_id)
    on conflict (browser_hash, user_id) do update set last_at = now(), times = xtal_private.browser_signins.times + 1;
end $$;
revoke execute on function public.server_record_browser(text, uuid) from public, anon, authenticated;
grant execute on function public.server_record_browser(text, uuid) to service_role;

-- Retention: the daily cleanup job also drops browser rows older than 30 days.
create or replace function xtal_private.cleanup_job_history()
returns jsonb
language plpgsql set search_path = '' as $$
declare v_rows integer; v_browsers integer;
begin
  delete from cron.job_run_details where end_time < now() - interval '7 days';
  get diagnostics v_rows = row_count;
  delete from xtal_private.browser_signins where last_at < now() - interval '30 days';
  get diagnostics v_browsers = row_count;
  return jsonb_build_object('action', 'cleaned', 'rows', v_rows, 'browser_rows', v_browsers);
end $$;

-- ---------------------------------------------------------------------------
-- 4. Trades: suspended accounts can't trade
-- ---------------------------------------------------------------------------
create function xtal_private.require_not_suspended(p_user_id uuid) returns void
language plpgsql stable set search_path = '' as $$
begin
  if exists (select 1 from public.profiles where user_id = p_user_id and suspended_at is not null) then
    perform xtal_private.raise_code('ACCOUNT_SUSPENDED');
  end if;
end $$;

-- execute_trade from engine_v2 with one added check right after authentication.
do $$
declare v_def text := pg_get_functiondef('public.execute_trade(bigint,text,bigint,bigint)'::regprocedure);
begin
  if position('require_not_suspended' in v_def) = 0 then
    v_def := replace(v_def,
      $q$  if v_uid is null then perform xtal_private.raise_code('NOT_AUTHENTICATED'); end if;$q$,
      $q$  if v_uid is null then perform xtal_private.raise_code('NOT_AUTHENTICATED'); end if;
  perform xtal_private.require_not_suspended(v_uid);$q$);
    if position('require_not_suspended' in v_def) = 0 then raise exception 'execute_trade patch point not found'; end if;
    execute v_def;
  end if;
end $$;

-- ---------------------------------------------------------------------------
-- 5. Polling: server-suggested interval, and the caller's own cash and holdings
-- ---------------------------------------------------------------------------
alter table xtal_private.engine_config
  add column poll_peak_ms integer not null default 5000 check (poll_peak_ms between 3000 and 120000),
  add column poll_normal_ms integer not null default 15000 check (poll_normal_ms between 3000 and 120000),
  add column poll_after_hours_ms integer not null default 45000 check (poll_after_hours_ms between 3000 and 120000),
  add column poll_quiet_ms integer not null default 60000 check (poll_quiet_ms between 3000 and 120000),
  add column peak_trades_5m integer not null default 3 check (peak_trades_5m >= 1),
  add column quiet_after_minutes integer not null default 30 check (quiet_after_minutes between 1 and 1440);

create index ledger_trades_recent on public.ledger (season_id, created_at) where type in ('buy', 'sell');

-- Peak: at least peak_trades_5m trades in the last 5 minutes (daytime). After hours: 22:00-07:00 LA.
-- Quiet: no trade for quiet_after_minutes. Otherwise normal.
create function xtal_private.suggested_poll_ms(p_season_id bigint)
returns integer
language sql stable set search_path = '' as $$
  select case
    when xtal_private.engine_after_hours(floor(extract(epoch from now()) / c.step_seconds)::bigint,
                                         c.step_seconds, c.ah_start_hour, c.ah_end_hour) then c.poll_after_hours_ms
    when (select count(*) from public.ledger l where l.season_id = p_season_id and l.type in ('buy', 'sell')
            and l.created_at > now() - interval '5 minutes') >= c.peak_trades_5m then c.poll_peak_ms
    when not exists (select 1 from public.ledger l where l.season_id = p_season_id and l.type in ('buy', 'sell')
            and l.created_at > now() - make_interval(mins => c.quiet_after_minutes)) then c.poll_quiet_ms
    else c.poll_normal_ms end
    from xtal_private.engine_config c
$$;

create or replace function public.get_market(p_since bigint default null)
returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := xtal_private.require_player();
  v_version bigint;
  v_season record;
  v_ticks jsonb;
  v_count integer;
  v_catchup jsonb;
  v_poll integer;
begin
  begin
    perform xtal_private.advance_market(false);
  exception when others then
    perform xtal_private.engine_log_error('get_market', sqlerrm);
  end;
  select version, last_catchup into v_version, v_catchup from xtal_private.market_state;
  select * into v_season from xtal_private.market_season();
  v_poll := coalesce(xtal_private.suggested_poll_ms(v_season.id), 15000);
  if p_since is not null and p_since >= v_version then
    return jsonb_build_object('version', v_version::text, 'changed', false, 'server_time', now(),
      'regime', xtal_private.engine_regime(), 'poll_ms', v_poll,
      'season', case when v_season.id is null then null else
        jsonb_build_object('id', v_season.id::text, 'status', v_season.status) end);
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
    'regime', xtal_private.engine_regime(), 'poll_ms', v_poll,
    'season', case when v_season.id is null then null else
      jsonb_build_object('id', v_season.id::text, 'status', v_season.status) end,
    'pools', coalesce((
      select jsonb_agg(jsonb_build_object('ticker_id', p.ticker_id::text, 'cash', p.cash::text,
                                          'coins', p.coins::text) order by p.ticker_id)
        from public.pools p join public.tickers t on t.id = p.ticker_id
       where p.season_id = v_season.id and t.approved), '[]'::jsonb),
    'ticks', case when v_count > 500 then '[]'::jsonb else v_ticks end,
    'ticks_truncated', v_count > 500,
    'catchup', case when v_catchup is not null and p_since is not null
                     and (v_catchup ->> 'version')::bigint > p_since then v_catchup end,
    -- the caller's own balances, so a changed poll can refresh the portfolio without /snapshot
    'me', (select jsonb_build_object(
             'cash', w.cash::text,
             'holdings', coalesce((select jsonb_agg(jsonb_build_object('ticker_id', h.ticker_id::text, 'coins', h.coins::text)
                                                    order by h.ticker_id)
                                     from public.holdings h join public.pools p on p.ticker_id = h.ticker_id
                                    where h.user_id = v_uid and p.season_id = v_season.id and h.coins > 0), '[]'::jsonb),
             'last_receipt_id', (select max(l.id)::text from public.ledger l
                                  where l.user_id = v_uid and l.season_id = v_season.id and l.type in ('buy', 'sell')))
             from public.wallets w where w.user_id = v_uid and w.season_id = v_season.id));
end $$;

-- ---------------------------------------------------------------------------
-- 6. Admin views (codes are never returned)
-- ---------------------------------------------------------------------------
create function xtal_private.admin_invite_report(p_batch text)
returns table (username text, redeemed_at timestamptz, suspended boolean)
language sql stable set search_path = '' as $$
  select pr.username, ic.used_at, pr.suspended_at is not null
    from public.invite_codes ic join public.profiles pr on pr.user_id = ic.used_by
   where ic.batch = p_batch order by ic.used_at
$$;

create function xtal_private.admin_shared_browsers(p_days integer default 7)
returns table (browser text, accounts text[], last_seen timestamptz)
language sql stable set search_path = '' as $$
  select left(b.browser_hash, 8), array_agg(pr.username order by pr.username), max(b.last_at)
    from xtal_private.browser_signins b join public.profiles pr on pr.user_id = b.user_id
   where b.last_at > now() - make_interval(days => p_days)
   group by b.browser_hash having count(*) > 1
   order by max(b.last_at) desc
$$;

-- Pairs of accounts that repeatedly trade the same ticker in opposite directions within 60 seconds
-- (a pump-and-dump pattern between a main and an extra account). A lead to look into, not proof.
create function xtal_private.admin_trade_overlap(p_season_id bigint default null, p_min_pairs integer default 3)
returns table (account_a text, account_b text, ticker text, pairs bigint)
language sql stable set search_path = '' as $$
  with s as (select coalesce(p_season_id, (select id from public.seasons where status = 'open')) id),
  t as (select l.user_id, l.ticker_id, l.type, l.created_at from public.ledger l, s
         where l.season_id = s.id and l.type in ('buy', 'sell'))
  select pa.username, pb.username, tk.symbol, count(*)
    from t a join t b on a.ticker_id = b.ticker_id and a.user_id < b.user_id and a.type <> b.type
                     and abs(extract(epoch from a.created_at - b.created_at)) <= 60
    join public.profiles pa on pa.user_id = a.user_id
    join public.profiles pb on pb.user_id = b.user_id
    join public.tickers tk on tk.id = a.ticker_id
   group by 1, 2, 3 having count(*) >= p_min_pairs
   order by 4 desc
$$;

revoke execute on all functions in schema xtal_private from public, anon, authenticated, service_role;
