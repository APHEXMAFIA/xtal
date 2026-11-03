-- RECONSTRUCTED on 2026-11-02 from production. This migration ran in production as version 20261102164246, but
-- its history row holds only a comment pointing at a file on another machine, so the SQL itself was never kept.
-- Comparing production with the earlier migrations shows exactly two changes, both reproduced here. A database
-- built from these files then fingerprints the same as production (docs/PRODUCTION_PARITY.md):
--   1. the join trigger no longer has the confirmed-email check that opening_readiness_fixes added;
--   2. SELL_COOLDOWN_SECONDS is 120 (was 300).
do $$
declare d text := pg_get_functiondef('xtal_private.on_auth_user_created()'::regprocedure);
  gate text := E'  if new.email_confirmed_at is null then raise exception ''JOIN_REJECTED'' using errcode = ''XT403''; end if;\n';
begin
  if position(gate in d) = 0 then return; end if;
  execute replace(d, gate, '');
end $$;

update public.config set value = 120, updated_at = now() where key = 'SELL_COOLDOWN_SECONDS';
