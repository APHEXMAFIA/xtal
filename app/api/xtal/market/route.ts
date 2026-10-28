// GET /api/xtal/market?since=VERSION — cheap poll. Unchanged: { version, changed: false, season }.
// Changed: pools (cash, coins) of the open season and the price ticks after `since`.
import { fail, fromDbError, ok, parsePositiveInt, unauthenticated } from '@/lib/server/http';
import { currentUserId, userClient } from '@/lib/server/supabase';

export async function GET(request: Request) {
  const since = new URL(request.url).searchParams.get('since');
  const sinceVersion = since === null || since === '0' ? null : parsePositiveInt(since);
  if (since !== null && since !== '0' && sinceVersion === null) return fail(400, 'INVALID_VERSION');
  const client = await userClient();
  if (!(await currentUserId(client))) return unauthenticated();
  const { data, error } = await client.rpc('get_market', { p_since: sinceVersion });
  if (error) return fromDbError(error);
  return ok({ market: data });
}
