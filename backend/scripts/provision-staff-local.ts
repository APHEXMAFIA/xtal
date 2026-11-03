// DISPOSABLE stack only (same guard as the tests): provisions a synthetic owner and moderator with TOTP for local
// checks of the staff panels. Writes logins, passwords and TOTP secrets to the given private file (mode 600) and
// prints nothing secret. Production provisioning follows docs/STAFF_PANELS.md instead.
//   XTAL_DISPOSABLE_DB=<id> XTAL_SUPABASE_WORKDIR=<dir> npx tsx scripts/provision-staff-local.ts <secrets file>
import { writeFileSync } from 'node:fs';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { closeAll, connect, local } from '../tests/helpers.ts';

export function totp(encoded: string) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = '';
  for (const x of encoded.replace(/=/g, '')) bits += alphabet.indexOf(x.toUpperCase()).toString(2).padStart(5, '0');
  const bytes = Buffer.from(bits.match(/.{8}/g)!.map((x) => parseInt(x, 2)));
  const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const digest = createHmac('sha1', bytes).update(counter).digest(), offset = digest[19] & 15;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

const file = process.argv[2];
if (!file) throw new Error('usage: provision-staff-local.ts <secrets file>');
const c = await connect();
const s = local();
const admin = createClient(s.API_URL, s.SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
await c.query(`delete from xtal_private.operator_sessions`);
const out: Record<string, { login: string; password: string; secret: string }> = {};
for (const kind of ['operator', 'moderator'] as const) {
  const old = (await c.query(`select user_id from xtal_private.${kind}_identity`)).rows[0]?.user_id;
  await c.query(`update xtal_private.${kind}_identity set user_id = null, factor_id = null, enabled = false, bootstrap_digest = null, bootstrap_expires_at = null`);
  if (old) await admin.auth.admin.deleteUser(old);
  const token = randomBytes(32).toString('hex'), password = randomBytes(24).toString('base64'), login = `${randomUUID()}@example.invalid`;
  await c.query(`update xtal_private.${kind}_identity set bootstrap_digest = encode(extensions.digest($1, 'sha256'), 'hex'), bootstrap_expires_at = now() + interval '5 minutes'`, [token]);
  const created = await admin.auth.admin.createUser({ email: login, password, email_confirm: true, user_metadata: { [`xtal_${kind}_bootstrap`]: token } });
  if (created.error) throw created.error;
  const client = createClient(s.API_URL, s.ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  const signed = await client.auth.signInWithPassword({ email: login, password });
  if (signed.error) throw signed.error;
  const enrolled = await client.auth.mfa.enroll({ factorType: 'totp', friendlyName: kind });
  if (enrolled.error) throw enrolled.error;
  const ch = await client.auth.mfa.challenge({ factorId: enrolled.data.id });
  const v = await client.auth.mfa.verify({ factorId: enrolled.data.id, challengeId: ch.data!.id, code: totp(enrolled.data.totp.secret) });
  if (v.error) throw v.error;
  await c.query(`update xtal_private.${kind}_identity set factor_id = $1, enabled = true`, [enrolled.data.id]);
  await client.auth.signOut({ scope: 'local' });
  out[kind === 'operator' ? 'owner' : 'moderator'] = { login, password, secret: enrolled.data.totp.secret };
}
writeFileSync(file, JSON.stringify(out), { mode: 0o600 });
console.log('provisioned synthetic owner and moderator; secrets written to the private file');
await closeAll();
