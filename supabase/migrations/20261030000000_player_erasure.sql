-- Player erasure: the supported way to remove a person's identity from XTAL.
--
-- Why this exists: every table that points at a player uses ON DELETE RESTRICT and the ledger is append-only, so
-- deleting the Auth user is impossible once a player has any history (verified in backend/tests/launch-audit.test.ts).
-- That is deliberate for the money record, but it left no way to honour a removal request.
--
-- What it does, in one transaction (admin only, through xtal_private; no API role can call it):
--   * replaces the public username with a random placeholder, so the leaderboard/receipts show nothing identifying;
--   * rewrites the internal sign-in address to an unusable placeholder, clears the password hash and metadata,
--     bans the Auth user, and deletes its identities, sessions and refresh tokens (which hold IP and user agent);
--   * removes the shared-browser rows for that player;
--   * suspends the profile so it is not ranked or granted cash again.
-- What it keeps: wallets, holdings and ledger rows. They are fake-money game records keyed only by a random id with
-- no personal data left attached; deleting them would break the conservation invariants and past standings.
-- The invite code row keeps its used_by id (also just the random id).
create or replace function xtal_private.admin_erase_player(p_username text)
returns jsonb
language plpgsql set search_path = '' as $$
declare
  v_id uuid;
  v_alias text;
  v_sessions integer;
  v_browsers integer;
begin
  select user_id into v_id from public.profiles where username = p_username for update;
  if v_id is null then
    raise exception 'no player named %', p_username;
  end if;
  v_alias := 'removed_' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 12);

  update public.profiles
     set username = v_alias, display_name = v_alias,
         suspended_at = coalesce(suspended_at, now()), suspended_note = 'identity removed'
   where user_id = v_id;

  delete from auth.sessions where user_id = v_id;
  get diagnostics v_sessions = row_count;
  delete from auth.identities where user_id = v_id;
  update auth.users
     set email = v_alias || '@xtal.local', phone = null, encrypted_password = '',
         raw_user_meta_data = '{}'::jsonb, banned_until = 'infinity', updated_at = now(),
         last_sign_in_at = null
   where id = v_id;

  delete from xtal_private.browser_signins where user_id = v_id;
  get diagnostics v_browsers = row_count;

  return jsonb_build_object('action', 'erased', 'sessions_removed', v_sessions, 'browser_rows_removed', v_browsers);
end $$;

revoke all on function xtal_private.admin_erase_player(text) from public, anon, authenticated, service_role;
