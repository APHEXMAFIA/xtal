// Light poll for the signed-in player's banner and notifications.
// The database only returns that player's rows. This route drops any row whose
// user id does not match the session before the browser sees it.
import { fail, fromDbError, ok, readJson, unauthenticated } from '@/lib/server/http';
import { currentUserId, userClient } from '@/lib/server/supabase';
import { parseMarkRead, parseNotices, type NoticeFeed } from '@/lib/notices';

function wire(notices: NoticeFeed) {
  return {
    server_time: notices.serverTime,
    trading_halted: notices.tradingHalted,
    announcement: notices.announcement
      ? { id: notices.announcement.id, message: notices.announcement.message, style: notices.announcement.style, expires_at: notices.announcement.expiresAt }
      : null,
    season: notices.season
      ? { id: notices.season.id, ends_at: notices.season.endsAt, status: notices.season.status }
      : null,
    notifications: notices.notifications.map((item) => ({
      id: item.id, kind: item.kind, title: item.title, body: item.body, created_at: item.createdAt, read: item.read,
    })),
  };
}

function rejected(error: { message?: string; code?: string }) {
  if (error.message === 'INVALID_REQUEST') return fail(400, 'INVALID_REQUEST');
  return fromDbError(error);
}

export async function GET() {
  const client = await userClient();
  const session = await client.auth.getSession();
  const userId = session.data.session?.user.id ?? '';
  if (session.error || !userId) return unauthenticated();
  const result = await client.rpc('player_notices');
  if (result.error) return rejected(result.error);
  const notices = parseNotices(result.data, userId);
  if (!notices) return fail(503, 'UNAVAILABLE');
  return ok({ notices: wire(notices) });
}

export async function POST(request: Request) {
  const client = await userClient();
  if (!(await currentUserId(client))) return unauthenticated();
  const mark = parseMarkRead(await readJson(request));
  if (!mark) return fail(400, 'INVALID_REQUEST');
  const result = await client.rpc('mark_notifications_read', { p_ids: 'ids' in mark ? mark.ids : null });
  if (result.error) return rejected(result.error);
  if (typeof result.data !== 'number' || !Number.isInteger(result.data) || result.data < 0) return fail(503, 'UNAVAILABLE');
  return ok({ updated: result.data });
}
