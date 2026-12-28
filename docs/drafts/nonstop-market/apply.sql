-- NON-STOP MARKET (proposal, not applied anywhere). Undo with revert.sql.
--
-- What it does, mid-season, in one transaction:
--   1. A pg_cron job advances the market every 5 seconds, players online or not, and fills price lines.
--   2. Steps go from 15 s to 5 s (the step baseline and the two *_since_step values are converted with it).
--   3. Faster, bigger-ranged movement day and night, and 5 s polling.
--   4. Storage: routine engine moves are summed per coin per hour in xtal_private.engine_flow instead of one ledger
--      row per move; old price ticks are thinned hourly (chart and weekly candle values are unchanged).
-- The ledger stays append-only. Catch-up moves, trades, seeds and grants still go to the ledger.
begin;
select set_config('lock_timeout', '5s', true);

-- Preflight: only on the definitions this was written against, and only once.
do $$
declare r record;
begin
  if to_regclass('xtal_private.nonstop_backup') is not null then
    raise exception 'nonstop: already applied';
  end if;
  for r in select * from (values
      ('xtal_private.advance_market(boolean)',                                        '817fc6aed3c35349e3e64fa212b97ca5'),
      ('xtal_private.engine_apply(bigint,bigint,smallint,text,bigint[],bigint[])',    '3b88d0a8e115a4511d54f37386f156d6'),
      ('xtal_private.on_pool_change()',                                               '38f8c6a111331237f519c6b0240d2e0c'),
      ('xtal_private.check_invariants()',                                             '1d41d973f4ed9c46bae0584e8efe3581'),
      ('xtal_private.admin_schedule_jobs(boolean)',                                   'b8b6d75647f9c8c271f1b7d16475d017')
    ) v(fn, md5)
  loop
    if (select md5(prosrc) from pg_proc where oid = to_regprocedure(r.fn)) is distinct from r.md5 then
      raise exception 'nonstop: % is not the expected definition', r.fn;
    end if;
  end loop;
  if (select step_seconds from xtal_private.engine_config) <> 15 then
    raise exception 'nonstop: step_seconds is not 15';
  end if;
end $$;

-- Nobody trades, resets or advances while the switch is made (same lock order as the weekly reset).
select pg_advisory_xact_lock(xtal_private.season_lock_key());
select pg_advisory_xact_lock(xtal_private.engine_lock_key());

-- What revert.sql puts back: the exact old function texts and the old settings.
create table xtal_private.nonstop_backup (key text primary key, value text not null, new_md5 text);
alter table xtal_private.nonstop_backup enable row level security;
revoke all on table xtal_private.nonstop_backup from public, anon, authenticated, service_role;
insert into xtal_private.nonstop_backup (key, value)
  select f, pg_get_functiondef(f::regprocedure) from unnest(array[
    'xtal_private.advance_market(boolean)',
    'xtal_private.engine_apply(bigint,bigint,smallint,text,bigint[],bigint[])',
    'xtal_private.on_pool_change()',
    'xtal_private.check_invariants()',
    'xtal_private.admin_schedule_jobs(boolean)']) f;
insert into xtal_private.nonstop_backup (key, value)
  select 'engine_config', to_jsonb(c)::text from xtal_private.engine_config c;

-- ---------------------------------------------------------------------------------------------------------------
-- Engine flow: the sum of routine engine moves per season, coin and hour. It counts in check_invariants exactly like
-- ledger rows did. last_step_no/last_jump_idx refuse a move that was already counted (the job the ledger's unique
-- index did).
create table xtal_private.engine_flow (
  season_id bigint not null references public.seasons (id),
  ticker_id bigint not null references public.tickers (id),
  hour timestamptz not null,
  delta bigint not null,
  moves integer not null,
  last_step_no bigint not null,
  last_jump_idx smallint not null,
  primary key (season_id, ticker_id, hour)
);
create index engine_flow_ticker on xtal_private.engine_flow (ticker_id);
alter table xtal_private.engine_flow enable row level security;
revoke all on table xtal_private.engine_flow from public, anon, authenticated, service_role;

create or replace function xtal_private.engine_apply(p_season bigint, p_step bigint, p_jump_idx smallint, p_kind text,
                                                     p_tickers bigint[], p_deltas bigint[])
