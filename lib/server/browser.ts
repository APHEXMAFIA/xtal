// Shared-browser flag (admin review only; never blocks anyone). A random first-party token per browser,
// HttpOnly, never sent anywhere else. The database only sees HMAC(token), so the token itself can't be
// matched to stored rows. This is not a fingerprint: clearing cookies or a private window gives a new one.
import { createHmac, randomBytes } from 'node:crypto';
import { cookies } from 'next/headers';
import { env } from './env';
import { secretClient } from './supabase';

const COOKIE = 'xtal_b';

export async function recordBrowser(userId: string | undefined): Promise<void> {
  if (!userId) return;
  try {
    const store = await cookies();
    let token = store.get(COOKIE)?.value ?? '';
    if (!/^[0-9a-f]{64}$/.test(token)) {
      token = randomBytes(32).toString('hex');
      store.set(COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production',
                                 path: '/', maxAge: 60 * 60 * 24 * 365 });
    }
    const hash = createHmac('sha256', env.joinIpHmacSecret()).update(`browser:${token}`).digest('hex');
    await secretClient().rpc('server_record_browser', { p_browser_hash: hash, p_user_id: userId });
  } catch {
    // best effort: sign-in and join never fail because of this
  }
}
