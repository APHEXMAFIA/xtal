import { fail, fromDbError, ok, sameOrigin, unauthenticated } from '@/lib/server/http';
import { currentUserId, userClient } from '@/lib/server/supabase';

// Enroll the signed-in player at most once and return only their own queue status.
export async function POST(request: Request) {
  if (!sameOrigin(request)) return fail(403, 'FORBIDDEN');
  const client = await userClient();
  if (!(await currentUserId(client))) return unauthenticated();
  const { data, error } = await client.rpc('launch_queue_status');
  if (error) return fromDbError(error);
  return ok({ queue: data });
}
