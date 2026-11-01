// POST /api/xtal/trade  { tickerId, side, amount, minOut?, requestId? } — intent only; the database computes everything.
// Never retried automatically. With a requestId (UUID chosen by the client, one per order) the order has an identity:
// sending the same id and intent again returns the stored receipt ({replayed:true}) instead of trading twice, and an
// unknown outcome (OUTCOME_UNKNOWN) is settled for good with POST /api/xtal/trade/resolve. Without a requestId the
// order behaves as before and an unknown outcome must be reconciled via /snapshot (player.last_receipt_id) or /trades.
import { fail, ok, parsePositiveInt, parseRequestId, readJson, sameOrigin, tradeFailure, unauthenticated } from '@/lib/server/http';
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
  const requestId = body?.requestId === undefined ? null : parseRequestId(body.requestId);
  if (body?.requestId !== undefined && !requestId) return fail(400, 'INVALID_REQUEST_ID');
  const client = await userClient();
  if (!(await currentUserId(client))) return unauthenticated();

  let result;
  try {
    result = requestId
      ? await client.rpc('execute_trade_once', { p_request_id: requestId, p_ticker_id: tickerId, p_side: side, p_amount: amount, p_min_out: minOut })
      : await client.rpc('execute_trade', { p_ticker_id: tickerId, p_side: side, p_amount: amount, p_min_out: minOut });
  } catch {
    return fail(503, 'OUTCOME_UNKNOWN');
  }
  if (result.error) return tradeFailure(result.error);
  return requestId ? ok({ execution: result.data.execution, replayed: result.data.replayed === true }) : ok({ execution: result.data });
}
