// GET /api/xtal/ticks?ticker=ID&after=VERSION — chart backfill for one ticker, oldest first.
import { fail, fromDbError, ok, parsePositiveInt, unauthenticated } from '@/lib/server/http';
import { currentUserId, userClient } from '@/lib/server/supabase';

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const tickerId = parsePositiveInt(params.get('ticker'));
  const afterRaw = params.get('after');
  const after = afterRaw === null || afterRaw === '0' ? '0' : parsePositiveInt(afterRaw);
  if (!tickerId) return fail(400, 'TICKER_UNAVAILABLE');
  if (after === null) return fail(400, 'INVALID_VERSION');
  const client = await userClient();
  if (!(await currentUserId(client))) return unauthenticated();
  const { data, error } = await client.rpc('get_ticks', { p_ticker_id: tickerId, p_after: after, p_limit: 2000 });
  if (error) return fromDbError(error);
  return ok({ ticks: data });
}
