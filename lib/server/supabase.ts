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

// Returns the authenticated user id, or null. Validates the session with the Auth server.
export async function currentUserId(client: SupabaseClient): Promise<string | null> {
  const { data, error } = await client.auth.getUser();
  if (error || !data.user) return null;
  return data.user.id;
}
