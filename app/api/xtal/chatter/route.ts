// GET /api/xtal/chatter — posts Claude Haiku wrote recently for the made-up feed, or null without a key.
// Signed-in players only, because a request can start a paid batch (about one an hour at most). None is started
// while XTAL is paused or closed.
import { feedPosts } from '@/lib/server/chatter';
import { readSiteStatus } from '@/lib/server/site-pause';
import { ok, unauthenticated } from '@/lib/server/http';
import { currentUserId, userClient } from '@/lib/server/supabase';

export async function GET() {
  if (!(await currentUserId(await userClient()))) return unauthenticated();
  return ok({ posts: await feedPosts(await readSiteStatus()) });
}
