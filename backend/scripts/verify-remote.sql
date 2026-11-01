-- Read-only post-migration verification for the XTAL project. Changes nothing.
-- Every row should show ok = true.
with
expected_tables(schema_name, table_name) as (values
  ('public','config'),('public','profiles'),('public','invite_codes'),('public','seasons'),
  ('public','tickers'),('public','pools'),('public','wallets'),('public','holdings'),
  ('public','ledger'),('public','leaderboard_history'),
  ('xtal_private','name_filter_terms'),('xtal_private','admin_alerts'),('xtal_private','join_attempts'),
  ('xtal_private','engine_config'),('xtal_private','engine_secret'),('xtal_private','engine_errors'),('xtal_private','browser_signins'),('xtal_private','market_state'),('xtal_private','price_ticks'),
  ('xtal_private','price_candles'),('xtal_private','leaderboard_cache'),('xtal_private','job_heartbeat'),('xtal_private','trade_requests')),
api_roles(r) as (values ('anon'),('authenticated'),('service_role')),
player_fns(sig) as (values
  ('public.quote_trade(bigint,text,bigint)'),
  ('public.get_snapshot()'),('public.get_leaderboard(bigint,text)'),
  ('public.get_my_trades(bigint,integer)'),('public.get_seasons()'),('public.get_profile()'),
  ('public.execute_trade(bigint,text,bigint,bigint)'),('public.execute_trade_once(uuid,bigint,text,bigint,bigint)'),('public.resolve_trade_request(uuid)'),('public.get_market(bigint)'),('public.get_chart(bigint,integer)'),
  ('public.get_ticks(bigint,bigint,integer)'),('public.get_candles(bigint,bigint)')),
server_fns(sig) as (values
  ('public.server_join_attempt(text)'),('public.server_weekly_reset()'),('public.server_invariant_check()'),
  ('public.server_record_browser(text,uuid)'))
select 'all tables exist with RLS enabled' as check_name,
       bool_and(c.relrowsecurity) and count(c.oid) = 22 as ok
  from expected_tables e
  left join pg_namespace n on n.nspname = e.schema_name
  left join pg_class c on c.relnamespace = n.oid and c.relname = e.table_name
union all
select 'no API role can write any XTAL table',
       not exists (select 1 from expected_tables e, api_roles a
                    where has_table_privilege(a.r, format('%I.%I', e.schema_name, e.table_name), 'INSERT,UPDATE,DELETE,TRUNCATE'))
union all
select 'xtal_private schema not usable by API roles',
       not exists (select 1 from api_roles a where has_schema_privilege(a.r, 'xtal_private', 'USAGE'))
union all
select 'direct reads exactly as in docs/SECURITY_ACCESS.md (own rows + seasons/tickers; nothing else)',
       (select bool_and(has_table_privilege('authenticated', format('public.%I', t), 'SELECT') = (t = any (array['wallets','holdings','ledger','leaderboard_history','seasons','tickers'])))
          from unnest(array['config','profiles','invite_codes','seasons','tickers','pools','wallets','holdings','ledger','leaderboard_history']) t)
       and not exists (select 1 from pg_policies where schemaname = 'public' and policyname in ('config_read', 'pools_read', 'profiles_read_own'))
union all
select 'future objects private: no API-role default privileges from postgres in public',
       not exists (select 1 from pg_default_acl d join pg_namespace n on n.oid = d.defaclnamespace
                    where pg_get_userbyid(d.defaclrole) = 'postgres' and n.nspname = 'public'
                      and (d.defaclacl::text ~ '(anon|authenticated|service_role)='))
union all
select 'player functions: authenticated yes, anon no',
       bool_and(has_function_privilege('authenticated', sig, 'EXECUTE') and not has_function_privilege('anon', sig, 'EXECUTE'))
  from player_fns
union all
select 'server functions: service_role only',
       bool_and(has_function_privilege('service_role', sig, 'EXECUTE')
                and not has_function_privilege('authenticated', sig, 'EXECUTE')
                and not has_function_privilege('anon', sig, 'EXECUTE'))
  from server_fns
union all
select 'SECURITY DEFINER functions pin search_path',
       not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                    where n.nspname in ('public','xtal_private') and p.prosecdef
                      and p.proname <> 'rls_auto_enable'
                      and not coalesce(p.proconfig, '{}') @> array['search_path=""'])
union all
select 'join trigger installed on auth.users',
       exists (select 1 from pg_trigger where tgrelid = 'auth.users'::regclass
                and tgname = 'xtal_on_auth_user_created' and tgenabled = 'O')
union all
select 'invite code stripped from auth metadata (trigger installed, none stored)',
       exists (select 1 from pg_trigger where tgrelid = 'auth.users'::regclass
                and tgname = 'xtal_strip_invite_code' and tgenabled = 'O')
       and not exists (select 1 from auth.users where raw_user_meta_data ? 'invite_code')
union all
select 'ledger immutability triggers enabled',
       (select count(*) from pg_trigger where tgrelid = 'public.ledger'::regclass
         and tgname in ('ledger_no_update_delete','ledger_no_truncate') and tgenabled = 'O') = 2
union all
select 'config has the 9 market keys, trading not halted, 1,500 XT pool seed; engine config row valid',
       (select count(*) from public.config) = 9
       and (select value from public.config where key = 'TRADING_HALTED') = 0
       and (select value from public.config where key = 'POOL_SEED_CASH') >= 150000
       and (select count(*) from xtal_private.engine_config) = 1
       and (select max_jump_bps <= 400 and p_bias_bps between 5000 and 6000 from xtal_private.engine_config)
union all
select 'at most one open season; every open season has an engine secret',
       (select count(*) from public.seasons where status = 'open') <= 1
       and not exists (select 1 from public.seasons s where s.status = 'open'
                        and not exists (select 1 from xtal_private.engine_secret e where e.season_id = s.id))
union all
select 'invariants clean',
       xtal_private.check_invariants() = '[]'::jsonb;
