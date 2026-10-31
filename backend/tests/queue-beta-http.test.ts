// Queue-status and beta-code contracts through the real Next.js routes, real Auth sessions and the real gate.
// Needs the app running against the same disposable stack:  XTAL_APP_URL=http://127.0.0.1:<port> npm test
// Skipped when XTAL_APP_URL is unset; refuses any non-local address.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import type pg from 'pg';
import { createClient } from '@supabase/supabase-js';
import { addCode, admit, closeAll, connect, local, setLaunchClock, stageTickers, wipe } from './helpers.ts';

const APP = process.env.XTAL_APP_URL ?? '';
const skip = APP ? false : 'set XTAL_APP_URL to the local app to run route tests';
if (APP && !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(APP)) throw new Error('XTAL_APP_URL must be a local address');

let c: pg.Client;
before(async () => { if (APP) c = await connect(); });
after(closeAll);

const PASSWORD = 'queue-route-pass-9';
const jar = (setCookies: string[]) => setCookies.map((s) => s.split(';')[0]).filter((kv) => !/=$/.test(kv)).join('; ');
const ip = () => `10.7.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
async function post(path: string, body: unknown, opts: { cookie?: string; origin?: string } = {}) {
  const r = await fetch(APP + path, { method: 'POST', body: JSON.stringify(body), headers: {
    'content-type': 'application/json', origin: opts.origin ?? APP, 'x-forwarded-for': ip(), ...(opts.cookie ? { cookie: opts.cookie } : {}) } });
  const text = await r.text();
  return { status: r.status, body: JSON.parse(text), text, cookies: r.headers.getSetCookie() };
}
async function get(path: string, cookie: string) {
  const r = await fetch(APP + path, { headers: { cookie } });
  return { status: r.status, body: await r.json() };
}
const join = async (username: string) => {
  const r = await post('/api/xtal/join', { username, password: PASSWORD, code: await addCode(c) });
  assert.equal(r.status, 200, r.text);
  return jar(r.cookies);
};
const idOf = async (username: string) => (await c.query('select user_id from public.profiles where username = $1', [username])).rows[0].user_id;

test('queue status: only its five fields, real people-ahead counts, stable across calls and sign-ins; gate holds', { skip }, async () => {
  await wipe(c);
  const opening = new Date(Date.now() + 3600e3);
  await setLaunchClock(c, new Date(Date.now() - 3600e3), opening);
  await stageTickers(c, 3);
  await c.query(`select xtal_private.admin_start_first_season(now() + interval '6 days')`);
  const a = await join('queue_first');
  const b = await join('queue_second');
  const q = await post('/api/xtal/queue', {}, { cookie: b });
  assert.equal(q.status, 200, q.text);
  assert.deepEqual(Object.keys(q.body.queue).sort(), ['admitted', 'ahead', 'launch_at', 'position', 'server_time']);
  assert.deepEqual([q.body.queue.position, q.body.queue.ahead, q.body.queue.admitted], [2, 1, false]);
  assert.equal(Date.parse(q.body.queue.launch_at), opening.getTime());
  assert.ok(Math.abs(Date.parse(q.body.queue.server_time) - Date.now()) < 60_000);
  assert.equal(/xtal\.local|user_id|queue_no/.test(q.text), false, 'no internal identifiers');
  // Repeated calls and a fresh sign-in keep the same position (enrollment is once).
  assert.deepEqual((await post('/api/xtal/queue', {}, { cookie: b })).body.queue.position, 2);
  const again = await post('/api/xtal/sign-in', { username: 'queue_second', password: PASSWORD });
  assert.equal(again.status, 200);
  assert.equal((await post('/api/xtal/queue', {}, { cookie: jar(again.cookies) })).body.queue.position, 2);
  assert.equal(Number((await c.query(`select count(*) n from xtal_private.launch_queue`)).rows[0].n), 2);
  // Waiting players cannot reach the market by any route; a client clock cannot change that.
  for (const path of ['/api/xtal/snapshot', '/api/xtal/market?since=0', '/api/xtal/profile']) {
    const r = await get(path, b);
    assert.equal(r.status, 409, path);
    assert.equal(r.body.error.code, 'SEASON_CLOSED');
  }
  // The first player is admitted: the second now has nobody ahead, and the first sees admitted only after opening.
  await admit(c, await idOf('queue_first'));
  assert.deepEqual([(await post('/api/xtal/queue', {}, { cookie: b })).body.queue.ahead], [0]);
  assert.equal((await post('/api/xtal/queue', {}, { cookie: a })).body.queue.admitted, false, 'admitted flag waits for opening');
  // Refusals.
  assert.equal((await post('/api/xtal/queue', {})).status, 401);
  assert.equal((await post('/api/xtal/queue', {}, { cookie: b, origin: 'https://attacker.invalid' })).status, 403);
});

test('beta code sign-in: works before the cutoff, refused after it; codes and internal addresses never echoed', { skip }, async () => {
  await wipe(c);
  await c.query(`delete from xtal_private.beta_accounts`);
  const betaEnd = new Date(Date.now() + 6_000);
  await setLaunchClock(c, betaEnd, new Date(Date.now() + 3600e3));
  await stageTickers(c, 3);
  await c.query(`select xtal_private.admin_start_first_season($1)`, [betaEnd]);
  // Provision one beta account the way the bootstrap does: slot, then the Auth user via the admin API.
  const username = `beta1_${randomBytes(4).toString('hex')}`;
  const token = randomBytes(32).toString('hex').toUpperCase();
  const code = randomBytes(24).toString('base64url'); // 32 characters
  await c.query(`select public.server_prepare_beta_slot(1::smallint, $1, $2)`, [username, createHash('sha256').update(token).digest('hex')]);
  const { API_URL, SERVICE_ROLE_KEY } = local();
  const admin = createClient(API_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false } });
  const made = await admin.auth.admin.createUser({ email: `${username}@xtal.local`, password: code, email_confirm: true, user_metadata: { username, invite_code: token } });
  assert.equal(made.error, null);
  await c.query(`update xtal_private.beta_accounts set login_code_digest = $1 where slot = 1`, [createHash('sha256').update(code).digest('hex')]);

  const ok = await post('/api/xtal/beta-sign-in', { code });
  assert.equal(ok.status, 200, ok.text);
  assert.deepEqual(ok.body, { v: 1, signedIn: true });
  const cookie = jar(ok.cookies);
  const status = await post('/api/xtal/queue', {}, { cookie });
  assert.deepEqual([status.body.queue.beta, status.body.queue.admitted], [true, true]);
  assert.equal((await get('/api/xtal/snapshot', cookie)).status, 200);
  assert.equal(Number((await c.query(`select count(*) n from xtal_private.launch_queue`)).rows[0].n), 0, 'beta is never queued');
  // Wrong and malformed codes look identical; nothing secret comes back.
  const wrong = await post('/api/xtal/beta-sign-in', { code: randomBytes(24).toString('base64url') });
  const malformed = await post('/api/xtal/beta-sign-in', { code: 'short' });
  assert.equal(wrong.status, 400);
  assert.equal(wrong.text, malformed.text);
  for (const r of [ok, wrong, malformed, status]) assert.equal(new RegExp(`${code}|${token}|xtal\\.local|digest`, 'i').test(r.text), false);

  // After the cutoff: the existing session is refused and the code no longer signs in.
  await new Promise((r) => setTimeout(r, Math.max(0, betaEnd.getTime() - Date.now() + 500)));
  assert.equal((await get('/api/xtal/snapshot', cookie)).status, 409);
  assert.equal((await post('/api/xtal/queue', {}, { cookie })).body.queue.admitted, false);
  assert.equal((await post('/api/xtal/beta-sign-in', { code })).status, 400);
});
