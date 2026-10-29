// GET /api/xtal/leaderboard?season=ID&sort=return|trades — standings of a season (final for a closed one,
// live for the open one). Ranks are computed in the database; ties share a rank.
import { fail, fromDbError, ok, parsePositiveInt, standings, unauthenticated } from '@/lib/server/http';
import { hasSession, userClient } from '@/lib/server/supabase';

const SORTS = new Set(['return', 'trades']);

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const season = params.get('season');
  const seasonId = season === null ? null : parsePositiveInt(season);
  if (season !== null && seasonId === null) return fail(400, 'INVALID_SEASON');
  const sort = params.get('sort') ?? 'return';
  if (!SORTS.has(sort)) return fail(400, 'INVALID_SORT');
  const client = await userClient();
  if (!(await hasSession(client))) return unauthenticated();
  const { data, error } = await client.rpc('get_leaderboard', { p_season_id: seasonId, p_sort: sort });
  if (error) return fromDbError(error);
  return ok({ seasonId, sort, leaderboard: standings(data) });
}
