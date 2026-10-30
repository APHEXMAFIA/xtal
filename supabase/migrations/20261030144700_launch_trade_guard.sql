-- Enforce the approved launch instant at the authoritative trade boundary.
-- This does not implement ordered admission or protect market reads.
do $$
declare
  v_def text := pg_get_functiondef('public.execute_trade(bigint,text,bigint,bigint)'::regprocedure);
  v_old text := $old$  perform xtal_private.require_not_suspended(v_uid);$old$;
  v_new text := $new$  -- Use database time; a browser clock cannot open trading early.
  if now() < timestamptz '2026-11-02 15:00:00+00' then
    perform xtal_private.raise_code('SEASON_CLOSED');
  end if;
  -- Serialize suspension with the entire trade, including waits for pool locks.
  perform 1 from public.profiles where user_id = v_uid for share;
  perform xtal_private.require_not_suspended(v_uid);$new$;
begin
  if position(v_old in v_def) = 0 then
    raise exception 'trade security patch point not found';
  end if;
  if position('2026-11-02 15:00:00+00' in v_def) <> 0 then
    raise exception 'launch guard already present';
  end if;
  execute replace(v_def, v_old, v_new);
end $$;
