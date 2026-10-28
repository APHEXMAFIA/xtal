// GET /api/xtal/leaderboard?season=ID — final standings of a closed season (or live for the open one).
import { fail, fromDbError, ok, parsePositiveInt, standings, unauthenticated } from '@/lib/server/http';
import { currentUserId, userClient } from '@/lib/server/supabase';

export async function GET(request: Request) {
  const season = new URL(request.url).searchParams.get('season');
  const seasonId = season === null ? null : parsePositiveInt(season);
  if (season !== null && seasonId === null) return fail(400, 'INVALID_SEASON');
  const client = await userClient();
  if (!(await currentUserId(client))) return unauthenticated();
  const { data, error } = await client.rpc('get_leaderboard', { p_season_id: seasonId });
  if (error) return fromDbError(error);
  return ok({ seasonId, leaderboard: standings(data) });
}
