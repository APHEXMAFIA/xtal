// POST /api/xtal/lines/cancel { lineId }: cancels one of the signed-in player's open price lines, {line}.
// LINE_NOT_FOUND when it is not theirs or no longer open (it may have just filled). See cancel_price_line.
import { fail, fromDbError, ok, parsePositiveInt, readJson, sameOrigin, unauthenticated } from '@/lib/server/http';
import { currentUserId, userClient } from '@/lib/server/supabase';

export async function POST(request: Request) {
  if (!sameOrigin(request)) return fail(403, 'FORBIDDEN');
  const body = await readJson(request);
  const lineId = parsePositiveInt(body?.lineId);
  if (!lineId) return fail(400, 'LINE_NOT_FOUND');
  const client = await userClient();
  if (!(await currentUserId(client))) return unauthenticated();
  const { data, error } = await client.rpc('cancel_price_line', { p_line_id: lineId });
  if (error) return fromDbError(error);
  return ok({ line: data });
}
