-- Stage the four Season One coins (XTAL, ROGUE, APHEX, LOSI). Run ONLY with the owner's approval, BEFORE the beta cutoff
-- (2026-11-02 02:00:00+00 = Sunday 1 Nov 6:00 PM Los Angeles). The 6:01 PM season clock opens the next season from the
-- approved coins that are staged (season_id is null); with nothing staged it would copy the beta coins instead.
-- Idempotent: rerunning changes nothing. One transaction: any failed precondition changes nothing.
-- The word filter reserves any name containing "xtal", so XTAL's own coin is inserted directly (owner-approved, single row);
-- the other three must pass the filter. The filter itself is not touched.
-- Prices are hundredths of an XT per whole coin: 24 XT = 2400, 4 XT = 400, 15 XT = 1500, 52 XT = 5200.
begin;
do $$
declare
  want constant text[][] := array[['XTAL', 'XTAL Coin', '2400'], ['ROGUE', 'Rogue Coin', '400'], ['APHEX', 'Aphex Coin', '1500'], ['LOSI', 'LOSI Coin', '5200']];
  i integer; s text; n text; p bigint; have record;
begin
  if (select count(*) from public.seasons where status = 'open') <> 1 then raise exception 'expected exactly one open season'; end if;
  -- The reset opens Season One from what is staged. Once it has run, staging would only apply to the NEXT reset (a week on).
  if (select starts_at from public.seasons where status = 'open') >= timestamptz '2026-11-02 02:00:00+00' then
    raise exception 'refusing: the season was already reset, staging now would only apply to the next reset';
  end if;
  -- After the cutoff the hourly clock (minute :01) may run at any moment; stage only with that job paused.
  if now() >= timestamptz '2026-11-02 02:00:00+00' and exists (select 1 from cron.job where jobname = 'xtal-season-clock' and active) then
    raise exception 'refusing: the cutoff has passed and xtal-season-clock is active; unschedule it first, stage, then run the clock by hand';
  end if;
  if exists (select 1 from public.tickers where season_id is null and symbol <> all (array['XTAL', 'ROGUE', 'APHEX', 'LOSI'])) then
    raise exception 'refusing: other coins are already staged';
  end if;
  if xtal_private.cfg('POOL_SEED_CASH') <> 150000 then raise exception 'POOL_SEED_CASH is not the approved 150000 (1,500.00 XT)'; end if;
  for i in 1 .. 4 loop
    s := want[i][1]; n := want[i][2]; p := want[i][3]::bigint;
    if s <> 'XTAL' and not (xtal_private.name_passes_filter(s) and xtal_private.name_passes_filter(n)) then
      raise exception 'coin % is rejected by the word filter', s;
    end if;
    select * into have from public.tickers where season_id is null and symbol = s;
    if found then
      if have.name <> n or have.start_price <> p or not have.approved then
        raise exception 'staged % differs from the approved definition: % / % / approved=%', s, have.name, have.start_price, have.approved;
      end if;
    else
      insert into public.tickers (symbol, name, start_price, approved, approved_at) values (s, n, p, true, now());
    end if;
  end loop;
end $$;
select symbol, name, start_price, approved from public.tickers where season_id is null order by symbol;   -- expect 4 rows
commit;
-- Undo (only before the reset): delete from public.tickers where season_id is null and symbol in ('XTAL','ROGUE','APHEX','LOSI');
