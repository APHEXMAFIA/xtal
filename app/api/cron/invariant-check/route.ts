// GET /api/cron/invariant-check — Vercel Cron, nightly. On mismatch the database halts trading
// and records an admin alert; this route returns 500 so the failure is visible in Vercel logs.
import { env } from '@/lib/server/env';
import { safeEqual } from '@/lib/server/http';
import { secretClient } from '@/lib/server/supabase';

export async function GET(request: Request) {
  if (!safeEqual(request.headers.get('authorization') ?? '', `Bearer ${env.cronSecret()}`)) {
    return new Response('Unauthorized', { status: 401 });
  }
  const { data, error } = await secretClient().rpc('server_invariant_check');
  if (error || !data?.ok) {
    console.error('xtal invariant check failed; trading halted', error ? 'rpc error' : `violations=${data.violation_count}`);
    return Response.json({ ok: false }, { status: 500 });
  }
  return Response.json({ ok: true });
}
