// GET /api/xtal/profile — own username, current-season rank/return and own past-season results.
import { fromDbError, ok, unauthenticated } from '@/lib/server/http';
import { currentUserId, userClient } from '@/lib/server/supabase';

export async function GET() {
  const client = await userClient();
  if (!(await currentUserId(client))) return unauthenticated();
  const { data, error } = await client.rpc('get_profile');
  if (error) return fromDbError(error);
  return ok({ profile: data });
}
