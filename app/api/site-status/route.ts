import { readSiteStatus } from '@/lib/server/site-pause';
import { siteUnavailable } from '@/lib/site-pause';
import { isOwnerViewer } from '@/lib/server/owner';
import { userClient } from '@/lib/server/supabase';
export const dynamic = 'force-dynamic';
export async function GET() {
  const s = await readSiteStatus();
  // `paused` keeps its meaning for older tabs: the site is unavailable to this viewer (owner pause or school hours).
  // The owner's own account keeps the site, so the pause switch in its Settings stays reachable (`ownerView`).
  const ownerView = siteUnavailable(s) && await isOwnerViewer(await userClient());
  return Response.json({ paused: siteUnavailable(s) && !ownerView, closed: s.closed && !ownerView, reopensAt: ownerView ? null : s.reopensAt,
    ...(ownerView ? { ownerView: true } : {}) },
    { headers: { 'Cache-Control': 'no-store, max-age=0' } });
}
