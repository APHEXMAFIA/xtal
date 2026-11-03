// GET /api/xtal/prism — the signed-in player's own Prism link: {available, linked, username, active}.
// Rechecks the key with Prism at most every 10 minutes. POST {action: "unlink"} removes it here and on Prism.
// The key itself never leaves the server.
import { fail, ok, readJson, sameOrigin, unauthenticated, unavailable } from '@/lib/server/http';
import { checkKey, open, prismConfig, unlinkKey } from '@/lib/server/prism';
import { currentUserId, secretClient, userClient } from '@/lib/server/supabase';

type Status = { eligible: boolean; link: null | { linkId: string; username: string; active: boolean; checkedAt: string; keyEnc: string } };

export async function GET() {
  const uid = await currentUserId(await userClient());
  if (!uid) return unauthenticated();
  const cfg = prismConfig();
  if (!cfg) return ok({ prism: { available: false } });
  const admin = secretClient();
  const { data, error } = await admin.rpc('server_prism_status', { p_user_id: uid });
  if (error || !data) return unavailable();
  const status = data as Status;
  if (!status.eligible) return ok({ prism: { available: false } });
  const link = status.link;
  if (!link) return ok({ prism: { available: true, linked: false } });
  let { active, username } = link;
  if (Date.now() - Date.parse(link.checkedAt) > 10 * 60_000) {
    let result: Awaited<ReturnType<typeof checkKey>> = { state: 'unknown' };
    try {
      result = await checkKey(cfg, open(link.keyEnc, cfg.encKey));
    } catch {
      result = { state: 'unknown' };
    }
    if (result.state === 'active' && result.linkId === link.linkId) {
      active = true;
      username = result.username;
      await admin.rpc('server_prism_mark', { p_user_id: uid, p_link_id: link.linkId, p_active: true, p_username: username });
    } else if (result.state === 'gone') {
      active = false;
      await admin.rpc('server_prism_mark', { p_user_id: uid, p_link_id: link.linkId, p_active: false, p_username: null });
    }
  }
  return ok({ prism: { available: true, linked: true, username, active } });
}

export async function POST(request: Request) {
  if (!sameOrigin(request)) return fail(403, 'FORBIDDEN');
  const body = await readJson(request);
  if (!body || body.action !== 'unlink') return fail(400, 'INVALID_REQUEST');
  const uid = await currentUserId(await userClient());
  if (!uid) return unauthenticated();
  const cfg = prismConfig();
  if (!cfg) return ok({ prism: { available: false } });
  const admin = secretClient();
  const { data: keyEnc, error } = await admin.rpc('server_prism_unlink', { p_user_id: uid });
  if (error) return unavailable();
  if (typeof keyEnc === 'string') {
    let done = false;
    try {
      done = await unlinkKey(cfg, open(keyEnc, cfg.encKey));
    } catch {
      done = false;
    }
    // Prism unreachable: the link is already gone here; the daily cleanup retries the unlink on Prism.
    if (!done) await admin.rpc('server_prism_queue_add', { p_key_enc: keyEnc });
  }
  return ok({ prism: { available: true, linked: false } });
}
