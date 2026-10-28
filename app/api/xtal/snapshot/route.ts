// GET /api/xtal/snapshot — current season, own wallet/holdings, tickers, live standings, season list.
import { fromDbError, ok, standings, unauthenticated } from '@/lib/server/http';
import { currentUserId, userClient } from '@/lib/server/supabase';

export async function GET() {
  const client = await userClient();
  if (!(await currentUserId(client))) return unauthenticated();
  const [snapshot, leaderboard, seasons] = await Promise.all([
    client.rpc('get_snapshot'),
    client.rpc('get_leaderboard', { p_season_id: null }),
    client.rpc('get_seasons'),
  ]);
  const error = snapshot.error ?? leaderboard.error ?? seasons.error;
  if (error) return fromDbError(error);
  return ok({ snapshot: snapshot.data, leaderboard: standings(leaderboard.data), seasons: seasons.data });
}