returns void language plpgsql set search_path = '' as $$
declare i integer; v_n integer;
begin
  if (select sum(d) from unnest(p_deltas) d) <> 0 then raise exception 'ENGINE_NOT_ZERO_SUM'; end if;
  perform set_config('xtal.pool_change_source', case p_kind when 'engine' then 'engine' else 'catchup' end, true);
  for i in 1 .. array_length(p_tickers, 1) loop
    continue when p_deltas[i] = 0;
    update public.pools set cash = cash + p_deltas[i], rot_net = rot_net + p_deltas[i], updated_at = now()
     where ticker_id = p_tickers[i];
    perform xtal_private.engine_touch_ema(p_tickers[i]);
    if p_kind = 'engine' then
      insert into xtal_private.engine_flow as f (season_id, ticker_id, hour, delta, moves, last_step_no, last_jump_idx)
        values (p_season, p_tickers[i], date_trunc('hour', now()), p_deltas[i], 1, p_step, p_jump_idx)
      on conflict (season_id, ticker_id, hour) do update
        set delta = f.delta + excluded.delta, moves = f.moves + 1,
            last_step_no = excluded.last_step_no, last_jump_idx = excluded.last_jump_idx
      where (f.last_step_no, f.last_jump_idx) < (excluded.last_step_no, excluded.last_jump_idx);
      get diagnostics v_n = row_count;
      if v_n <> 1 then raise exception 'ENGINE_STEP_REPLAY: step %', p_step; end if;
    else
      insert into public.ledger (season_id, ticker_id, type, cash_delta, coin_delta, fee,
                                 pool_cash_delta, pool_coin_delta, step_no, jump_idx)
        values (p_season, p_tickers[i], p_kind, 0, 0, 0, p_deltas[i], 0, p_step, p_jump_idx);
    end if;
  end loop;
  perform set_config('xtal.pool_change_source', '', true);
end $$;

-- One engine price tick per coin per transaction: the moves of one tick share a timestamp, so charts only ever showed
-- the last of them. The row keeps its first version, which is still newer than anything a player has already read.
create or replace function xtal_private.on_pool_change() returns trigger
language plpgsql set search_path = '' as $$
declare v_version bigint; v_source text;
begin
  if tg_op = 'UPDATE' and new.cash = old.cash and new.coins = old.coins then return null; end if;
  update xtal_private.market_state set version = version + 1, updated_at = now()
   where id returning version into v_version;
  v_source := case when tg_op = 'INSERT' then 'seed'
                   else coalesce(nullif(current_setting('xtal.pool_change_source', true), ''), 'trade') end;
  if v_source = 'engine' then
    update xtal_private.price_ticks set cash = new.cash, coins = new.coins
     where ticker_id = new.ticker_id and created_at = now() and source = 'engine';
    if found then return null; end if;
  end if;
  insert into xtal_private.price_ticks (version, season_id, ticker_id, cash, coins, source)
    values (v_version, new.season_id, new.ticker_id, new.cash, new.coins, v_source);
  return null;
end $$;

-- Small edits to existing functions; each needle must occur exactly once.
create function pg_temp.patch(p_fn text, p_old text, p_new text) returns void language plpgsql as $$
declare d text := pg_get_functiondef(p_fn::regprocedure);
begin
  if (length(d) - length(replace(d, p_old, ''))) <> length(p_old) then
    raise exception 'nonstop: patch text not found exactly once in %: %', p_fn, p_old;
  end if;
  execute replace(d, p_old, p_new);
end $$;

-- The ledger checks count engine_flow too, and each hour of it must sum to zero.
select pg_temp.patch('xtal_private.check_invariants()',
  $a$from public.ledger where ticker_id is not null group by 1) l on l.ticker_id = p.ticker_id$a$,
  $b$from (select ticker_id, pool_cash_delta, pool_coin_delta from public.ledger where ticker_id is not null
                         union all select ticker_id, delta, 0 from xtal_private.engine_flow) m group by 1) l on l.ticker_id = p.ticker_id$b$);
select pg_temp.patch('xtal_private.check_invariants()',
  $a$select ticker_id, sum(pool_cash_delta) as cash from public.ledger
                  where type in ('rotation', 'engine', 'engine_catchup') group by 1$a$,
  $b$select ticker_id, sum(pool_cash_delta) as cash
                   from (select ticker_id, pool_cash_delta from public.ledger
                          where type in ('rotation', 'engine', 'engine_catchup')
                         union all select ticker_id, delta from xtal_private.engine_flow) m group by 1$b$);
