// GET /api/xtal/inbox?before=<time> — the signed-in player's inbox, newest first, 30 at a time (lib/inbox.ts).
// POST /api/xtal/inbox {through: <time>} — marks everything up to that item as read; returns the new unread count.
import { fail, fromDbError, ok, readJson, sameOrigin, unauthenticated } from '@/lib/server/http';
import { hasSession, userClient } from '@/lib/server/supabase';

const instant = (v: unknown): v is string => typeof v === 'string' && v.length <= 40 && !Number.isNaN(Date.parse(v));

export async function GET(request: Request) {
  const before = new URL(request.url).searchParams.get('before');
  if (before !== null && !instant(before)) return fail(400, 'INVALID_REQUEST');
  const client = await userClient();
  if (!(await hasSession(client))) return unauthenticated();
  const { data, error } = await client.rpc('get_inbox', { p_before: before, p_limit: 30 });
  if (error) return fromDbError(error);
  return ok({ inbox: data });
}

export async function POST(request: Request) {
  if (!sameOrigin(request)) return fail(403, 'FORBIDDEN');
  const body = await readJson(request);
  if (!instant(body?.through)) return fail(400, 'INVALID_REQUEST');
  const client = await userClient();
  if (!(await hasSession(client))) return unauthenticated();
  const { data, error } = await client.rpc('mark_inbox_read', { p_through: body.through });
  if (error) return fromDbError(error);
  return ok({ unread: data });
}
