-- One-time price glide (owner request, 2 Nov 2026): bring a coin that ran far from its start slowly back to a
-- chosen price, using the engine's own swing mechanics instead of a manual price change.
--
-- An override row gives one coin a swing target that slides log-linearly from where the coin was when the glide
-- began (from_mult, its pool cash over seed cash) to target_price over glide_until, then stays there until
-- hold_until. The engine keeps doing what it always does: random steps that lean toward the target, zero-sum,
-- inside the band, funded by and paid to the other coins. The other coins' targets are rescaled so the targets
-- still add up to the seed cash. When hold_until passes, the row is ignored and the coin is normal again.
-- Without an override row the targets are exactly what they were before this migration.
--
-- Control (owner, SQL only; no client can reach any of this):
--   select xtal_private.admin_engine_glide('LOSI', 5200, interval '24 hours', interval '24 hours');
--   select xtal_private.admin_engine_glide_stop('LOSI');

create table xtal_private.engine_target_override (
  ticker_id bigint primary key references public.tickers (id) on delete cascade,
  season_id bigint not null references public.seasons (id),
  target_price bigint not null check (target_price between 1 and 1000000), -- hundredths of an XT per whole coin
  from_mult double precision not null check (from_mult > 0),
  starts_at timestamptz not null,
  glide_until timestamptz not null,
  hold_until timestamptz not null,
  created_at timestamptz not null default now(),
  check (glide_until > starts_at and hold_until >= glide_until)
);
alter table xtal_private.engine_target_override enable row level security;
revoke all on xtal_private.engine_target_override from public, anon, authenticated;

-- The override target for a coin right now, as a multiple of its seed cash, or null when there is none. The end
-- point follows the pool's current coins, so the coin lands on target_price even after trades change its pool.
create function xtal_private.engine_override_mult(p_season bigint, p_ticker bigint) returns double precision
language sql stable set search_path = '' as $$
  select exp(ln(o.from_mult)
             + (ln(o.target_price::double precision * p.coins / 1e6 / p.seed_cash) - ln(o.from_mult))
               * least(1, greatest(0, extract(epoch from now() - o.starts_at)
                                      / extract(epoch from o.glide_until - o.starts_at))))
    from xtal_private.engine_target_override o
    join public.pools p on p.ticker_id = o.ticker_id
   where o.ticker_id = p_ticker and o.season_id = p_season and now() < o.hold_until and p.coins > 0
$$;

-- Same function as in 20261101130000_engine_swings.sql; only the override step at the end is new.
create or replace function xtal_private.engine_swing_targets(p_secret bytea, p_season bigint, p_round bigint, p_live bigint[])
returns table (ticker_id bigint, mult double precision)
language plpgsql stable set search_path = '' as $$
declare
  c xtal_private.engine_config%rowtype; n integer := coalesce(array_length(p_live, 1), 0); i integer;
  v_x double precision[] := '{}'; v_seed double precision[] := '{}'; v_z double precision;
  v_sum_seed double precision := 0; v_sum_e double precision := 0; lo double precision; hi double precision;
  v_m double precision[] := '{}'; v_ov double precision[] := '{}'; v_fix double precision := 0;
  v_free double precision := 0; v_scale double precision;
begin
  select * into c from xtal_private.engine_config;
  if n = 0 then return; end if;
  lo := 1 - c.band_bps / 10000.0 + 0.05;
  hi := 1 + c.band_up_bps / 10000.0 - 0.05;
  for i in 1 .. n loop
    -- Left-skewed draw: mean 0, but the median sits above the mean, so most coins' targets are a little above
    -- the market average (they creep up) and now and then one coin gets a deep target (it crashes).
    v_z := -ln(greatest(1 - xtal_private.rand_u(p_secret, p_season, p_round, p_live[i], 'swing_z1'), 1e-12));
    v_x := v_x || (-c.swing_sigma * (v_z - 1))::double precision;
    v_seed := v_seed || (select seed_cash::double precision from public.pools where public.pools.ticker_id = p_live[i]);
    v_sum_seed := v_sum_seed + v_seed[i];
    v_sum_e := v_sum_e + v_seed[i] * exp(v_x[i]);
  end loop;
  for i in 1 .. n loop
    v_m := v_m || greatest(lo, least(hi, exp(v_x[i]) * v_sum_seed / v_sum_e));
    v_ov := v_ov || xtal_private.engine_override_mult(p_season, p_live[i]);
  end loop;
  -- One-time glides: an overridden coin takes its glide target; the others are rescaled so the seed-weighted
  -- targets still add up to the seed cash (they receive what the overridden coin gives up, or pay for its rise).
  if exists (select 1 from unnest(v_ov) o where o is not null) then
    for i in 1 .. n loop
      if v_ov[i] is not null then
        v_m[i] := greatest(lo, least(hi, v_ov[i]));
        v_fix := v_fix + v_seed[i] * v_m[i];
      else
        v_free := v_free + v_seed[i] * v_m[i];
      end if;
    end loop;
    if v_free > 0 then
      v_scale := greatest(0, v_sum_seed - v_fix) / v_free;
      for i in 1 .. n loop
        if v_ov[i] is null then v_m[i] := greatest(lo, least(hi, v_m[i] * v_scale)); end if;
      end loop;
    end if;
  end if;
  for i in 1 .. n loop
    ticker_id := p_live[i];
    mult := v_m[i];
    return next;
  end loop;
