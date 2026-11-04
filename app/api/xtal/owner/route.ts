// GET /api/xtal/owner: {owner: false} for everyone but the owner's account; for it {owner: true, paused}.
// POST /api/xtal/owner {paused: boolean}: the owner pauses or resumes XTAL from Settings (owner_set_paused).
//   {ok, paused} on success; resume refused while the books don't balance: 409 INVARIANTS_FAILED.
//   Not the owner: 403 FORBIDDEN. Too many switches in a minute: 429 RATE_LIMITED.
import { fail, fromDbError, ok, readJson, sameOrigin, unauthenticated } from '@/lib/server/http';
import { currentUserId, hasSession, userClient } from '@/lib/server/supabase';

export async function GET() {
  const client = await userClient();
  if (!(await hasSession(client))) return unauthenticated();
  const { data, error } = await client.rpc('owner_controls');
  if (error) return fromDbError(error);
  const d = (data ?? {}) as Record<string, unknown>;
  return ok(d.owner === true ? { owner: true, paused: d.paused === true } : { owner: false });
}

export async function POST(request: Request) {
  if (!sameOrigin(request)) return fail(403, 'FORBIDDEN');
  const body = await readJson(request);
  if (!body || typeof body !== 'object' || typeof (body as Record<string, unknown>).paused !== 'boolean') return fail(400, 'INVALID_REQUEST');
  const paused = (body as Record<string, unknown>).paused as boolean;
  const client = await userClient();
  // It stops or restarts the whole game: validate the session with the Auth server, like /trade.
  if (!(await currentUserId(client))) return unauthenticated();
  const { data, error } = await client.rpc('owner_set_paused', { p_paused: paused });
  if (error) return fromDbError(error);
  const d = (data ?? {}) as Record<string, unknown>;
  if (d.error === 'DENIED') return fail(403, 'FORBIDDEN');
  if (d.error === 'RATE_LIMITED') return fail(429, 'RATE_LIMITED');
  if (d.error) return fail(400, 'INVALID_REQUEST');
  if (d.ok === false) return fail(409, 'INVARIANTS_FAILED');
  return ok({ paused: d.paused === true });
}
