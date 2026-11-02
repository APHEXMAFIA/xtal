import { readSitePause } from '@/lib/server/site-pause';
export const dynamic = 'force-dynamic';
export async function GET() {
  return Response.json({ paused: await readSitePause() }, { headers: { 'Cache-Control': 'no-store, max-age=0' } });
}
