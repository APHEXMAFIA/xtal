// POST /api/xtal/join  { username, password, code }
// Every failure returns the same generic response; details are never revealed.
import { createHmac } from 'node:crypto';
import { env, INTERNAL_EMAIL_DOMAIN } from '@/lib/server/env';
import { fail, ok, readJson, sameOrigin } from '@/lib/server/http';
import { recordBrowser } from '@/lib/server/browser';
import { secretClient, userClient } from '@/lib/server/supabase';

const genericFailure = () => fail(400, 'INVALID_OR_USED_CODE');

function clientIp(request: Request): string {
  // On Vercel, x-forwarded-for is set by the platform; the first entry is the client.
  const forwarded = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  return forwarded || request.headers.get('x-real-ip') || 'unknown';
}

export async function POST(request: Request) {
  if (!sameOrigin(request)) return genericFailure();
  const admin = secretClient();

  const ipHash = createHmac('sha256', env.joinIpHmacSecret()).update(clientIp(request)).digest('hex');
  const allowed = await admin.rpc('server_join_attempt', { p_ip_hash: ipHash });
  if (allowed.error || allowed.data !== true) return genericFailure();

  const body = await readJson(request);
  // Same normalization as sign-in, so "MoonKid " joins as and signs in as "moonkid".
  const username = typeof body?.username === 'string' ? body.username.trim().toLowerCase() : '';
  const password = typeof body?.password === 'string' ? body.password : '';
  const code = typeof body?.code === 'string' ? body.code.trim().toUpperCase() : '';
  if (!/^[a-z0-9_]{3,20}$/.test(username) || !/^[A-HJ-NP-Z2-9]{8}$/.test(code)) return genericFailure();
  if (password.length < 8 || Buffer.byteLength(password) > 72) return genericFailure();

  // The database trigger on auth.users validates and consumes the invite, creates the
  // profile, wallet and grant in the same transaction as the user row. Any failure
  // (used code, taken or filtered username) rolls the whole user creation back.
  const email = `${username}@${INTERNAL_EMAIL_DOMAIN}`;
  const created = await admin.auth.admin.createUser({
    email, password, email_confirm: true, user_metadata: { username, invite_code: code },
  });
  if (created.error || !created.data.user) return genericFailure();

  const client = await userClient();
  const signedIn = await client.auth.signInWithPassword({ email, password });
  await recordBrowser(created.data.user.id);
  return ok({ joined: true, signedIn: !signedIn.error, username });
}
