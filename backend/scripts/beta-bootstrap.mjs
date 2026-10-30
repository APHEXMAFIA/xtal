// Operator-only: prepare private credentials, then submit them to the one-time
// bootstrap endpoint. No production service key is copied to this machine.
import { createHash, randomBytes } from 'node:crypto';
import { chmod, lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

const test = process.env.XTAL_BETA_ISOLATED_TEST === '1';
const directory = test ? '/tmp/xtal-beta-bootstrap-test' : join(homedir(), 'XTAL-private');
const file = join(directory, 'beta-bootstrap-private.json');
await mkdir(directory, { recursive: true, mode: 0o700 });
await chmod(directory, 0o700);
let data;
try {
  const stat = await lstat(file);
  if (!stat.isFile() || stat.isSymbolicLink() || (stat.mode & 0o077) !== 0) throw new Error('Unsafe credential file');
  data = JSON.parse(await readFile(file, 'utf8'));
} catch (error) {
  if (error?.code !== 'ENOENT' || process.argv[2] !== 'prepare') throw error;
  data = { token: randomBytes(32).toString('hex').toUpperCase(), accounts: Array.from({ length: 4 }, (_, i) => ({
    slot: i + 1, username: `beta${i + 1}_${randomBytes(4).toString('hex')}`,
    password: randomBytes(24).toString('base64url'), registrationToken: randomBytes(32).toString('hex').toUpperCase(),
  })) };
  await writeFile(file, JSON.stringify(data, null, 2), { mode: 0o600, flag: 'wx' });
}
if (!/^[A-F0-9]{64}$/.test(data?.token ?? '') || !Array.isArray(data?.accounts) || data.accounts.length !== 4) throw new Error('Invalid credential file');
if (process.argv[2] === 'prepare') {
  console.log(`Private file: ${file}`);
  console.log(`Bootstrap digest: ${createHash('sha256').update(data.token).digest('hex')}`);
} else if (process.argv[2] === 'send') {
  const target = test ? 'http://127.0.0.1:3203/api/xtal/beta-bootstrap' : 'https://xtal-market.vercel.app/api/xtal/beta-bootstrap';
  const response = await fetch(target, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data), signal: AbortSignal.timeout(30000) });
  if (!response.ok || !(await response.json()).ok) throw new Error('Bootstrap failed; retain the private file for retry');
  console.log(`Four beta accounts provisioned. Credentials are in ${file}`);
} else {
  throw new Error('Use prepare or send');
}