end $$;

-- A gliding coin gets no crash or spike events (and no event warning), so its walk back stays gradual. Every random
-- draw is still made in the same order, so the other coins' events are exactly what they would have been.
do $$ declare d text; a text := E'    return next;\n  end loop;';
begin
  select pg_get_functiondef('xtal_private.engine_day_events(bytea,bigint,integer,bigint[])'::regprocedure) into d;
  if position(a in d) = 0 or position(a in substr(d, position(a in d) + 1)) > 0 then
    raise exception 'unexpected engine_day_events body';
  end if;
  execute replace(d, a, E'    if xtal_private.engine_override_mult(p_season, ticker_id) is null then return next; end if;\n  end loop;');
end $$;

-- Starts (or restarts) a glide for a coin of the open season, from where it is now.
create function xtal_private.admin_engine_glide(p_symbol text, p_target_price bigint, p_glide interval, p_hold interval)
returns jsonb
language plpgsql set search_path = '' as $$
declare v_season bigint; v_ticker bigint; v_cash bigint; v_seed bigint;
begin
  if p_glide is null or p_glide < interval '1 hour' or p_glide > interval '7 days'
     or p_hold is null or p_hold < interval '0' or p_hold > interval '7 days' then
    raise exception 'glide must be 1 hour to 7 days and hold 0 to 7 days';
  end if;
  select id into v_season from public.seasons where status = 'open';
  select t.id, p.cash, p.seed_cash into v_ticker, v_cash, v_seed
    from public.tickers t join public.pools p on p.ticker_id = t.id
   where t.season_id = v_season and t.symbol = p_symbol;
  if v_ticker is null then raise exception 'no coin % in the open season', p_symbol; end if;
  insert into xtal_private.engine_target_override
         (ticker_id, season_id, target_price, from_mult, starts_at, glide_until, hold_until)
  values (v_ticker, v_season, p_target_price, v_cash::double precision / v_seed, now(), now() + p_glide, now() + p_glide + p_hold)
  on conflict (ticker_id) do update
     set season_id = excluded.season_id, target_price = excluded.target_price, from_mult = excluded.from_mult,
         starts_at = excluded.starts_at, glide_until = excluded.glide_until, hold_until = excluded.hold_until,
         created_at = now();
  return jsonb_build_object('symbol', p_symbol, 'from_mult', round((v_cash::numeric / v_seed), 4),
    'target_price', p_target_price, 'glide_until', now() + p_glide, 'hold_until', now() + p_glide + p_hold);
end $$;

-- Ends a glide at once; the coin is normal again from the next engine step.
create function xtal_private.admin_engine_glide_stop(p_symbol text) returns boolean
language plpgsql set search_path = '' as $$
declare v_rows integer;
begin
  delete from xtal_private.engine_target_override o
   using public.tickers t
   where t.id = o.ticker_id and t.symbol = p_symbol
     and t.season_id = (select id from public.seasons where status = 'open');
  get diagnostics v_rows = row_count;
  return v_rows > 0;
end $$;

revoke all on function xtal_private.engine_override_mult(bigint, bigint) from public, anon, authenticated, service_role;
revoke all on function xtal_private.engine_swing_targets(bytea, bigint, bigint, bigint[]) from public, anon, authenticated, service_role;
revoke all on function xtal_private.admin_engine_glide(text, bigint, interval, interval) from public, anon, authenticated, service_role;
revoke all on function xtal_private.admin_engine_glide_stop(text) from public, anon, authenticated, service_role;
