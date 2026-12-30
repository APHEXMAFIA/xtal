// Lines and names for the M5Stack's chatter feed: the same made-up, AI-written posts as the site's (lib/chatter.ts).
import { authenticateAgent, agentError, agentOk } from '@/lib/server/agent';
import { feedPosts } from '@/lib/server/chatter';
import { chatterLines } from '@/lib/server/device';
import { readSiteStatus } from '@/lib/server/site-pause';

// The device waits 8 seconds. New posts can take longer to look up, and the ones shipped with the site are always ready.
const FRESH_MS = 3_000;

export async function GET(req: Request) {
  if (!(await authenticateAgent(req))) return agentError(401, 'INVALID_API_KEY', 'Provide Authorization: Bearer xtal_...');
  const fresh = await Promise.race([
    readSiteStatus().then(feedPosts),
    new Promise<null>((resolve) => setTimeout(resolve, FRESH_MS, null)),
  ]);
  return agentOk({ ok: true, ...chatterLines(fresh) });
}
