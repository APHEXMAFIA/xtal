// GET /api/xtal/lines: the signed-in player's price lines, {priceLines:{max_open, lines}}: open lines of the current
// season and the 20 most recent closed ones. max_open 0 means the feature is off.
// POST /api/xtal/lines { tickerId, kind, priceE8, amount }: places one line, {line}. kind is buy_limit, take_profit
// or stop_loss; amount is cash (hundredths of XT) for buy_limit and coin atoms for the two sells. Intent only: the
// database checks it and later makes the trade at the market price. Never retried automatically; after an unknown
// outcome the list is the record. See get_price_lines / place_price_line.
import { fail, fromDbError, ok, parsePositiveInt, readJson, sameOrigin, unauthenticated } from '@/lib/server/http';
import { currentUserId, hasSession, userClient } from '@/lib/server/supabase';

export async function GET() {
  const client = await userClient();
  if (!(await hasSession(client))) return unauthenticated();
  const { data, error } = await client.rpc('get_price_lines');
  if (error) return fromDbError(error);
  return ok({ priceLines: data });
}

export async function POST(request: Request) {
  if (!sameOrigin(request)) return fail(403, 'FORBIDDEN');
  const body = await readJson(request);
  const tickerId = parsePositiveInt(body?.tickerId);
  const priceE8 = parsePositiveInt(body?.priceE8);
  const amount = parsePositiveInt(body?.amount);
  const kind = body?.kind;
  if (kind !== 'buy_limit' && kind !== 'take_profit' && kind !== 'stop_loss') return fail(400, 'INVALID_SIDE');
  if (!tickerId) return fail(400, 'TICKER_UNAVAILABLE');
  if (!priceE8) return fail(400, 'INVALID_PRICE');
  if (!amount) return fail(400, 'INVALID_AMOUNT');
  const client = await userClient();
  // A line trades later on the player's behalf: validate the session with the Auth server, like /trade.
  if (!(await currentUserId(client))) return unauthenticated();
  const { data, error } = await client.rpc('place_price_line', { p_ticker_id: tickerId, p_kind: kind, p_price_e8: priceE8, p_amount: amount });
  if (error) return fromDbError(error);
  return ok({ line: data });
}
