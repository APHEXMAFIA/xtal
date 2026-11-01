// POST /api/xtal/trade/resolve  { requestId } — settles an order whose outcome is unknown.
// Answers {resolution:{status:'executed', execution}} when the order with that id executed, or
// {resolution:{status:'not_executed'}} after marking the id abandoned, so a copy still in flight can never
// execute later. Safe to repeat. A 503 here means "ask again", not "not executed".
import { fail, fromDbError, ok, parseRequestId, readJson, sameOrigin, unauthenticated } from '@/lib/server/http';
import { currentUserId, userClient } from '@/lib/server/supabase';

export async function POST(request: Request) {
  if (!sameOrigin(request)) return fail(403, 'FORBIDDEN');
  const body = await readJson(request);
  const requestId = parseRequestId(body?.requestId);
  if (!requestId) return fail(400, 'INVALID_REQUEST_ID');
  const client = await userClient();
  if (!(await currentUserId(client))) return unauthenticated();
  let result;
  try {
    result = await client.rpc('resolve_trade_request', { p_request_id: requestId });
  } catch {
    return fail(503, 'UNAVAILABLE');
  }
  if (result.error) return fromDbError(result.error);
  return ok({ resolution: result.data });
}
