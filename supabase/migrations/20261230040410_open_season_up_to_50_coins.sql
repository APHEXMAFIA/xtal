-- A season may open with 2-50 coins, the range launch_season_ready() already accepts. The old limit of 10 made
-- the weekly reset fail (NEXT_TICKERS_NOT_READY) once the open season had 14 coins, which would have left the
-- expired season open and players locked out of the market.
do $$
declare
  d text := pg_get_functiondef('xtal_private.open_season(timestamptz,timestamptz)'::regprocedure);
  old_check constant text := 'if v_count < 2 or v_count > 10 then';
  old_text constant text := '(need 2-10)';
begin
  if position(old_check in d) = 0 or position(old_text in d) = 0 then raise exception 'unexpected open_season body'; end if;
  execute replace(replace(d, old_check, 'if v_count < 2 or v_count > 50 then'), old_text, '(need 2-50)');
end $$;
