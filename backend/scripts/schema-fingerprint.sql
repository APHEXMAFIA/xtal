-- Read-only schema fingerprint for checking that a database built from this repo matches production
-- (docs/PRODUCTION_PARITY.md). Run it on both and compare: equal group hashes mean equal objects.
-- Covers functions (body, grants, security definer), columns, constraints, indexes, triggers (including the ones
-- on auth.users), policies, table grants and RLS, public.config values and xtal_private.engine_config.
-- To see the objects inside a group that differs, replace the final select with:
--   select name, left(h, 8) from fp where kind || ':' || left(md5(name), 1) = '<group>' order by name;
with fp(kind, name, h) as (
  select 'fn', p.oid::regprocedure::text, md5(pg_get_functiondef(p.oid) || coalesce(p.proacl::text, '') || p.prosecdef::text)
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname in ('public', 'xtal_private') and p.prokind in ('f', 'p')
  union all
  select 'col', c.table_schema || '.' || c.table_name || '.' || c.column_name,
         md5(c.data_type || '|' || coalesce(c.column_default, '') || '|' || c.is_nullable)
    from information_schema.columns c where c.table_schema in ('public', 'xtal_private')
  union all
  select 'con', n.nspname || '.' || cl.relname || '.' || co.conname, md5(pg_get_constraintdef(co.oid))
    from pg_constraint co join pg_class cl on cl.oid = co.conrelid join pg_namespace n on n.oid = cl.relnamespace
   where n.nspname in ('public', 'xtal_private')
  union all
  select 'idx', schemaname || '.' || indexname, md5(indexdef) from pg_indexes where schemaname in ('public', 'xtal_private')
  union all
  select 'trg', n.nspname || '.' || cl.relname || '.' || t.tgname, md5(pg_get_triggerdef(t.oid) || t.tgenabled::text)
    from pg_trigger t join pg_class cl on cl.oid = t.tgrelid join pg_namespace n on n.oid = cl.relnamespace
   where not t.tgisinternal and (n.nspname in ('public', 'xtal_private') or (n.nspname = 'auth' and cl.relname = 'users'))
  union all
  select 'pol', schemaname || '.' || tablename || '.' || policyname,
         md5(cmd || '|' || array_to_string(roles, ',') || '|' || coalesce(qual, '') || '|' || coalesce(with_check, '') || '|' || permissive)
    from pg_policies where schemaname in ('public', 'xtal_private')
  union all
  select 'acl', n.nspname || '.' || cl.relname, md5(coalesce(cl.relacl::text, '') || '|' || cl.relrowsecurity::text)
    from pg_class cl join pg_namespace n on n.oid = cl.relnamespace
   where n.nspname in ('public', 'xtal_private') and cl.relkind in ('r', 'v', 'm', 'S')
  union all
  select 'cfg', key, md5(value::text) from public.config
  union all
  select 'ecfg', 'engine_config', md5((to_jsonb(e) - 'updated_at')::text) from xtal_private.engine_config e
)
select kind || ':' || left(md5(name), 1) as grp, count(*) as objects,
       left(md5(string_agg(name || '=' || h, ',' order by name)), 8) as hash
  from fp
 where name <> 'rls_auto_enable()' -- Supabase creates this one on hosted projects only
 group by 1 order by 1;
