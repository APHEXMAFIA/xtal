import { readSiteStatus } from '@/lib/server/site-pause';
import { siteUnavailable } from '@/lib/site-pause';
export const dynamic = 'force-dynamic';
export async function GET() {
  const s = await readSiteStatus();
  // `paused` keeps its meaning for older tabs: the site is unavailable (owner pause or school hours).
  return Response.json({ paused: siteUnavailable(s), closed: s.closed, reopensAt: s.reopensAt },
    { headers: { 'Cache-Control': 'no-store, max-age=0' } });
}
