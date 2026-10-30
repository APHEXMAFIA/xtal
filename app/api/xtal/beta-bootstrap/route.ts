import { createHash } from 'node:crypto';
import { secretClient } from '@/lib/server/supabase';

const failure = () => Response.json({ ok: false }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
const digest = (input: string) => createHash('sha256').update(input).digest('hex');

// One-time, resumable bootstrap. Only a 256-bit operator token known to the
// project owner authorizes this route; no credential is written to the log.
export async function POST(request: Request) {
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) return failure();
  if (!request.body) return failure();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > 4096) { await reader.cancel(); return failure(); }
    chunks.push(value);
  }
  let body: { token?: unknown; accounts?: unknown };
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return failure(); }
  if (typeof body?.token !== 'string' || !/^[A-F0-9]{64}$/.test(body.token) || !Array.isArray(body.accounts) || body.accounts.length !== 4) return failure();
  const accounts: Array<{ slot: number; username: string; password: string; registrationToken: string }> = [];
  for (let i = 0; i < 4; i++) {
    const a = body.accounts[i];
    if (!a || a.slot !== i + 1 || typeof a.username !== 'string' || !new RegExp(`^beta${i + 1}_[0-9a-f]{8}$`).test(a.username) ||
      typeof a.password !== 'string' || !/^[A-Za-z0-9_-]{32}$/.test(a.password) ||
      typeof a.registrationToken !== 'string' || !/^[A-F0-9]{64}$/.test(a.registrationToken)) return failure();
    accounts.push(a);
  }
  const admin = secretClient();
  const tokenDigest = digest(body.token);
  const authorized = await admin.rpc('server_beta_bootstrap_allowed', { p_digest: tokenDigest });
  if (authorized.error || authorized.data !== true) return failure();
  const completed = await admin.rpc('server_beta_bootstrap_completed', { p_digest: tokenDigest });
  if (completed.error) return failure();
  if (completed.data === true) return Response.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } });
  for (const a of accounts) {
    const args = { p_slot: a.slot, p_username: a.username, p_token_digest: digest(a.registrationToken) };
    if ((await admin.rpc('server_prepare_beta_slot', args)).error) return failure();
    const status = await admin.rpc('server_beta_slot_created', args);
    if (status.error) return failure();
    if (status.data === true) continue;
    const created = await admin.auth.admin.createUser({ email: `${a.username}@xtal.local`, password: a.password,
      email_confirm: true, user_metadata: { username: a.username, invite_code: a.registrationToken } });
    if (created.error) {
      const check = await admin.rpc('server_beta_slot_created', args);
      if (check.error || check.data !== true) return failure();
    }
  }
  const finish = await admin.rpc('server_beta_bootstrap_finish', { p_digest: tokenDigest });
  if (finish.error || finish.data !== true) return failure();
  return Response.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } });
}
