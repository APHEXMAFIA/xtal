// GET /api/xtal/notices — the live banner and the signed-in player's unread pop-ups.
// POST /api/xtal/notices {ids: string[]} — marks pop-ups as read. Staff post them from the operator panel.
import { fail, fromDbError, ok, readJson, sameOrigin, unauthenticated } from '@/lib/server/http';
import { hasSession, userClient } from '@/lib/server/supabase';

export async function GET() {
  const client = await userClient();
  if (!(await hasSession(client))) return unauthenticated();
  const { data, error } = await client.rpc('player_notices');
  if (error) return fromDbError(error);
  return ok({ notices: data });
}

export async function POST(request: Request) {
  if (!sameOrigin(request)) return fail(403, 'FORBIDDEN');
  const body = await readJson(request);
  const ids = body?.ids;
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > 50 || !ids.every((x) => typeof x === 'string' && /^[1-9]\d{0,18}$/.test(x))) {
    return fail(400, 'INVALID_REQUEST');
  }
  const client = await userClient();
  if (!(await hasSession(client))) return unauthenticated();
  const { data, error } = await client.rpc('mark_notices_read', { p_ids: ids });
  if (error) return fromDbError(error);
  return ok({ marked: data });
}
