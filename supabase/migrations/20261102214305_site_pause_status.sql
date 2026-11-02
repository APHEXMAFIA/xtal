-- Read only, server-only status. No financial records or account data are exposed.
create function public.server_site_paused() returns boolean
language sql stable security definer set search_path='' as $$
 select coalesce((select value <> 0 from public.config where key='TRADING_HALTED'), true);
$$;
revoke all on function public.server_site_paused() from public, anon, authenticated;
grant execute on function public.server_site_paused() to service_role;
