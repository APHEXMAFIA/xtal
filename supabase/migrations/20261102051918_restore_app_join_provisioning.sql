-- PREPARED ONLY. Apply only with separately approved public Auth signup disabled.
-- GoTrue Auth-admin createUser(email_confirm=true) confirms after the INSERT; an
-- insert-time confirmed-email requirement incorrectly rejects this trusted app path.
-- Keep the existing invite/identity/atomic redemption checks; never trust a metadata bypass flag.
do $$ declare d text;
 a text := E'  if new.email_confirmed_at is null then raise exception ''JOIN_REJECTED'' using errcode = ''XT403''; end if;\n';
begin
 select pg_get_functiondef('xtal_private.on_auth_user_created()'::regprocedure) into d;
 if position(a in d)=0 or position(a in substr(d,position(a in d)+1))>0 then
  raise exception 'unexpected confirmed-email insert guard; no change applied';
 end if;
 execute replace(d,a,'');
end $$;
