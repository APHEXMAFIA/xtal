-- PREPARED ONLY: exact approval required before production application.
-- Restore the owner's required fail-closed reset behavior removed by opening_readiness_fixes.
-- A later successful retry deliberately keeps the halt until invariant-checked operator resume.
do $$ declare d text;
 a text := $old$    -- The exception above already rolled the reset back. Leaving TRADING_HALTED
    -- set would make a later successful reset open a market that still rejects trades.
$old$;
begin
 select pg_get_functiondef('xtal_private.run_job(text)'::regprocedure) into d;
 if position(a in d)=0 or position(a in substr(d,position(a in d)+1))>0 then
  raise exception 'unexpected run_job reset exception body; no change applied';
 end if;
 execute replace(d,a,$new$    if p_job = 'season_clock' then
      update public.config set value = 1, updated_at = now() where key = 'TRADING_HALTED';
    end if;
$new$);
end $$;
