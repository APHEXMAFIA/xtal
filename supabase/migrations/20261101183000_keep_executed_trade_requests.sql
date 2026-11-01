-- An executed request id is the only proof that order ran. Deleting it made the same id
-- executable again, which is a second trade. Prune abandoned markers only (they never moved
-- money). Executed rows stay, the same way the ledger stays.
create or replace function xtal_private.prune_trade_requests(p_older interval default interval '14 days') returns bigint
language plpgsql set search_path = '' as $$
declare n bigint;
begin
  delete from xtal_private.trade_requests
   where status = 'abandoned' and created_at < now() - p_older;
  get diagnostics n = row_count;
  return n;
end $$;

revoke all on function xtal_private.prune_trade_requests(interval) from public, anon, authenticated, service_role;
