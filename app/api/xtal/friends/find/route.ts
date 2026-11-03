// POST /api/xtal/friends/find {username} — exact username lookup. `result` is null when there is no player
// the caller may see (missing, own, unavailable or blocking the caller are indistinguishable). Rate limited.
// POST keeps usernames out of URLs and logs.
import { fail, fromDbError, ok, readJson, sameOrigin, unauthenticated } from '@/lib/server/http';
import { hasSession, userClient } from '@/lib/server/supabase';

export async function POST(request: Request) {
  if (!sameOrigin(request)) return fail(403, 'FORBIDDEN');
  const body = await readJson(request);
  if (!body || typeof body.username !== 'string' || body.username.length > 64) return fail(400, 'INVALID_REQUEST');
  const client = await userClient();
  if (!(await hasSession(client))) return unauthenticated();
  const { data, error } = await client.rpc('find_player', { p_username: body.username });
  if (error) return fromDbError(error);
  return ok({ result: data ?? null });
}
