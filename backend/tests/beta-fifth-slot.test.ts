// Fifth temporary beta account, end to end on a DISPOSABLE stack: widened capacity, supported Auth provisioning
// through /api/xtal/beta-add, code login and market access, the four existing accounts untouched, retries and partial
// failures, then the beta cutoff (access refused, code login refused) and the existing scrub + Auth cleanup.
// Needs the app running against the same stack:  XTAL_APP_URL=http://127.0.0.1:<port> CRON_SECRET=... npm test
// Optional XTAL_APP_LOG=<file>: the app's log, checked for leaked secrets. Skipped when XTAL_APP_URL is unset.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import type pg from 'pg';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { closeAll, connect, local, setLaunchClock, stageTickers, wipe } from './helpers.ts';

const APP = process.env.XTAL_APP_URL ?? '';
const skip = APP ? false : 'set XTAL_APP_URL to the local app to run route tests';
if (APP && !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(APP)) throw new Error('XTAL_APP_URL must be a local address');
const LOG = process.env.XTAL_APP_LOG ?? '';

let c: pg.Client;
let admin: SupabaseClient;
before(async () => {
  if (!APP) return;
  c = await connect();
  const { API_URL, SERVICE_ROLE_KEY } = local();
  admin = createClient(API_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false } });
});
after(closeAll);

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const newCode = () => randomBytes(24).toString('base64url'); // 32 characters, as the four existing ones
const newToken = () => randomBytes(32).toString('hex').toUpperCase();
const jar = (setCookies: string[]) => setCookies.map((s) => s.split(';')[0]).filter((kv) => !/=$/.test(kv)).join('; ');
const ip = () => `10.5.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
async function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  const r = await fetch(APP + path, { method: 'POST', body: JSON.stringify(body),
    headers: { 'content-type': 'application/json', origin: APP, 'x-forwarded-for': ip(), ...headers } });
  const text = await r.text();
  return { status: r.status, text, body: text ? JSON.parse(text) : null, cookies: r.headers.getSetCookie() };
}
async function get(path: string, cookie: string) {
  const r = await fetch(APP + path, { headers: { cookie } });
  return { status: r.status, body: await r.json() };
}

type Beta = { slot: number; username: string; code: string; token: string };
// The world as production has it: an open beta season ending at the (test-shifted) cutoff, tickers, no beta rows.
async function world(betaEnd: Date) {
  await wipe(c);
  await c.query(`delete from xtal_private.beta_accounts`);
  await c.query(`delete from xtal_private.beta_additions`);
  await setLaunchClock(c, betaEnd, new Date(betaEnd.getTime() + 3600e3));
  await stageTickers(c, 3);
  await c.query(`select xtal_private.admin_start_first_season($1)`, [betaEnd]);
}
// One of the original four, provisioned the way the bootstrap does (slot, Auth user via the admin API, code digest).
async function original(slot: number): Promise<Beta> {
  const username = `beta${slot}_${randomBytes(4).toString('hex')}`;
  const token = newToken(), code = newCode();
  await c.query(`select public.server_prepare_beta_slot($1::smallint, $2, $3)`, [slot, username, sha(token)]);
  const made = await admin.auth.admin.createUser({ email: `${username}@xtal.local`, password: code, email_confirm: true, user_metadata: { username, invite_code: token } });
  assert.equal(made.error, null);
  await c.query(`update xtal_private.beta_accounts set login_code_digest = $1 where slot = $2`, [sha(code), slot]);
  return { slot, username, code, token };
}
const fiveRequest = (operatorToken: string, username: string, code: string, token: string, slot: unknown = 5) =>
  ({ token: operatorToken, account: { slot, username, password: code, registrationToken: token } });
async function arm(username = 'unctest') {
  const operator = newToken();
  await c.query(`insert into xtal_private.beta_additions(token_digest, slot, username) values ($1, 5, $2)`, [sha(operator), username]);
  return operator;
}
const rowsOneToFour = async () => (await c.query(`select md5(coalesce(string_agg(b::text, '|' order by slot), '')) h, count(*)::int n from xtal_private.beta_accounts b where slot <= 4`)).rows[0];
const authCount = async () => Number((await c.query(`select count(*) n from auth.users`)).rows[0].n);
const leaked = (secrets: string[], ...texts: string[]) => secrets.filter((s) => texts.some((t) => t.includes(s)));
const appLog = () => (LOG && existsSync(LOG) ? readFileSync(LOG, 'utf8') : '');

test('capacity: slots 1-5 are valid, 0 and 6 are not; the existing prepare function accepts slot 5', { skip }, async () => {
  await world(new Date(Date.now() + 3600e3));
  const ck = await c.query(`select pg_get_constraintdef(oid) d from pg_constraint where conrelid = 'xtal_private.beta_accounts'::regclass and contype = 'c' and conname = 'beta_accounts_slot_check'`);
  assert.match(ck.rows[0].d, /slot >= 1.*slot <= 5/);
  for (const s of [0, 6]) {
    const r = await admin.rpc('server_prepare_beta_slot', { p_slot: s, p_username: `x_slot_${s}`, p_token_digest: sha('t' + s) });
    assert.match(r.error?.message ?? '', /INVALID_BETA_SLOT/, `slot ${s}`);
  }
  assert.equal((await admin.rpc('server_prepare_beta_slot', { p_slot: 5, p_username: 'slot_five_probe', p_token_digest: sha('t5') })).error, null);
  assert.equal(Number((await c.query(`select count(*) n from xtal_private.beta_accounts`)).rows[0].n), 1);
});

test('the addition route refuses anything but the exact armed request, and changes nothing when it does', { skip }, async () => {
  await world(new Date(Date.now() + 3600e3));
  for (let s = 1; s <= 4; s++) await original(s);
  const operator = await arm('unctest');
  const code = newCode(), token = newToken();
  const before1 = await rowsOneToFour();
  const users = await authCount();
  const rows = Number((await c.query(`select count(*) n from xtal_private.beta_accounts`)).rows[0].n);
  const bad: Array<[string, unknown]> = [
    ['no body fields', {}],
    ['wrong operator token', fiveRequest(newToken(), 'unctest', code, token)],
    ['right token, other username', fiveRequest(operator, 'someone_else', code, token)],
    ['slot 4', fiveRequest(operator, 'unctest', code, token, 4)],
    ['slot 6', fiveRequest(operator, 'unctest', code, token, 6)],
    ['short code', fiveRequest(operator, 'unctest', 'short', token)],
    ['lower-case registration token', fiveRequest(operator, 'unctest', code, token.toLowerCase())],
    ['bad username', fiveRequest(operator, 'Not Valid!', code, token)],
    ['lower-case operator token', fiveRequest(operator.toLowerCase(), 'unctest', code, token)],
  ];
  for (const [label, body] of bad) {
    const r = await post('/api/xtal/beta-add', body);
    assert.deepEqual([r.status, r.body], [400, { ok: false }], label);
  }
  const notJson = await fetch(APP + '/api/xtal/beta-add', { method: 'POST', body: 'x', headers: { 'content-type': 'text/plain' } });
  assert.equal(notJson.status, 400);
  assert.deepEqual(await rowsOneToFour(), before1);
  assert.equal(await authCount(), users);
  assert.equal(Number((await c.query(`select count(*) n from xtal_private.beta_accounts`)).rows[0].n), rows, 'nothing was even prepared');
});

test('fifth account: created through the Auth admin API, signs in by code, trades, and the other four are untouched', { skip }, async () => {
  await world(new Date(Date.now() + 3600e3));
  const four: Beta[] = [];
  for (let s = 1; s <= 4; s++) four.push(await original(s));
  const operator = await arm('unctest');
  const code = newCode(), token = newToken();
  const before1 = await rowsOneToFour();
  const added = await post('/api/xtal/beta-add', fiveRequest(operator, 'unctest', code, token));
  assert.deepEqual([added.status, added.body], [200, { ok: true }]);
  assert.deepEqual(await rowsOneToFour(), before1, 'rows 1-4 byte-identical');
  const five = (await c.query(`select b.*, (select id from public.seasons where status = 'open') season from xtal_private.beta_accounts b where slot = 5`)).rows[0];
  assert.equal(five.username, 'unctest');
  assert.ok(five.user_id);
  assert.equal(five.login_code_digest, sha(code));
  assert.equal(String(five.season_id), String(five.season), 'registered in the open beta season');
  assert.equal(five.scrubbed_at, null);
  const profile = (await c.query(`select username from public.profiles where user_id = $1`, [five.user_id])).rows[0];
  assert.equal(profile.username, 'unctest');
  const wallet = (await c.query(`select cash::text from public.wallets where user_id = $1`, [five.user_id])).rows[0];
  assert.equal(wallet.cash, '10000');
  assert.equal(Number((await c.query(`select count(*) n from xtal_private.launch_queue`)).rows[0].n), 0, 'beta is never queued');
  assert.equal(Number((await c.query(`select completed_at is not null c from xtal_private.beta_additions`)).rows.length), 1);

  // The code signs in; it is a beta account with market access.
  const login = await post('/api/xtal/beta-sign-in', { code });
  assert.deepEqual([login.status, login.body], [200, { v: 1, signedIn: true }]);
  const cookie = jar(login.cookies);
  const q = await post('/api/xtal/queue', {}, { cookie });
  assert.deepEqual([q.body.queue.beta, q.body.queue.admitted], [true, true]);
  const snap = await get('/api/xtal/snapshot', cookie);
  assert.equal(snap.status, 200);
  const coin = snap.body.snapshot.tickers[0].id;
  const t = await post('/api/xtal/trade', { tickerId: coin, side: 'buy', amount: '1000' }, { cookie });
  assert.equal(t.status, 200, t.text);
  assert.deepEqual((await c.query(`select xtal_private.check_invariants() v`)).rows[0].v, []);
  // The original four still sign in with their own codes.
  for (const b of four) {
    const r = await post('/api/xtal/beta-sign-in', { code: b.code });
    assert.equal(r.status, 200, `slot ${b.slot}`);
  }
  // Run again with the same request: a no-op that still answers ok.
  const users = await authCount();
  const again = await post('/api/xtal/beta-add', fiveRequest(operator, 'unctest', code, token));
  assert.deepEqual([again.status, again.body], [200, { ok: true }]);
  assert.equal(await authCount(), users);
  // No secret in any response, and none in the app's log.
  const log = appLog();
  assert.deepEqual(leaked([code, token, operator], added.text, again.text, login.text, q.text), []);
  if (LOG) assert.deepEqual(leaked([code, token, operator], log), [], 'app log is free of the code and tokens');
  assert.equal(/unctest@xtal\.local/.test(added.text + login.text + q.text), false, 'internal address never echoed');
});

test('partial failures: a crash after the Auth user exists, a disagreeing code, and a failed creation all end in a usable account or none', { skip }, async () => {
  await world(new Date(Date.now() + 3600e3));
  for (let s = 1; s <= 4; s++) await original(s);

  // (a) The Auth user was created and the process died before a code digest was stored (with a different password).
  const opA = await arm('unctest');
  const codeA = newCode(), tokenA = newToken(), staleCode = newCode();
  await c.query(`select public.server_prepare_beta_slot(5::smallint, 'unctest', $1)`, [sha(tokenA)]);
  const made = await admin.auth.admin.createUser({ email: 'unctest@xtal.local', password: staleCode, email_confirm: true, user_metadata: { username: 'unctest', invite_code: tokenA } });
  assert.equal(made.error, null);
  const resumed = await post('/api/xtal/beta-add', fiveRequest(opA, 'unctest', codeA, tokenA));
  assert.deepEqual([resumed.status, resumed.body], [200, { ok: true }]);
  assert.equal((await post('/api/xtal/beta-sign-in', { code: codeA })).status, 200, 'the registered code works');
  assert.equal((await post('/api/xtal/beta-sign-in', { code: staleCode })).status, 400, 'the abandoned password does not');
  const direct = createClient(local().API_URL, local().ANON_KEY, { auth: { persistSession: false } });
  assert.ok((await direct.auth.signInWithPassword({ email: 'unctest@xtal.local', password: staleCode })).error, 'nor does it work against Auth directly');
  assert.equal(Number((await c.query(`select count(*) n from auth.users where email = 'unctest@xtal.local'`)).rows[0].n), 1, 'one Auth user');

  // (b) A digest for code B is stored but the request was never finished; a retry with code C must not overwrite it.
  await world(new Date(Date.now() + 3600e3));
  for (let s = 1; s <= 4; s++) await original(s);
  const opB = await arm('unctest');
  const codeB = newCode(), codeC = newCode(), tokenB = newToken();
  await c.query(`select public.server_prepare_beta_slot(5::smallint, 'unctest', $1)`, [sha(tokenB)]);
  assert.equal((await admin.auth.admin.createUser({ email: 'unctest@xtal.local', password: codeB, email_confirm: true, user_metadata: { username: 'unctest', invite_code: tokenB } })).error, null);
  await c.query(`update xtal_private.beta_accounts set login_code_digest = $1 where slot = 5`, [sha(codeB)]);
  const refused = await post('/api/xtal/beta-add', fiveRequest(opB, 'unctest', codeC, tokenB));
  assert.deepEqual([refused.status, refused.body], [400, { ok: false }]);
  assert.equal((await c.query(`select login_code_digest d from xtal_private.beta_accounts where slot = 5`)).rows[0].d, sha(codeB), 'not overwritten');
  assert.equal((await post('/api/xtal/beta-sign-in', { code: codeB })).status, 200, 'the stored code still works');
  assert.equal((await c.query(`select completed_at from xtal_private.beta_additions`)).rows[0].completed_at, null, 'not marked finished');
  const finished = await post('/api/xtal/beta-add', fiveRequest(opB, 'unctest', codeB, tokenB));
  assert.deepEqual([finished.status, finished.body], [200, { ok: true }]);

  // (c) Auth creation fails (the open season does not end at the beta cutoff): nothing half-made, and the same request succeeds once it can.
  await world(new Date(Date.now() + 3600e3));
  for (let s = 1; s <= 4; s++) await original(s);
  const opC = await arm('unctest');
  const codeD = newCode(), tokenD = newToken();
  await c.query(`update public.seasons set ends_at = ends_at + interval '1 hour' where status = 'open'`);
  const users = await authCount();
  const failed = await post('/api/xtal/beta-add', fiveRequest(opC, 'unctest', codeD, tokenD));
  assert.deepEqual([failed.status, failed.body], [400, { ok: false }]);
  assert.equal(await authCount(), users, 'no Auth user was left behind');
  assert.equal(Number((await c.query(`select count(*) n from public.profiles where username = 'unctest'`)).rows[0].n), 0);
  assert.equal((await post('/api/xtal/beta-sign-in', { code: codeD })).status, 400, 'no half-working login');
  assert.deepEqual(leaked([codeD, tokenD, opC], failed.text), []);
  await c.query(`update public.seasons set ends_at = ends_at - interval '1 hour' where status = 'open'`);
  const retry = await post('/api/xtal/beta-add', fiveRequest(opC, 'unctest', codeD, tokenD));
  assert.deepEqual([retry.status, retry.body], [200, { ok: true }]);
  assert.equal((await post('/api/xtal/beta-sign-in', { code: codeD })).status, 200);
  if (LOG) assert.deepEqual(leaked([codeA, staleCode, codeB, codeC, codeD, tokenA, tokenB, tokenD, opA, opB, opC], appLog()), [], 'app log is free of every code and token used');
});

test('cutoff: the fifth account is refused like the other four, then scrubbed and removed from Auth by the existing cleanup', { skip }, async () => {
  const betaEnd = new Date(Date.now() + 40_000);
  await world(betaEnd);
  const four: Beta[] = [];
  for (let s = 1; s <= 4; s++) four.push(await original(s));
  const operator = await arm('unctest');
  const code = newCode(), token = newToken();
  assert.equal((await post('/api/xtal/beta-add', fiveRequest(operator, 'unctest', code, token))).status, 200);
  const all = [...four.map((b) => b.code), code];
  const cookies: string[] = [];
  for (const k of all) {
    const r = await post('/api/xtal/beta-sign-in', { code: k });
    assert.equal(r.status, 200);
    cookies.push(jar(r.cookies));
    assert.equal((await get('/api/xtal/snapshot', jar(r.cookies))).status, 200);
  }
  const ids = (await c.query(`select user_id from xtal_private.beta_accounts order by slot`)).rows.map((r) => r.user_id as string);
  assert.equal(ids.length, 5);

  await new Promise((r) => setTimeout(r, Math.max(0, betaEnd.getTime() - Date.now() + 700)));
  for (const [i, cookie] of cookies.entries()) {
    assert.equal((await get('/api/xtal/snapshot', cookie)).status, 409, `slot ${i + 1} session refused after the cutoff`);
    assert.equal((await post('/api/xtal/queue', {}, { cookie })).body.queue.admitted, false);
    assert.equal((await post('/api/xtal/beta-sign-in', { code: all[i] })).status, 400, `slot ${i + 1} code refused after the cutoff`);
    const t = await post('/api/xtal/trade', { tickerId: '1', side: 'buy', amount: '1000' }, { cookie });
    assert.ok(t.status >= 400, `slot ${i + 1} cannot trade`);
  }
  // The existing database scrub covers every registered account, including slot 5.
  await c.query(`select xtal_private.scrub_expired_beta()`);
  const scrubbed = (await c.query(`select slot, scrubbed_at is not null s, username, login_code_digest is null nodigest from xtal_private.beta_accounts order by slot`)).rows;
  assert.deepEqual(scrubbed.map((r) => [r.slot, r.s, r.username, r.nodigest]), [1, 2, 3, 4, 5].map((s) => [s, true, `retired_${s}`, true]));
  const names = (await c.query(`select username from public.profiles where user_id = $1`, [ids[4]])).rows[0].username;
  assert.match(names, /^removed_/, 'the fifth profile name is gone');
  // The existing cleanup route removes every Auth user, retries safely, and records it.
  const auth = { authorization: `Bearer ${process.env.CRON_SECRET ?? ''}` };
  const run = async () => (await fetch(APP + '/api/cron/beta-cleanup', { headers: auth })).status;
  assert.equal(await run(), 200);
  assert.equal(await run(), 200, 'repeat is safe');
  const left = await c.query(`select count(*)::int n from auth.users where id = any($1::uuid[])`, [ids]);
  assert.equal(left.rows[0].n, 0, 'all five Auth users deleted');
  const done = (await c.query(`select count(*)::int n from xtal_private.beta_accounts where auth_deleted_at is not null`)).rows[0].n;
  assert.equal(done, 5);
  // A fresh addition after the cutoff is refused outright: nothing is prepared and no Auth user appears.
  await c.query(`delete from xtal_private.beta_additions`);
  const lateOperator = await arm('unctest');
  const users = await authCount();
  const late = await post('/api/xtal/beta-add', fiveRequest(lateOperator, 'unctest', newCode(), newToken()));
  assert.deepEqual([late.status, late.body], [400, { ok: false }]);
  assert.equal(await authCount(), users, 'nothing created after the cutoff');
});
