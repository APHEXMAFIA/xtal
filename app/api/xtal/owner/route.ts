// GET /api/xtal/owner: {owner: false} for everyone but the owner's account; for it {owner: true, paused, banner}.
// POST /api/xtal/owner, owner's account only (the database refuses everyone else):
//   {paused: boolean}                                   pause or resume XTAL (owner_set_paused) -> {paused}
//   {action: 'banner', message, style, hours|null}      post the banner (owner_set_banner) -> {banner}
//   {action: 'clear_banner'}                            clear it (owner_clear_banner) -> {banner: null}
//   {action: 'notify', title, body, to|null}            pop-up to everyone or one player (owner_notify) -> {sent, to}
// Errors: 403 FORBIDDEN (not the owner), 400 INVALID_REQUEST, 404 NO_SUCH_PLAYER, 409 INVARIANTS_FAILED (resume refused
// while the books don't balance), 429 RATE_LIMITED.
import { fail, fromDbError, ok, readJson, sameOrigin, unauthenticated } from '@/lib/server/http';
import { currentUserId, hasSession, userClient } from '@/lib/server/supabase';

export async function GET() {
  const client = await userClient();
  if (!(await hasSession(client))) return unauthenticated();
  const { data, error } = await client.rpc('owner_controls');
  if (error) return fromDbError(error);
  const d = (data ?? {}) as Record<string, unknown>;
  return ok(d.owner === true ? { owner: true, paused: d.paused === true, banner: banner(d.banner) } : { owner: false });
}

function banner(value: unknown) {
  if (!value || typeof value !== 'object') return null;
  const b = value as Record<string, unknown>;
  return typeof b.message === 'string' && typeof b.style === 'string' ? { message: b.message, style: b.style } : null;
}

const text = (v: unknown, max: number) => (typeof v === 'string' && v.trim().length > 0 && v.length <= max ? v : null);

function call(body: Record<string, unknown>): { fn: string; args: Record<string, unknown> } | null {
  const action = body.action ?? (typeof body.paused === 'boolean' ? 'pause' : undefined);
  if (action === 'pause') return typeof body.paused === 'boolean' ? { fn: 'owner_set_paused', args: { p_paused: body.paused } } : null;
  if (action === 'banner') {
    const message = text(body.message, 200);
    const hours = body.hours === null || body.hours === undefined ? null : body.hours;
    if (!message || !['info', 'warning', 'success'].includes(body.style as string)) return null;
    if (hours !== null && !(Number.isInteger(hours) && (hours as number) >= 1 && (hours as number) <= 168)) return null;
    return { fn: 'owner_set_banner', args: { p_message: message, p_style: body.style, p_hours: hours } };
  }
  if (action === 'clear_banner') return { fn: 'owner_clear_banner', args: {} };
  if (action === 'notify') {
    const title = text(body.title, 80), message = text(body.body, 280);
    const to = body.to === null || body.to === undefined || body.to === '' ? null : text(body.to, 20);
    if (!title || !message || (body.to && !to)) return null;
    return { fn: 'owner_notify', args: { p_title: title, p_body: message, p_recipient: to } };
  }
  return null;
}

export async function POST(request: Request) {
  if (!sameOrigin(request)) return fail(403, 'FORBIDDEN');
  const body = await readJson(request);
  const c = body ? call(body) : null;
  if (!c) return fail(400, 'INVALID_REQUEST');
  const client = await userClient();
  // It changes what every player sees: validate the session with the Auth server, like /trade.
  if (!(await currentUserId(client))) return unauthenticated();
  const { data, error } = await client.rpc(c.fn, c.args);
  if (error) return fromDbError(error);
  const d = (data ?? {}) as Record<string, unknown>;
  if (d.error === 'DENIED') return fail(403, 'FORBIDDEN');
  if (d.error === 'RATE_LIMITED') return fail(429, 'RATE_LIMITED');
  if (d.error === 'NO_SUCH_PLAYER') return fail(404, 'NO_SUCH_PLAYER');
  if (d.error) return fail(400, 'INVALID_REQUEST');
  if (c.fn === 'owner_set_paused') return d.ok === false ? fail(409, 'INVARIANTS_FAILED') : ok({ paused: d.paused === true });
  if (c.fn === 'owner_notify') return ok({ sent: d.sent === true, to: typeof d.to === 'string' ? d.to : 'everyone' });
  return ok({ banner: banner(d.banner) });
}
