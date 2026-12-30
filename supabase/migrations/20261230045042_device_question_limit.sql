-- Daily limit for the M5Stack's ready-made questions to Claude (POST /api/agent/ask). Each answer costs real money.
-- server_device_question(user) counts one question and returns {ok: true, left}, or {ok: false} once the player has
-- asked 50 or everyone together has asked 500 since midnight Pacific. The route asks Claude only after ok: true.
-- Additive: no existing table, function, balance or rule changes.
begin;
select set_config('lock_timeout', '3s', true);

create table xtal_private.device_questions (
  user_id uuid not null references auth.users(id) on delete cascade,
  day date not null,
  asked integer not null check (asked > 0),
  primary key (user_id, day)
);
alter table xtal_private.device_questions enable row level security;
revoke all on table xtal_private.device_questions from public, anon, authenticated, service_role;

create function public.server_device_question(p_user_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  c_each constant integer := 50;
  c_all constant integer := 500;
  v_day constant date := (clock_timestamp() at time zone 'America/Los_Angeles')::date;
  v_asked integer;
begin
  -- One at a time, so questions that arrive together cannot pass the total.
  perform pg_advisory_xact_lock(hashtextextended('xtal_device_questions', 0));
  delete from xtal_private.device_questions where day < v_day;
  if (select coalesce(sum(asked), 0) from xtal_private.device_questions where day = v_day) >= c_all then
    return jsonb_build_object('ok', false);
  end if;
  insert into xtal_private.device_questions as q (user_id, day, asked) values (p_user_id, v_day, 1)
    on conflict (user_id, day) do update set asked = q.asked + 1 where q.asked < c_each
    returning q.asked into v_asked;
  if v_asked is null then return jsonb_build_object('ok', false); end if;
  return jsonb_build_object('ok', true, 'left', c_each - v_asked);
end $$;
revoke all on function public.server_device_question(uuid) from public, anon, authenticated, service_role;
grant execute on function public.server_device_question(uuid) to service_role;

notify pgrst, 'reload schema';
commit;
