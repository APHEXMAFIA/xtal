// GET /api/xtal/trades?season=ID — own receipts, newest first. Used to reconcile uncertain trades.
import { fail, fromDbError, ok, parsePositiveInt, unauthenticated } from '@/lib/server/http';
import { currentUserId, userClient } from '@/lib/server/supabase';

export async function GET(request: Request) {
  const season = new URL(request.url).searchParams.get('season');
  const seasonId = season === null ? null : parsePositiveInt(season);
  if (season !== null && seasonId === null) return fail(400, 'INVALID_SEASON');
  const client = await userClient();
  if (!(await currentUserId(client))) return unauthenticated();
  const { data, error } = await client.rpc('get_my_trades', { p_season_id: seasonId, p_limit: 50 });
  if (error) return fromDbError(error);
  return ok({ trades: data });
}
