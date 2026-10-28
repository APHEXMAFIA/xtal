// POST /api/xtal/quote  { tickerId, side, amount } — indicative only; never writes.
import { fail, fromDbError, ok, parsePositiveInt, readJson, sameOrigin, unauthenticated } from '@/lib/server/http';
import { currentUserId, userClient } from '@/lib/server/supabase';

export async function POST(request: Request) {
  if (!sameOrigin(request)) return fail(403, 'FORBIDDEN');
  const body = await readJson(request);
  const tickerId = parsePositiveInt(body?.tickerId);
  const amount = parsePositiveInt(body?.amount);
  const side = body?.side;
  if (side !== 'buy' && side !== 'sell') return fail(400, 'INVALID_SIDE');
  if (!tickerId) return fail(400, 'TICKER_UNAVAILABLE');
  if (!amount) return fail(400, 'INVALID_AMOUNT');
  const client = await userClient();
  if (!(await currentUserId(client))) return unauthenticated();
  const { data, error } = await client.rpc('quote_trade', { p_ticker_id: tickerId, p_side: side, p_amount: amount });
  if (error) return fromDbError(error);
  return ok({ quote: data });
}
