import { env } from '@/lib/server/env';
import { safeEqual } from '@/lib/server/http';
import { secretClient } from '@/lib/server/supabase';

// Runs daily so Auth deletion is retried after a transient provider failure.
// The database refuses targets before the beta deadline and scrubs sessions first.
export async function GET(request: Request) {
  if (!safeEqual(request.headers.get('authorization') ?? '', `Bearer ${env.cronSecret()}`)) {
    return new Response('Unauthorized', { status: 401 });
  }
  const admin = secretClient();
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