select pg_temp.patch('xtal_private.check_invariants()',
  $a$group by season_id, step_no, type having sum(pool_cash_delta) <> 0$a$,
  $b$group by season_id, step_no, type having sum(pool_cash_delta) <> 0
    union all
    select jsonb_build_object('check', 'engine_flow_zero_sum', 'season_id', season_id::text,
             'hour', hour, 'sum', sum(delta)::text)
      from xtal_private.engine_flow group by season_id, hour having sum(delta) <> 0$b$);

-- A call that was waiting for the lock while the step length changed must not use the old one.
select pg_temp.patch('xtal_private.advance_market(boolean)',
  $a$  -- Pools before market_state:$a$,
  $b$  -- Read the step length again under the lock: a change may have committed while this call was waiting.
  select * into c from xtal_private.engine_config;
  v_cur := floor(extract(epoch from now()) / c.step_seconds)::bigint;
  -- Pools before market_state:$b$);

-- 'jobs on' must keep the new jobs ('jobs off' removes them: the market is then poll-driven again).
select pg_temp.patch('xtal_private.admin_schedule_jobs(boolean)',
  $a$$c$set statement_timeout = '120s'; select xtal_private.run_job('cleanup')$c$);$a$,
  $b$$c$set statement_timeout = '120s'; select xtal_private.run_job('cleanup')$c$);
    perform cron.schedule('xtal-engine', '5 seconds',
      $c$set statement_timeout = '20s'; select xtal_private.engine_tick()$c$);
    perform cron.schedule('xtal-thin', '7 * * * *',
      $c$set statement_timeout = '120s'; select xtal_private.thin_price_ticks()$c$);$b$);

-- ---------------------------------------------------------------------------------------------------------------
-- What the cron job runs: what get_market does, without a player. Price lines are filled when that feature exists
-- (looked up at run time, so this and the price-lines migration can be applied in either order).
create function xtal_private.engine_tick() returns jsonb
language plpgsql set search_path = '' as $$
declare v_moved integer := 0; v_filled integer := 0;
begin
  begin
    v_moved := xtal_private.advance_market(false);
  exception when others then
    perform xtal_private.engine_log_error('engine_tick', sqlerrm);
  end;
  if to_regprocedure('xtal_private.fill_price_lines()') is not null then
    begin
      v_filled := xtal_private.fill_price_lines();
    exception when others then
      perform xtal_private.engine_log_error('price_lines', sqlerrm);
    end;
  end if;
  return jsonb_build_object('moved', v_moved, 'filled', v_filled);
end $$;
revoke all on function xtal_private.engine_tick() from public, anon, authenticated, service_role;

-- Hourly. Engine ticks older than 2 hours keep, per coin: the last of each minute (charts) and the first, highest and
-- lowest of each hour (weekly candles). Trade, seed and catch-up ticks are all kept. Also trims the tick job's run log.
create function xtal_private.thin_price_ticks(p_now timestamptz default now()) returns jsonb
language plpgsql set search_path = '' as $$
declare v_ticks integer; v_runs integer;
begin
  with old as (
    select version, ticker_id, date_trunc('minute', created_at) as m, date_trunc('hour', created_at) as h,
           div(cash::numeric * 100000000, coins) as p, source
      from xtal_private.price_ticks where created_at < date_trunc('minute', p_now - interval '2 hours')
  ), ranked as (
    select version, source,
           row_number() over (partition by ticker_id, m order by version desc) as r_last,
           row_number() over (partition by ticker_id, h order by version) as r_first,
           row_number() over (partition by ticker_id, h order by p desc, version) as r_high,
           row_number() over (partition by ticker_id, h order by p, version) as r_low
      from old
  )
  delete from xtal_private.price_ticks t using ranked r
   where t.version = r.version and r.source = 'engine'
     and r.r_last > 1 and r.r_first > 1 and r.r_high > 1 and r.r_low > 1;
  get diagnostics v_ticks = row_count;
  delete from cron.job_run_details d using cron.job j
   where d.jobid = j.jobid and j.jobname = 'xtal-engine' and d.end_time < p_now - interval '1 hour';
  get diagnostics v_runs = row_count;
  return jsonb_build_object('ticks', v_ticks, 'runs', v_runs);
