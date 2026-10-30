-- Codes are the four existing high-entropy beta account passwords. Only their
-- SHA-256 digests are used for server-side lookup; the Auth password verifier
-- still authenticates each session. No names are stored in the registry.
alter table xtal_private.beta_accounts add column login_code_digest text unique
  check (login_code_digest is null or login_code_digest ~ '^[0-9a-f]{64}$');

create function public.server_beta_code_username(p_digest text) returns text
language sql volatile security definer set search_path = '' as $$
  select b.username from xtal_private.beta_accounts b
   where clock_timestamp() < timestamptz '2026-11-02 02:00:00+00'
     and b.user_id is not null and b.scrubbed_at is null
     and b.login_code_digest = p_digest
   limit 1
$$;
revoke all on function public.server_beta_code_username(text) from public, anon, authenticated, service_role;
grant execute on function public.server_beta_code_username(text) to service_role;
notify pgrst, 'reload schema';
