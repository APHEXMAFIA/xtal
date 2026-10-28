// GET /api/cron/weekly-reset — Vercel Cron. Idempotent: resets only once the open season has ended.
import { env } from '@/lib/server/env';
import { safeEqual } from '@/lib/server/http';
import { secretClient } from '@/lib/server/supabase';

export async function GET(request: Request) {
  if (!safeEqual(request.headers.get('authorization') ?? '', `Bearer ${env.cronSecret()}`)) {
    return new Response('Unauthorized', { status: 401 });
  }
  const { data, error } = await secretClient().rpc('server_weekly_reset');
  if (error) {
    console.error('xtal weekly reset failed');
    return Response.json({ ok: false }, { status: 500 });
  }
  if (data?.action === 'blocked') console.error('xtal weekly reset blocked: next-season tickers not ready');
  return Response.json({ ok: data?.action !== 'blocked', result: data }, { status: data?.action === 'blocked' ? 500 : 200 });
}
