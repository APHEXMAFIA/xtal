-- Read-only Season One checks. Changes nothing. Every row must show ok = true at the moment named in its "when" column.
--   pre-reset  : after staging, before 6:00 PM PT Sunday
--   post-reset : after the 6:01 PM clock run, before 7:00 AM Monday
--   opening    : after the first admission batch (7:00-7:02 AM) and before any trade
-- Rows marked "any" hold at every moment. Detail columns carry numbers to compare with the runbook.
with
want(symbol, name, price) as (values ('XTAL', 'XTAL Coin', 2400::bigint), ('ROGUE', 'Rogue Coin', 400), ('APHEX', 'Aphex Coin', 1500), ('LOSI', 'LOSI Coin', 5200)),
cur as (select s.id from public.seasons s where s.status = 'open'),
live as (select t.* from public.tickers t join cur on cur.id = t.season_id),
cfg as (select xtal_private.cfg('POOL_SEED_CASH') seed, xtal_private.cfg('START_BALANCE') start_bal)
select 'pre-reset' as "when", 'four approved coins staged exactly as approved' as check_name,
       (select count(*) from public.tickers where season_id is null) = 4
       and not exists (select 1 from want w full join public.tickers t on t.symbol = w.symbol and t.season_id is null
                        where w.symbol is null and t.season_id is null or (t.season_id is null and (t.name is distinct from w.name or t.start_price is distinct from w.price or not t.approved))) as ok,
       (select string_agg(symbol || '=' || start_price, ', ' order by symbol) from public.tickers where season_id is null) as detail
union all
select 'any', 'exactly one open season; trading not halted; money check clean',
       (select count(*) from public.seasons where status = 'open') = 1 and xtal_private.cfg('TRADING_HALTED') = 0 and xtal_private.check_invariants() = '[]'::jsonb,
       (select 'season ' || id || ' ends ' || ends_at from public.seasons where status = 'open')
union all
select 'post-reset', 'Season One is open with exactly the four coins, approved, none staged',
       (select count(*) from live) = 4 and (select count(*) from live where approved) = 4
       and not exists (select 1 from want w full join live l on l.symbol = w.symbol where w.symbol is null or l.symbol is null or l.name <> w.name or l.start_price <> w.price)
       and (select count(*) from public.tickers where season_id is null) = 0,
       (select string_agg(symbol, ',' order by symbol) from live)
union all
select 'post-reset', 'every pool: 1,500.00 XT cash, coins = floor(seed * 1e6 / start price), band -65% / +130%, untouched',
       (select count(*) from public.pools p join live l on l.id = p.ticker_id) = 4
       and not exists (select 1 from public.pools p join live l on l.id = p.ticker_id, cfg
                        where p.seed_cash <> cfg.seed or p.seed_coins <> (cfg.seed * 1000000) / l.start_price
                           or p.rot_limit * 10000 <> p.seed_cash * 6500 or p.rot_up_limit * 10000 <> p.seed_cash * 13000),
       (select string_agg(l.symbol || ' cash=' || p.cash || ' coins=' || p.coins || ' price_4dp=' || (div(p.cash::numeric * 100000000, p.coins) / 10000)::numeric(14, 4), '; ' order by l.symbol)
          from public.pools p join live l on l.id = p.ticker_id)
union all
select 'opening', 'before the first trade every pool still holds exactly its seed (opening prices = seeded prices)',
       not exists (select 1 from public.pools p join live l on l.id = p.ticker_id where p.cash <> p.seed_cash or p.coins <> p.seed_coins or p.rot_net <> 0)
       or exists (select 1 from public.ledger g join cur on cur.id = g.season_id where g.type in ('buy', 'sell')),
       (select count(*) from public.ledger g join cur on cur.id = g.season_id where g.type in ('engine', 'engine_catchup'))::text || ' engine moves in the open season'
union all
select 'post-reset', 'one seed row per pool; one grant per eligible player; no beta wallet; no beta in the standings',
       (select count(*) from public.ledger g join cur on cur.id = g.season_id where g.type = 'seed') = 4
       and (select count(*) from public.ledger g join cur on cur.id = g.season_id where g.type = 'grant')
           = (select count(*) from public.wallets w join cur on cur.id = w.season_id)
       and not exists (select 1 from public.wallets w join cur on cur.id = w.season_id join xtal_private.beta_accounts b on b.user_id = w.user_id)
       and not exists (select 1 from public.wallets w join cur on cur.id = w.season_id where w.cash <> (select start_bal from cfg) and not exists (select 1 from public.ledger g where g.user_id = w.user_id and g.season_id = w.season_id and g.type in ('buy', 'sell'))),
       (select count(*) from public.wallets w join cur on cur.id = w.season_id)::text || ' wallets, ' || (select count(*) from xtal_private.launch_queue)::text || ' queue rows, '
         || (select count(*) from xtal_private.launch_queue where admitted_at is not null)::text || ' admitted'
union all
select 'any', 'beta season hidden from players; no beta account active after the cutoff',
       now() < timestamptz '2026-11-02 02:00:00+00'
       or not exists (select 1 from xtal_private.beta_accounts where scrubbed_at is null),
       (select count(*) from xtal_private.beta_accounts where scrubbed_at is null)::text || ' beta accounts not yet scrubbed'
union all
select 'any', 'launch instants: cutoff Sun 6 PM and opening Mon 7 AM Los Angeles; jobs on',
       timestamptz '2026-11-02 02:00:00+00' = (timestamp '2026-11-01 18:00' at time zone 'America/Los_Angeles')
       and timestamptz '2026-11-02 15:00:00+00' = (timestamp '2026-11-02 07:00' at time zone 'America/Los_Angeles')
       and (select count(*) from cron.job where active and jobname in ('xtal_launch_queue_admit', 'xtal-season-clock', 'xtal-invariants', 'xtal-cleanup')) = 4
       and (not (now() < timestamptz '2026-11-02 02:00:00+00')
            or exists(select 1 from cron.job where active and jobname='xtal-beta-scrub')),
       (select string_agg(jobname, ',' order by jobname) from cron.job where active)
union all
select 'any', 'fees, limits and balance unchanged from the approved values',
       xtal_private.cfg('FEE_BPS') = 100 and xtal_private.cfg('MIN_TRADE') = 100 and xtal_private.cfg('MAX_TRADE_PCT_BPS') = 500 and xtal_private.cfg('START_BALANCE') = 5000,
       'fee 100 bps, min 1.00 XT, cap 5% of pool, start 50.00 XT';
