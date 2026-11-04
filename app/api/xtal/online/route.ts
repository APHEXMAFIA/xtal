// GET /api/xtal/online: usernames of this season's players active in the last 2 minutes, {online: string[]}.
// Drives the green dot on the leaderboard. See get_online_players.
import { fromDbError, ok, unauthenticated } from '@/lib/server/http';
import { hasSession, userClient } from '@/lib/server/supabase';

export async function GET() {
  const client = await userClient();
  if (!(await hasSession(client))) return unauthenticated();
  const { data, error } = await client.rpc('get_online_players');
  if (error) return fromDbError(error);
  return ok({ online: Array.isArray(data) ? data.filter((u) => typeof u === 'string') : [] });
}
