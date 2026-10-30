import { createHash, createHmac } from 'node:crypto';
import { env, INTERNAL_EMAIL_DOMAIN } from '@/lib/server/env';
import { fail, ok, sameOrigin } from '@/lib/server/http';
import { recordBrowser } from '@/lib/server/browser';
import { secretClient, userClient } from '@/lib/server/supabase';

const invalid = () => fail(400, 'INVALID_CREDENTIALS');

export async function POST(request: Request) {
  if (!sameOrigin(request) || !request.headers.get('content-type')?.toLowerCase().startsWith('application/json') || !request.body) return invalid();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > 1024) { await reader.cancel(); return invalid(); }
    chunks.push(value);
  }
  let code: unknown;
  try { code = JSON.parse(Buffer.concat(chunks).toString('utf8'))?.code; } catch { return invalid(); }
  if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{32}$/.test(code)) return invalid();
  const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || request.headers.get('x-real-ip') || 'unknown';
  const ipHash = createHmac('sha256', env.joinIpHmacSecret()).update(`beta:${ip}`).digest('hex');
  const admin = secretClient();
  const allowed = await admin.rpc('server_join_attempt', { p_ip_hash: ipHash });
  if (allowed.error || allowed.data !== true) return invalid();
  const lookup = await admin.rpc('server_beta_code_username', { p_digest: createHash('sha256').update(code).digest('hex') });
  if (lookup.error || typeof lookup.data !== 'string') return invalid();
  const client = await userClient();
  const result = await client.auth.signInWithPassword({ email: `${lookup.data}@${INTERNAL_EMAIL_DOMAIN}`, password: code });
  if (result.error || !result.data.user) return invalid();
  await recordBrowser(result.data.user.id);
  return ok({ signedIn: true });
}
