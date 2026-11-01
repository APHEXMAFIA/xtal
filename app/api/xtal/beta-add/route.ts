import { createHash } from 'node:crypto';
import { secretClient } from '@/lib/server/supabase';

const failure = () => Response.json({ ok: false }, { status: 400, headers: { 'Cache-Control': 'no-store' } });
const digest = (input: string) => createHash('sha256').update(input).digest('hex');

// Adds the fifth temporary beta account (slot 5), the same supported way the first four were made: the registry row
// is prepared, the Auth user is created with the admin API (its sign-up trigger consumes the registration token and
// grants the beta wallet), and the login code's digest is stored for /api/xtal/beta-sign-in. Resumable and safe to
// repeat: a retry never creates a second account, and a code that disagrees with a stored one is refused, not
// overwritten. Only a 256-bit operator token whose digest an operator inserted authorizes it; no secret is logged
// or returned.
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
  let body: { token?: unknown; account?: { slot?: unknown; username?: unknown; password?: unknown; registrationToken?: unknown } };
  try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return failure(); }
  const a = body?.account;
  if (typeof body?.token !== 'string' || !/^[A-F0-9]{64}$/.test(body.token) || !a || a.slot !== 5 ||
    typeof a.username !== 'string' || !/^[a-z0-9_]{3,20}$/.test(a.username) ||
    typeof a.password !== 'string' || !/^[A-Za-z0-9_-]{32}$/.test(a.password) ||
    typeof a.registrationToken !== 'string' || !/^[A-F0-9]{64}$/.test(a.registrationToken)) return failure();
  const { username, password, registrationToken } = a as { username: string; password: string; registrationToken: string };
  const slot = 5;
  const admin = secretClient();
  const tokenDigest = digest(body.token);
  const allowed = await admin.rpc('server_beta_add_allowed', { p_digest: tokenDigest, p_slot: slot, p_username: username });
  if (allowed.error || allowed.data !== true) return failure();
  const completed = await admin.rpc('server_beta_add_completed', { p_digest: tokenDigest });
  if (completed.error) return failure();
  if (completed.data === true) return Response.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } });

  const args = { p_slot: slot, p_username: username, p_token_digest: digest(registrationToken) };
  if ((await admin.rpc('server_prepare_beta_slot', args)).error) return failure();
  let info = await admin.rpc('server_beta_slot_info', args);
  if (info.error) return failure();
  if (!info.data?.user_id) {
    const created = await admin.auth.admin.createUser({ email: `${username}@xtal.local`, password,
      email_confirm: true, user_metadata: { username, invite_code: registrationToken } });
    if (created.error) {
      // A previous attempt may have created it and lost the response.
      info = await admin.rpc('server_beta_slot_info', args);
      if (info.error || !info.data?.user_id) return failure();
    } else {
      info = await admin.rpc('server_beta_slot_info', args);
      if (info.error || !info.data?.user_id) return failure();
    }
  }
  // Claim the digest before touching the Auth password. Two overlapping calls can both observe
  // login_set=false; the row lock lets one digest win, and the loser must not overwrite the password
  // that matches the winner. A retry after a stored digest still aligns the password, so a lost
  // password update cannot leave the two disagreeing.
  const stored = await admin.rpc('server_beta_set_login_code', { p_slot: slot, p_username: username, p_digest: digest(password) });
  if (stored.error || stored.data !== true) return failure();
  const aligned = await admin.auth.admin.updateUserById(info.data.user_id, { password });
  if (aligned.error) return failure();
  const finish = await admin.rpc('server_beta_add_finish', { p_digest: tokenDigest });
  if (finish.error || finish.data !== true) return failure();
  return Response.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } });
}
