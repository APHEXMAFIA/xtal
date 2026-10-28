// Server-only Supabase clients.
import { cookies } from 'next/headers';
import { createServerClient } from '@supabase/ssr';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { env } from './env';

// Acts as the signed-in player via the session cookies (RLS applies; auth.uid() is the player).
export async function userClient(): Promise<SupabaseClient> {
  const store = await cookies();
  return createServerClient(env.supabaseUrl(), env.supabasePublishableKey(), {
    cookies: {
      getAll: () => store.getAll(),
      setAll: (list) => {
        // The browser never talks to Supabase directly, so session cookies are not script-readable.
        for (const { name, value, options } of list) {
          store.set(name, value, { ...options, httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production' });
        }
      },
    },
  });
}

// Secret-key client: bypasses RLS. Used only for Auth admin calls and server_* functions.
export function secretClient(): SupabaseClient {
  return createClient(env.supabaseUrl(), env.supabaseSecretKey(), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

// Read routes: true when the request carries a session (refreshed here if its access token expired).
// No call to the Auth server: PostgREST verifies the JWT on the RPC, and every player function checks
// auth.uid(), so a forged or expired token still gets 401 (see fromDbError). Tradeoff: after sign-out,
// a copied access token can still read its own player's data until it expires. Money-moving routes use
// currentUserId, which asks the Auth server.
export async function hasSession(client: SupabaseClient): Promise<boolean> {
  const { data, error } = await client.auth.getSession();
  return !error && !!data.session;
}

// Returns the authenticated user id, or null. Validates the session with the Auth server.
export async function currentUserId(client: SupabaseClient): Promise<string | null> {
  const { data, error } = await client.auth.getUser();
  if (error || !data.user) return null;
  return data.user.id;
}
