// GET /api/xtal/chart?ticker=ID&minutes=10|30|60|1440|10080 — one bounded chart window, oldest first.
import { fail, fromDbError, ok, parsePositiveInt, unauthenticated } from '@/lib/server/http';
import { hasSession, userClient } from '@/lib/server/supabase';

const WINDOWS = new Set(['10', '30', '60', '1440', '10080']);

export async function GET(request: Request) {
  const params = new URL(request.url).searchParams;
  const tickerId = parsePositiveInt(params.get('ticker'));
  const minutes = params.get('minutes') ?? '60';
  if (!tickerId) return fail(400, 'TICKER_UNAVAILABLE');
  if (!WINDOWS.has(minutes)) return fail(400, 'INVALID_RANGE');
  const client = await userClient();
  if (!(await hasSession(client))) return unauthenticated();
  const { data, error } = await client.rpc('get_chart', { p_ticker_id: tickerId, p_minutes: Number(minutes) });
  if (error) return fromDbError(error);
  return ok({ chart: data });
}
