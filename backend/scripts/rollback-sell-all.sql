-- PREPARED ONLY. Separate approval required before production use.
-- Reinstates the ordinary minimum for full sales, which reintroduces stranded small holdings.
-- Coordinate client rollback; never rewind financial rows or delete migration history.
begin;
do $$ declare d text;
 a text := $o$    elsif (p_held_coins is null or p_amount is distinct from p_held_coins) and gross < v_min then code := 'BELOW_MINIMUM';$o$;
begin
 select pg_get_functiondef('xtal_private.evaluate_trade(text,bigint,bigint,bigint,bigint,bigint)'::regprocedure) into d;
 if position(a in d)=0 or position(a in substr(d,position(a in d)+1))>0 then
  raise exception 'unexpected evaluate_trade body; no rollback applied';
 end if;
 execute replace(d,a,$n$    elsif gross < v_min then code := 'BELOW_MINIMUM';$n$);
end $$;
commit;
