// POST /api/xtal/sign-in  { username, password }
import { INTERNAL_EMAIL_DOMAIN } from '@/lib/server/env';
import { fail, ok, readJson, sameOrigin } from '@/lib/server/http';
import { recordBrowser } from '@/lib/server/browser';
import { userClient } from '@/lib/server/supabase';

const invalid = () => fail(400, 'INVALID_CREDENTIALS');

export async function POST(request: Request) {
  if (!sameOrigin(request)) return invalid();
  const body = await readJson(request);
  const username = typeof body?.username === 'string' ? body.username.trim().toLowerCase() : '';
  const password = typeof body?.password === 'string' ? body.password : '';
  if (!/^[a-z0-9_]{3,20}$/.test(username) || password.length === 0 || Buffer.byteLength(password) > 72) return invalid();

  const client = await userClient();
  const { data, error } = await client.auth.signInWithPassword({ email: `${username}@${INTERNAL_EMAIL_DOMAIN}`, password });
  // Auth's own per-IP sign-in rate limit applies; its errors are not distinguished here.
  if (error) return invalid();
  await recordBrowser(data.user?.id);
  return ok({ signedIn: true, username });
}
