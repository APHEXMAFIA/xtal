import { env } from '@/lib/server/env';
import { safeEqual } from '@/lib/server/http';
import { open, prismConfig, unlinkKey } from '@/lib/server/prism';
import { secretClient } from '@/lib/server/supabase';

// Runs daily so Auth deletion is retried after a transient provider failure.
// The database refuses targets before the beta deadline and scrubs sessions first.
export async function GET(request: Request) {
  if (!safeEqual(request.headers.get('authorization') ?? '', `Bearer ${env.cronSecret()}`)) {
    return new Response('Unauthorized', { status: 401 });
  }
  const admin = secretClient();
  await retryPrismUnlinks(admin);
  const { data, error } = await admin.rpc('server_beta_cleanup_targets');
  if (error || !Array.isArray(data)) return Response.json({ ok: false }, { status: 500 });
  let failed = false;
  for (const item of data) {
    if (typeof item?.user_id !== 'string') { failed = true; continue; }
    const result = await admin.auth.admin.deleteUser(item.user_id);
    if (result.error) {
      // A previous successful deletion may have lost its response.
      const lookup = await admin.auth.admin.getUserById(item.user_id);
      if (!lookup.error || lookup.error.status !== 404) { failed = true; continue; }
    }
    const marked = await admin.rpc('server_beta_cleanup_complete', { p_user_id: item.user_id });
    if (marked.error) failed = true;
  }
  return Response.json({ ok: !failed }, { status: failed ? 500 : 200 });
}

// Prism unlinks that failed at Unlink time or were queued by an account erasure. Kept separate from the
// beta result: a Prism outage must not fail the beta cleanup.
async function retryPrismUnlinks(admin: ReturnType<typeof secretClient>) {
  const cfg = prismConfig();
  if (!cfg) return;
  const { data, error } = await admin.rpc('server_prism_queue_take', { p_limit: 50 });
  if (error || !Array.isArray(data)) return;
  for (const item of data as { id: number; key_enc: string }[]) {
    let done = false;
    try {
      done = await unlinkKey(cfg, open(item.key_enc, cfg.encKey));
    } catch {
      done = true; // undecryptable with the current key: nobody can use it, drop it
    }
    await admin.rpc('server_prism_queue_done', { p_id: item.id, p_ok: done });
  }
}
