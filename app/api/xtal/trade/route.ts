// POST /api/xtal/trade  { tickerId, side, amount, minOut? } — intent only; the database computes everything.
// Never retried automatically. If the outcome is unknown the response says so (OUTCOME_UNKNOWN)
// and the client must reconcile via /snapshot (player.last_receipt_id) or /trades before acting again.
import { fail, fromDbError, ok, parsePositiveInt, readJson, sameOrigin, unauthenticated } from '@/lib/server/http';
import { currentUserId, userClient } from '@/lib/server/supabase';

export async function POST(request: Request) {
  if (!sameOrigin(request)) return fail(403, 'FORBIDDEN');
  const body = await readJson(request);
  const tickerId = parsePositiveInt(body?.tickerId);
  const amount = parsePositiveInt(body?.amount);
  const side = body?.side;
  // minOut: the least coins (buy) or net cash (sell) the player accepts, normally the quoted amount.
  const minOut = body?.minOut === undefined || body?.minOut === '0' ? null : parsePositiveInt(body?.minOut);
  if (body?.minOut !== undefined && body?.minOut !== '0' && minOut === null) return fail(400, 'INVALID_AMOUNT');
  if (side !== 'buy' && side !== 'sell') return fail(400, 'INVALID_SIDE');
  if (!tickerId) return fail(400, 'TICKER_UNAVAILABLE');
  if (!amount) return fail(400, 'INVALID_AMOUNT');
  const client = await userClient();
  if (!(await currentUserId(client))) return unauthenticated();

  let result;
  try {
    result = await client.rpc('execute_trade', { p_ticker_id: tickerId, p_side: side, p_amount: amount, p_min_out: minOut });
  } catch {
    return fail(503, 'OUTCOME_UNKNOWN');
  }
  if (result.error) {
    const mapped = fromDbError(result.error);
    // Business rejections and auth failures are definite (nothing executed). Anything else is not.
    return mapped.status === 503 ? fail(503, 'OUTCOME_UNKNOWN') : mapped;
  }
  return ok({ execution: result.data });
}
