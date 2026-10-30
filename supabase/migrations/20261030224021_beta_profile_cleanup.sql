-- Beta login keeps its original authentication identifier while the public
-- profile can use a different username. Resolve cleanup by immutable user ID.
create or replace function xtal_private.scrub_expired_beta() returns integer
language plpgsql security definer set search_path = '' as $$
declare b record; n integer := 0; v_username text;
begin
  if clock_timestamp() < timestamptz '2026-11-02 02:00:00+00' then return 0; end if;
  perform pg_advisory_xact_lock(820243776015);
  for b in select user_id from xtal_private.beta_accounts where user_id is not null and scrubbed_at is null for update loop
    select username into strict v_username from public.profiles where user_id = b.user_id;
    perform xtal_private.admin_erase_player(v_username);
    update auth.users set banned_until = clock_timestamp() + interval '100 years' where id = b.user_id;
    update xtal_private.beta_accounts set scrubbed_at = clock_timestamp(),
      username = 'retired_' || slot::text, login_code_digest = null,
      token_digest = encode(extensions.digest(extensions.gen_random_bytes(32), 'sha256'), 'hex')
      where user_id = b.user_id;
    n := n + 1;
  end loop;
  if exists(select 1 from cron.job where jobname = 'xtal-beta-scrub') then
    perform cron.unschedule('xtal-beta-scrub');
  end if;
  return n;
end $$;
revoke all on function xtal_private.scrub_expired_beta() from public, anon, authenticated, service_role;
