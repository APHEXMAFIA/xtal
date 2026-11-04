// The owner's own account (xtal_private.owner_accounts, 20261104162356_owner_settings_pause): it keeps using the site
// while XTAL is paused or closed, so the pause switch in its Settings stays reachable. Everyone else gets false.
import { cookies } from 'next/headers';
import { createServerClient } from '@supabase/ssr';
import type { SupabaseClient } from '@supabase/supabase-js';
import { env } from './env';

export async function isOwnerViewer(client?: SupabaseClient): Promise<boolean> {
  try {
    const c = client ?? await readOnlyUserClient();
    const { data, error } = await c.rpc('owner_controls').abortSignal(AbortSignal.timeout(5000));
    return !error && !!data && typeof data === 'object' && (data as Record<string, unknown>).owner === true;
  } catch { return false; }
}

// For server components (the root layout), which may not write cookies: a refreshed token is used for this request only.
// The next /api/site-status poll (a route handler) refreshes the cookies themselves.
async function readOnlyUserClient(): Promise<SupabaseClient> {
  const store = await cookies();
  return createServerClient(env.supabaseUrl(), env.supabasePublishableKey(), {
    cookies: { getAll: () => store.getAll(), setAll: () => {} },
  });
}
