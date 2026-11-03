// GET /api/xtal/profile — own username, current-season rank/return and own past-season results.
// Seasons carry their public display number from get_seasons (lib/season-numbers.ts); without it labels use the id.
import { fromDbError, ok, unauthenticated } from '@/lib/server/http';
import { hasSession, userClient } from '@/lib/server/supabase';
import { withSeasonNumbers } from '@/lib/season-numbers';

export async function GET() {
  const client = await userClient();
  if (!(await hasSession(client))) return unauthenticated();
  const [profile, seasons] = await Promise.all([client.rpc('get_profile'), client.rpc('get_seasons')]);
  if (profile.error) return fromDbError(profile.error);
  return ok({ profile: seasons.error ? profile.data : withSeasonNumbers(profile.data, seasons.data) });
}
