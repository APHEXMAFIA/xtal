-- Production's launch_season_ready() already accepts 2-50 coins, but that change was never recorded here: the
-- repository still said 2-10. A database rebuilt from these files would open a 14-coin season (see
-- 20261230040410) and then refuse everyone access to it. Does nothing where the range is already 2-50.
do $$
declare
  d text := pg_get_functiondef('xtal_private.launch_season_ready()'::regprocedure);
begin
  if position('between 2 and 50' in d) > 0 then return; end if;
  if position('between 2 and 10' in d) = 0 then raise exception 'unexpected launch_season_ready body'; end if;
  execute replace(d, 'between 2 and 10', 'between 2 and 50');
end $$;
