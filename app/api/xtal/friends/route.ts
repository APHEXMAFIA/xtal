// GET /api/xtal/friends — the signed-in player's friends, requests (both ways) and blocks.
// POST /api/xtal/friends {kind, targetId, requestId?, idempotencyKey} — one friend command; returns the new overview.
// Other players appear only as {id, username, rank, returnBps}; see docs/SOCIAL_BACKEND.md.
import { fail, fromDbError, ok, parseRequestId, readJson, sameOrigin, unauthenticated } from '@/lib/server/http';
import { hasSession, userClient } from '@/lib/server/supabase';

const KINDS = new Set(['request', 'accept', 'decline', 'cancel', 'remove', 'block', 'unblock']);

export async function GET() {
  const client = await userClient();
  if (!(await hasSession(client))) return unauthenticated();
  const { data, error } = await client.rpc('get_friends');
  if (error) return fromDbError(error);
  return ok({ friends: data });
}

export async function POST(request: Request) {
  if (!sameOrigin(request)) return fail(403, 'FORBIDDEN');
  const body = await readJson(request);
  if (!body) return fail(400, 'INVALID_REQUEST');
  const kind = body.kind, targetId = parseRequestId(body.targetId), key = parseRequestId(body.idempotencyKey);
  const requestId = body.requestId === undefined || body.requestId === null ? null : parseRequestId(body.requestId);
  if (typeof kind !== 'string' || !KINDS.has(kind) || !targetId || (body.requestId != null && !requestId)) return fail(400, 'INVALID_REQUEST');
  if (!key) return fail(400, 'INVALID_REQUEST_ID');
  const client = await userClient();
  if (!(await hasSession(client))) return unauthenticated();
  const { data, error } = await client.rpc('friend_action', { p_kind: kind, p_target: targetId, p_request_id: requestId, p_key: key });
  if (error) return fromDbError(error);
  return ok({ friends: data });
}
