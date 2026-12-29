-- Machinery for a faster market that does not fill the database (owner request, 27 Dec 2026).
-- Nothing changes until it is switched on (docs/fast_market_on.sql; docs/fast_market_off.sql switches it back).
-- With engine_config.sum_moves on, routine engine moves are added up per coin and hour in xtal_private.engine_flow
-- instead of one ledger row per move. The ledger stays append-only and nothing in it is removed. Trades, seeds, grants
-- and catch-up moves still go to the ledger.
begin;
select set_config('lock_timeout', '3s', true);

alter table xtal_private.engine_config add column sum_moves boolean not null default false;

-- last_step_no/last_jump_idx refuse a move that was already counted (the job the ledger's unique index does).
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
declare
  i integer;
  v_rows integer;
  v_sum boolean := p_kind = 'engine' and coalesce((select c.sum_moves from xtal_private.engine_config c), false);
begin
  if (select sum(d) from unnest(p_deltas) d) <> 0 then raise exception 'ENGINE_NOT_ZERO_SUM'; end if;
  perform set_config('xtal.pool_change_source', case p_kind when 'engine' then 'engine' else 'catchup' end, true);
  for i in 1 .. array_length(p_tickers, 1) loop
    continue when p_deltas[i] = 0;
    update public.pools set cash = cash + p_deltas[i], rot_net = rot_net + p_deltas[i], updated_at = now()
     where ticker_id = p_tickers[i];
    perform xtal_private.engine_touch_ema(p_tickers[i]);
    if v_sum then
      insert into xtal_private.engine_flow as f (season_id, ticker_id, hour, delta, moves, last_step_no, last_jump_idx)
        values (p_season, p_tickers[i], date_trunc('hour', now()), p_deltas[i], 1, p_step, p_jump_idx)
      on conflict (season_id, ticker_id, hour) do update
        set delta = f.delta + excluded.delta, moves = f.moves + 1,
            last_step_no = excluded.last_step_no, last_jump_idx = excluded.last_jump_idx
      where (f.last_step_no, f.last_jump_idx) < (excluded.last_step_no, excluded.last_jump_idx);
      get diagnostics v_rows = row_count;
      if v_rows <> 1 then raise exception 'ENGINE_STEP_REPLAY: step %', p_step; end if;
    else
      insert into public.ledger (season_id, ticker_id, type, cash_delta, coin_delta, fee,
                                 pool_cash_delta, pool_coin_delta, step_no, jump_idx)
        values (p_season, p_tickers[i], p_kind, 0, 0, 0, p_deltas[i], 0, p_step, p_jump_idx);
    end if;
  end loop;
  perform set_config('xtal.pool_change_source', '', true);
end $$;

-- One engine chart point per coin per transaction while summing: a step moves a coin several times (its own move and
-- as a donor to others) with one shared timestamp, so charts only ever showed the last. Without this the chart history
-- grows with the square of the number of coins. The row keeps its first version, which nobody else has seen yet.
create or replace function xtal_private.on_pool_change() returns trigger
language plpgsql set search_path = '' as $$
declare v_version bigint; v_source text;
begin
  if tg_op = 'UPDATE' and new.cash = old.cash and new.coins = old.coins then return null; end if;
  update xtal_private.market_state set version = version + 1, updated_at = now()
   where id returning version into v_version;
  v_source := case when tg_op = 'INSERT' then 'seed'
                   else coalesce(nullif(current_setting('xtal.pool_change_source', true), ''), 'trade') end;
  if v_source = 'engine' and (select c.sum_moves from xtal_private.engine_config c) then
    update xtal_private.price_ticks set cash = new.cash, coins = new.coins
     where ticker_id = new.ticker_id and season_id = new.season_id and created_at = now() and source = 'engine';
    if found then return null; end if;
  end if;
  insert into xtal_private.price_ticks (version, season_id, ticker_id, cash, coins, source)
    values (v_version, new.season_id, new.ticker_id, new.cash, new.coins, v_source);
  return null;
end $$;

-- Small edits to two long functions; each needle must occur exactly once or the whole migration stops.
create function pg_temp.patch(p_fn text, p_old text, p_new text) returns void language plpgsql as $$
declare d text := pg_get_functiondef(p_fn::regprocedure);
begin
  if (length(d) - length(replace(d, p_old, ''))) <> length(p_old) then
    raise exception 'patch text not found exactly once in %: %', p_fn, p_old;
  end if;
  execute replace(d, p_old, p_new);
end $$;

-- The bookkeeping checks count engine_flow like ledger rows, and each hour of it must sum to zero.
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
  $b$  -- Read the settings again under the lock: a new step length may have committed while this call was waiting.
  select * into c from xtal_private.engine_config;
  v_cur := floor(extract(epoch from now()) / c.step_seconds)::bigint;
  -- Pools before market_state:$b$);

-- The engine job runs once per step (pg_cron takes 1 to 59 seconds).
create or replace function xtal_private.admin_schedule_jobs(p_on boolean)
returns jsonb
language plpgsql set search_path = '' as $$
begin
  perform cron.unschedule(j.jobname) from cron.job j where j.jobname like 'xtal-%';
  if p_on then
    perform cron.schedule('xtal-engine',
      (select least(step_seconds, 59) from xtal_private.engine_config) || ' seconds',
      $c$set statement_timeout = '10s'; select xtal_private.engine_tick()$c$);
    perform cron.schedule('xtal-season-clock', '1 * * * *',
      $c$set statement_timeout = '120s'; select xtal_private.run_job('season_clock')$c$);
    perform cron.schedule('xtal-invariants', '31 * * * *',
      $c$set statement_timeout = '120s'; select xtal_private.run_job('invariants')$c$);
    perform cron.schedule('xtal-cleanup', '15 4 * * *',
      $c$set statement_timeout = '120s'; select xtal_private.run_job('cleanup')$c$);
  end if;
  return jsonb_build_object('scheduled', (select coalesce(jsonb_agg(j.jobname order by j.jobname), '[]'::jsonb)
                                            from cron.job j where j.jobname like 'xtal-%'));
end $$;

-- Change the step length mid-season: step numbers are epoch / step_seconds, so the settings counted in steps and the
-- processed-step baseline are converted in the same transaction. The same length in minutes is kept.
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

commit;
