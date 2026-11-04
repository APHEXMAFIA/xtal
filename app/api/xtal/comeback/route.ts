// GET /api/xtal/comeback: the signed-in player's comeback cash status,
//   {enabled, floor, netWorth?, claimedToday?, eligible?, amount?, nextAt?}.
// POST /api/xtal/comeback {}: claims today's top-up back to the floor, {amount, walletCash, startCash, netWorth, nextAt}.
// Money values are integer strings in hundredths of XT. Rejections: NOT_ELIGIBLE, ALREADY_CLAIMED, COMEBACK_OFF,
// SEASON_CLOSED, TRADING_HALTED (409), NOT_A_PLAYER, ACCOUNT_SUSPENDED (403). See get_comeback / claim_comeback.
import { fail, fromDbError, ok, readJson, sameOrigin, unauthenticated } from '@/lib/server/http';
import { currentUserId, hasSession, userClient } from '@/lib/server/supabase';

export async function GET() {
  const client = await userClient();
  if (!(await hasSession(client))) return unauthenticated();
  const { data, error } = await client.rpc('get_comeback');
  if (error) return fromDbError(error);
  return ok({ comeback: data });
}

export async function POST(request: Request) {
  if (!sameOrigin(request)) return fail(403, 'FORBIDDEN');
  // No fields, but a JSON body is still required: a cross-site form cannot send one without a CORS preflight.
  if (!(await readJson(request))) return fail(400, 'INVALID_REQUEST');
  const client = await userClient();
  // It adds money: validate the session with the Auth server, like /trade.
  if (!(await currentUserId(client))) return unauthenticated();
  const { data, error } = await client.rpc('claim_comeback');
  if (error) return fromDbError(error);
  return ok({ comeback: data });
}
