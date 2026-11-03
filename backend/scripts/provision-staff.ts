// Creates the XTAL owner or moderator staff login (docs/STAFF_PANELS.md). Run it yourself in your own terminal and
// never paste its output into chat: the new password and the authenticator setup are shown only on your screen.
// It never writes to the database directly; the two database steps are printed as SQL for an approved run, and the
// script waits for each. Needs a Supabase secret key, asked for hidden (create one for this, delete it afterwards).
//   NEXT_PUBLIC_SUPABASE_URL=<url> NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=<key> npx tsx scripts/provision-staff.ts owner|moderator
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { rmSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { createClient } from '@supabase/supabase-js';

const role = process.argv[2];
if (role !== 'owner' && role !== 'moderator') throw new Error('usage: provision-staff.ts owner|moderator');
const kind = role === 'owner' ? 'operator' : 'moderator';
const url = process.env.NEXT_PUBLIC_SUPABASE_URL, publishable = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
if (!url || !publishable) throw new Error('set NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY');
const tty = Boolean(process.stdin.isTTY);
const lines = tty ? null : createInterface({ input: process.stdin })[Symbol.asyncIterator]();

async function ask(question: string, hidden = false): Promise<string> {
  process.stdout.write(question);
  if (lines) return String((await lines.next()).value ?? '').trim();
  if (!hidden) {
    const rl = createInterface({ input: process.stdin, terminal: false });
    const answer = (await rl[Symbol.asyncIterator]().next()).value ?? '';
    rl.close();
    return String(answer).trim();
  }
  return new Promise((resolve) => {
    let typed = '';
    const read = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === '\u0003') process.exit(130);
        if (ch === '\r' || ch === '\n') {
          process.stdin.off('data', read); process.stdin.setRawMode(false); process.stdin.pause(); process.stdout.write('\n');
          return resolve(typed.trim());
        }
        typed = ch === '\u007f' ? typed.slice(0, -1) : typed + ch;
      }
    };
    process.stdin.setEncoding('utf8'); process.stdin.setRawMode(true); process.stdin.resume(); process.stdin.on('data', read);
  });
}

console.log(`\nXTAL ${role} login setup for ${url}\n`);
const secret = await ask('Supabase secret key (hidden): ', true);
if (!secret) throw new Error('no secret key given');
if (secret === publishable || secret.startsWith('sb_publishable_'))
  throw new Error('that is the publishable key. Use a key from the "Secret keys" section; it starts with sb_secret_');
const admin = createClient(url, secret, { auth: { persistSession: false, autoRefreshToken: false } });
// Check the key before step 1, so a wrong key never uses up the five-minute window.
const probe = await admin.auth.admin.listUsers({ page: 1, perPage: 1 });
if (probe.error) {
  throw new Error(`that key was not accepted (${probe.error.message}). ` + (secret.startsWith('sb_secret_')
    ? 'It looks like a secret key but is incomplete, deleted, or from another project. Copy it again with its copy button.'
    : `It starts with "${secret.slice(0, 10)}"; a secret key starts with "sb_secret_". Copy it with the copy button in the "Secret keys" section.`));
}
console.log(`Key accepted (${secret.slice(0, 10)}…).`);

// Step 1: a one-use capability. Only its SHA-256 digest goes to the database; the token itself stays in memory.
const token = randomBytes(32).toString('hex');
const digest = createHash('sha256').update(token).digest('hex');
console.log(`\nStep 1 of 3. Run this SQL now in the Supabase SQL editor (it is good for fifteen minutes once run):\n
update xtal_private.${kind}_identity set bootstrap_digest = '${digest}', bootstrap_expires_at = now() + interval '15 minutes'
 where singleton and user_id is null and not enabled;\n`);
// A typed word, not just Enter: a stray Enter left over from pasting the key must not skip this step.
while ((await ask('Type done and press Enter once it has run (it must report 1 row updated): ')).toLowerCase() !== 'done');

// Step 2: the login itself. The database consumes the capability and strips it from the account on creation.
const login = `${randomUUID()}@example.invalid`, password = randomBytes(24).toString('base64url');
const created = await admin.auth.admin.createUser({ email: login, password, email_confirm: true, user_metadata: { [`xtal_${kind}_bootstrap`]: token } });
if (created.error || !created.data.user) {
  throw new Error(`could not create the login (${created.error?.message ?? 'no user'}). The SQL may not have run, may have expired, or a ${role} already exists.`);
}
const userId = created.data.user.id;
const check = await admin.auth.admin.getUserById(userId);
const meta = JSON.stringify([check.data.user?.user_metadata ?? {}, check.data.user?.app_metadata ?? {}]);
if (check.error || meta.includes('bootstrap')) throw new Error('the capability was not stripped from the account; stop and disable it');

const client = createClient(url, publishable, { auth: { persistSession: false, autoRefreshToken: false } });
const signed = await client.auth.signInWithPassword({ email: login, password });
if (signed.error) throw new Error(`sign-in failed: ${signed.error.message}`);
const enrolled = await client.auth.mfa.enroll({ factorType: 'totp', friendlyName: `XTAL ${role}` });
if (enrolled.error) throw new Error(`authenticator setup failed: ${enrolled.error.message}`);
const factorId = enrolled.data.id;

// The QR code opens from a private temporary file that is deleted right after.
let qrDir: string | null = null;
if (tty && process.platform === 'darwin') {
  qrDir = mkdtempSync(join(tmpdir(), 'xtal-staff-'));
  const file = join(qrDir, 'scan-me.svg');
  const qr = enrolled.data.totp.qr_code, raw = qr.includes('<svg') ? qr : decodeURIComponent(qr);
  writeFileSync(file, raw.slice(raw.indexOf('<svg')), { mode: 0o600 });
  execFileSync('open', [file]);
}
console.log(`\nStep 2 of 3. Add XTAL ${role} to your authenticator app: scan the QR code${qrDir ? ' that just opened' : ''}, or type this setup key:\n\n  ${enrolled.data.totp.secret}\n`);
try {
  let verified = false;
  for (let attempt = 1; attempt <= 3 && !verified; attempt++) {
    let code = '';
    while (!/^\d{6}$/.test(code)) code = (await ask('6-digit code from the app: ')).replace(/\s/g, '');
    const challenge = await client.auth.mfa.challenge({ factorId });
    if (challenge.error) throw new Error(`challenge failed: ${challenge.error.message}`);
    const result = await client.auth.mfa.verify({ factorId, challengeId: challenge.data.id, code });
    verified = !result.error;
    if (!verified) console.log('That code did not work. Wait for the next one and try again.');
  }
  if (!verified) throw new Error('the authenticator was not confirmed; nothing is enabled. Run the cleanup in docs/STAFF_PANELS.md.');
} finally {
  if (qrDir) rmSync(qrDir, { recursive: true, force: true });
  await client.auth.signOut({ scope: 'local' });
}

console.log(`\nStep 3 of 3. Run this SQL to turn the ${role} login on:\n
update xtal_private.${kind}_identity set factor_id = '${factorId}', enabled = true
 where singleton and user_id = '${userId}' and not enabled;\n`);
console.log(`Save these two in your password manager now. They are not stored anywhere else:\n
  ${role} login:    ${login}
  ${role} password: ${password}\n
Fine to share for the release: the login above (it goes in XTAL_${kind === 'operator' ? 'OPERATOR' : 'MODERATOR'}_LOGIN), user ${userId}, factor ${factorId}.
Never share: the password, the setup key, or authenticator codes. Delete the secret key you used if you made one for this.\n`);
process.exit(0);