end $$;
revoke all on function xtal_private.thin_price_ticks(timestamptz) from public, anon, authenticated, service_role;

-- Change the step length safely at any time: step numbers are epoch / step_seconds, so the baseline and the two
-- *_since_step values are converted in the same transaction. Never moves the baseline behind a processed step.
create function xtal_private.admin_set_step_seconds(p_new integer) returns jsonb
language plpgsql set search_path = '' as $$
declare v_old integer; v_cur bigint;
begin
  perform pg_advisory_xact_lock(xtal_private.season_lock_key());
  perform pg_advisory_xact_lock(xtal_private.engine_lock_key());
  select step_seconds into v_old from xtal_private.engine_config for update;
  if p_new = v_old then return jsonb_build_object('changed', false); end if;
  update xtal_private.engine_config set
     step_seconds     = p_new,
     ah_every_steps   = greatest(1, round(ah_every_steps::numeric * v_old / p_new))::integer,
     quiet_gap_steps  = greatest(1, round(quiet_gap_steps::numeric * v_old / p_new))::integer,
     max_replay_steps = greatest(1, round(quiet_gap_steps::numeric * v_old / p_new))::integer,
     swing_anchor_since_step = ceil(swing_anchor_since_step::numeric * v_old / p_new)::bigint,
     swing_event_since_step  = ceil(swing_event_since_step::numeric * v_old / p_new)::bigint,
     updated_at = now()
   where true;
  v_cur := floor(extract(epoch from now()) / p_new)::bigint;
  update xtal_private.market_state set last_step_no = v_cur, last_step_at = now() where true;
  -- the new step numbers may be smaller than the old ones
  update xtal_private.engine_flow set last_step_no = 0, last_jump_idx = -1 where hour >= date_trunc('hour', now());
  return jsonb_build_object('changed', true, 'old', v_old, 'new', p_new, 'last_step_no', v_cur);
end $$;
revoke all on function xtal_private.admin_set_step_seconds(integer) from public, anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------------------
-- Switch: 5 s steps first (converts the step numbers), then the new settings.
select xtal_private.admin_set_step_seconds(5);

update xtal_private.engine_config set
  -- how often a coin moves in a step (10000 = always); the three tempos still change every 10 minutes
  calm_p_jump_bps = 3000, p_jump_bps = 5000, busy_p_jump_bps = 9000,
  -- night: every step instead of one in eight, smaller moves
  ah_every_steps = 1, ah_p_jump_bps = 5000,
  -- [weight, from bps, to bps]: mostly small ticks, now and then a burst
  tiers = '[[55, 8, 25], [30, 25, 60], [12, 60, 120], [3, 120, 250]]',
  ah_tiers = '[[75, 8, 25], [25, 25, 60]]',
  -- weaker, slower pull to the swing target (there are far more steps to pull in) and smaller targets
  swing_gain_up = 0.5, swing_gain_down = 1.2, swing_boost = 0.5, swing_sigma = 0.35,
  -- 5 minutes of missed steps are still replayed one by one; longer gaps get the one bounded catch-up
  quiet_gap_steps = 60, max_replay_steps = 60,
  poll_normal_ms = 5000, poll_quiet_ms = 5000, poll_peak_ms = 5000, poll_after_hours_ms = 5000,
  updated_at = now()
where true;

-- Start the jobs only if the other xtal jobs are on.
do $$
begin
  if exists (select 1 from cron.job where jobname like 'xtal-%') then
    perform cron.schedule('xtal-engine', '5 seconds',
      $c$set statement_timeout = '20s'; select xtal_private.engine_tick()$c$);
    perform cron.schedule('xtal-thin', '7 * * * *',
      $c$set statement_timeout = '120s'; select xtal_private.thin_price_ticks()$c$);
  else
    raise exception 'nonstop: cron jobs are off (run "jobs on" first)';
  end if;
end $$;

update xtal_private.nonstop_backup set new_md5 = (select md5(prosrc) from pg_proc where oid = to_regprocedure(key))
 where key <> 'engine_config';

do $$
declare v jsonb := xtal_private.check_invariants();
begin
  if jsonb_array_length(v) > 0 then raise exception 'nonstop: invariants failed %', v; end if;
end $$;

commit;
