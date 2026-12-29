// GET /api/xtal/chatter — posts Claude Haiku wrote recently for the made-up feed, or null without a key.
// Signed-in players only, because a request can start a paid batch (about one an hour at most).
import { freshPosts } from '@/lib/server/chatter';
import { ok, unauthenticated } from '@/lib/server/http';
import { currentUserId, userClient } from '@/lib/server/supabase';

export async function GET() {
  if (!(await currentUserId(await userClient()))) return unauthenticated();
  return ok({ posts: await freshPosts() });
}
