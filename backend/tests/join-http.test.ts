// Join, sign-in and session behavior through the real Next.js routes.
// Needs the app running against the local stack:  XTAL_APP_URL=http://127.0.0.1:3100 npm test
// Skipped when XTAL_APP_URL is unset; refuses any non-local address.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { addCode, admit, closeAll, connect, freshSeason, invariants } from './helpers.ts';

const APP = process.env.XTAL_APP_URL ?? '';
const skip = APP ? false : 'set XTAL_APP_URL to the local app to run route tests';
if (APP && !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(APP)) throw new Error('XTAL_APP_URL must be a local address');

let c: pg.Client;
before(async () => { if (APP) c = await connect(); });
after(closeAll);
beforeEach(async () => { if (APP) await freshSeason(c); });

const PASSWORD = 'route-test-pass-9';
type Res = { status: number; body: any; text: string; cookies: string[] };

// Each call uses its own client address unless one is given, so rate limits do not interfere.
async function post(path: string, body: unknown, opts: { ip?: string; origin?: string; cookie?: string } = {}): Promise<Res> {
  const r = await fetch(APP + path, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: opts.origin ?? APP,
      'x-forwarded-for': opts.ip ?? `10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`,
      ...(opts.cookie ? { cookie: opts.cookie } : {}),
    },
    body: JSON.stringify(body),
  });
  const text = await r.text();
  return { status: r.status, body: JSON.parse(text), text, cookies: r.headers.getSetCookie() };
}
async function get(path: string, cookie?: string) {
  const r = await fetch(APP + path, { headers: cookie ? { cookie } : {} });
  return { status: r.status, body: await r.json() };
}
// Cookie header from Set-Cookie lines, skipping cleared cookies.
const jar = (setCookies: string[]) => setCookies.map((s) => s.split(';')[0]).filter((kv) => !/=$/.test(kv)).join('; ');
const joinBody = (username: string, code: string) => ({ username, password: PASSWORD, code });
const used = async (code: string) => (await c.query('select used_by from public.invite_codes where code = $1', [code])).rows[0].used_by !== null;
const users = async () => Number((await c.query('select count(*) n from auth.users')).rows[0].n);
const GENERIC = '{"v":1,"error":{"code":"INVALID_OR_USED_CODE"}}';
// A joined player waits in the launch queue; this is the state the admission job leaves after opening.
const admitName = async (username: string) =>
  admit(c, (await c.query('select user_id from public.profiles where username = $1', [username])).rows[0].user_id);

test('join creates the account, signs in with HttpOnly cookies, and the session authorizes reads', { skip }, async () => {
  const code = await addCode(c);
  const r = await post('/api/xtal/join', joinBody('  Route_Kid ', code.toLowerCase()));
  assert.equal(r.status, 200);
  await admitName('route_kid');
  assert.deepEqual(r.body, { v: 1, joined: true, signedIn: true, username: 'route_kid' });
  assert.equal(r.text.includes('xtal.local'), false, 'internal email never returned');
  const auth = r.cookies.filter((s) => s.startsWith('sb-'));
  assert.ok(auth.length > 0);
  for (const s of auth) assert.match(s, /HttpOnly/i);
  assert.match(auth[0], /SameSite=Lax/i);
  const chartRes = await get(`/api/xtal/chart?ticker=${(await c.query('select min(id) id from public.tickers')).rows[0].id}&minutes=60`, jar(r.cookies));
  assert.equal(chartRes.status, 200);
  assert.ok(Array.isArray(chartRes.body.chart.points));
  assert.equal((await get('/api/xtal/chart?ticker=1&minutes=15', jar(r.cookies))).status, 400);
  const profile = await get('/api/xtal/profile', jar(r.cookies));
  assert.equal(profile.status, 200);
  assert.equal(profile.body.profile.username, 'route_kid');
  // Contract: every integer is a string, including leaderboard ranks.
  const snap = await get('/api/xtal/snapshot', jar(r.cookies));
  assert.equal(snap.status, 200);
  assert.ok(snap.body.leaderboard.length > 0);
  for (const row of snap.body.leaderboard) assert.equal(typeof row.rank, 'string');
  const board = await get('/api/xtal/leaderboard', jar(r.cookies));
  for (const row of board.body.leaderboard) assert.equal(typeof row.rank, 'string');
  assert.equal(JSON.stringify(profile.body).includes('xtal.local'), false);
  assert.equal(await used(code), true);
  assert.deepEqual(await invariants(c), []);
});

test('signed-out and forged sessions are rejected by the server', { skip }, async () => {
  const reads = ['/api/xtal/profile', '/api/xtal/snapshot', '/api/xtal/market', '/api/xtal/leaderboard',
                 '/api/xtal/trades', '/api/xtal/ticks?ticker=1', '/api/xtal/chart?ticker=1&minutes=60'];
  for (const path of reads) assert.equal((await get(path)).status, 401, `${path} signed out`);
  assert.equal((await get('/api/xtal/profile', 'sb-127-auth-token=base64-eyJmYWtlIjoidHJ1ZSJ9')).status, 401);
  // A well-formed session whose JWT is not signed by Supabase: read routes skip the Auth server,
  // so PostgREST's signature check must still turn it into 401 (never data, never 5xx).
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const jwt = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: randomUUID(), role: 'authenticated', aud: 'authenticated',
    exp: Math.floor(Date.now() / 1000) + 3600 })}.${b64('not-a-real-signature')}`;
  const forged = 'sb-127-auth-token=base64-' + b64({ access_token: jwt, refresh_token: 'forged', token_type: 'bearer',
    expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: randomUUID() } });
  for (const path of reads) assert.equal((await get(path, forged)).status, 401, `${path} forged JWT`);
});

test('unknown, malformed and used codes all get the identical generic response', { skip }, async () => {
  const code = await addCode(c);
  assert.equal((await post('/api/xtal/join', joinBody('first_one', code))).status, 200);
  const before = await users();
  const responses = [
    await post('/api/xtal/join', joinBody('second_one', code)),        // used
    await post('/api/xtal/join', joinBody('third_one', 'ZZZZZZZZ')),   // unknown
    await post('/api/xtal/join', joinBody('fourth_one', 'O0I1O0I1')),  // excluded characters
    await post('/api/xtal/join', joinBody('fifth_one', '')),           // missing
    await post('/api/xtal/join', { username: 'sixth_one', password: 'short', code: await addCode(c) }),
  ];
  for (const r of responses) {
    assert.equal(r.status, 400);
    assert.equal(r.text, GENERIC);
    assert.equal(r.cookies.length, 0);
  }
  assert.equal(await users(), before);
});

test('a taken username gets the generic response, keeps the code unused, and a retry with a new name works', { skip }, async () => {
  assert.equal((await post('/api/xtal/join', joinBody('same_name', await addCode(c)))).status, 200);
  const code = await addCode(c);
  const taken = await post('/api/xtal/join', joinBody('SAME_NAME', code));
  assert.equal(taken.text, GENERIC);
  assert.equal(await used(code), false);
  // Retrying the identical request is still rejected; nothing is half-created.
  assert.equal((await post('/api/xtal/join', joinBody('same_name', code))).text, GENERIC);
  assert.equal((await post('/api/xtal/join', joinBody('other_name', code))).status, 200);
  assert.equal(await users(), 2);
});

test('retrying a join that already succeeded is rejected generically; signing in works', { skip }, async () => {
  const code = await addCode(c);
  assert.equal((await post('/api/xtal/join', joinBody('retry_kid', code))).status, 200);
  assert.equal((await post('/api/xtal/join', joinBody('retry_kid', code))).text, GENERIC);
  const s = await post('/api/xtal/sign-in', { username: 'retry_kid', password: PASSWORD });
  assert.equal(s.status, 200);
  assert.equal(await users(), 1);
});

test('concurrent route joins with one code create exactly one account', { skip }, async () => {
  const code = await addCode(c);
  const results = await Promise.all(Array.from({ length: 8 }, (_, i) => post('/api/xtal/join', joinBody(`rush_${i}`, code))));
  assert.equal(results.filter((r) => r.status === 200).length, 1);
  for (const r of results.filter((x) => x.status !== 200)) assert.equal(r.text, GENERIC);
  assert.equal(await users(), 1);
  assert.deepEqual(await invariants(c), []);
});

test('cross-site join requests are rejected before anything happens', { skip }, async () => {
  const code = await addCode(c);
  const r = await post('/api/xtal/join', joinBody('cross_site', code), { origin: 'https://attacker.example' });
  assert.equal(r.text, GENERIC);
  assert.equal(await used(code), false);
  assert.equal(Number((await c.query('select count(*) n from xtal_private.join_attempts')).rows[0].n), 0);
});

test('per-IP rate limit: after the limit even a valid code is refused; another IP is unaffected', { skip }, async () => {
  await c.query(`update public.config set value = 3 where key = 'JOIN_RATE_LIMIT'`);
  const ip = '203.0.113.7';
  for (let i = 0; i < 3; i++) assert.equal((await post('/api/xtal/join', joinBody('guess', 'ZZZZZZZZ'), { ip })).text, GENERIC);
  const code = await addCode(c);
  assert.equal((await post('/api/xtal/join', joinBody('limited', code), { ip })).text, GENERIC);
  assert.equal(await used(code), false);
  assert.equal((await post('/api/xtal/join', joinBody('limited', code), { ip: '203.0.113.8' })).status, 200);
  // Raw addresses are never stored.
  const stored = (await c.query('select ip_hash from xtal_private.join_attempts')).rows.map((r) => r.ip_hash as string);
  assert.ok(stored.every((h) => /^[0-9a-f]{64}$/.test(h) && !h.includes('203')));
});

test('a database failure during join returns the generic response, creates nothing, and a retry succeeds', { skip }, async () => {
  const code = await addCode(c);
  const original = (await c.query(`select pg_get_functiondef('xtal_private.grant_wallet(uuid, bigint)'::regprocedure) d`)).rows[0].d;
  await c.query(`create or replace function xtal_private.grant_wallet(p_user_id uuid, p_season_id bigint) returns boolean
                 language plpgsql set search_path = '' as $$ begin raise exception 'injected failure'; end $$`);
  let failed: Res;
  try {
    failed = await post('/api/xtal/join', joinBody('db_fail', code));
  } finally {
    await c.query(original);
  }
  assert.equal(failed.text, GENERIC);
  assert.equal(failed.cookies.length, 0);
  assert.equal(await users(), 0);
  assert.equal(await used(code), false);
  assert.equal((await post('/api/xtal/join', joinBody('db_fail', code))).status, 200);
});

test('sign-in: wrong password and unknown username are indistinguishable; sign-out ends the session', { skip }, async () => {
  assert.equal((await post('/api/xtal/join', joinBody('signer', await addCode(c)))).status, 200);
  await admitName('signer');
  const wrong = await post('/api/xtal/sign-in', { username: 'signer', password: 'not-the-password' });
  const unknown = await post('/api/xtal/sign-in', { username: `nobody_${randomUUID().slice(0, 6)}`, password: PASSWORD });
  assert.equal(wrong.status, 400);
  assert.equal(wrong.text, unknown.text);
  const ok = await post('/api/xtal/sign-in', { username: 'SIGNER', password: PASSWORD });
  assert.equal(ok.status, 200);
  const cookie = jar(ok.cookies);
  assert.equal((await get('/api/xtal/profile', cookie)).status, 200);
  const out = await post('/api/xtal/sign-out', {}, { cookie });
  assert.equal(out.status, 200);
  assert.equal((await get('/api/xtal/profile', jar(out.cookies))).status, 401);
  // The old cookie can no longer refresh, and its still-unexpired access token is refused too: sign-out deletes
  // the Auth session and the launch gate requires a live one. The gate answers 409 SEASON_CLOSED, not 401.
  const reused = await get('/api/xtal/profile', cookie);
  assert.notEqual(reused.status, 200);
  console.log(`# old access token after sign-out: ${reused.status} ${JSON.stringify(reused.body)}`);
});

test('sign-in keeps an HttpOnly browser token and records it; a suspended account gets 403 from /trade', { skip }, async () => {
  const code = await addCode(c);
  const joined = await post('/api/xtal/join', joinBody('flag_kid', code));
  assert.equal(joined.status, 200);
  await admitName('flag_kid');
  const browser = joined.cookies.find((s) => s.startsWith('xtal_b='));
  assert.ok(browser, 'browser token set');
  assert.match(browser!, /HttpOnly/i);
  const token = browser!.split(';')[0].slice('xtal_b='.length);
  const signedIn = await post('/api/xtal/sign-in', { username: 'flag_kid', password: PASSWORD }, { cookie: `xtal_b=${token}` });
  assert.equal(signedIn.status, 200);
  assert.equal(signedIn.cookies.some((s) => s.startsWith('xtal_b=')), false, 'an existing token is kept, not replaced');
  const row = (await c.query(`select times, browser_hash from xtal_private.browser_signins b join public.profiles p on p.user_id = b.user_id
                               where p.username = 'flag_kid'`)).rows;
  assert.equal(row.length, 1);
  assert.equal(row[0].times, 2);
  assert.notEqual(row[0].browser_hash, token, 'only a keyed hash is stored');
  await c.query(`update public.profiles set suspended_at = now() where username = 'flag_kid'`);
  const t = (await c.query('select min(id)::text id from public.tickers')).rows[0].id;
  const r = await post('/api/xtal/trade', { tickerId: t, side: 'buy', amount: '500' }, { cookie: jar(signedIn.cookies) });
  assert.equal(r.status, 403);
  assert.equal(r.body.error.code, 'ACCOUNT_SUSPENDED');
});

test('/leaderboard sort: trades and return; invalid sort is 400', { skip }, async () => {
  const code = await addCode(c);
  const joined = await post('/api/xtal/join', joinBody('sort_kid', code));
  assert.equal(joined.status, 200);
  await admitName('sort_kid');
  const cookie = jar(joined.cookies);
  const t = (await c.query('select min(id)::text id from public.tickers')).rows[0].id;
  assert.equal((await post('/api/xtal/trade', { tickerId: t, side: 'buy', amount: '500' }, { cookie })).status, 200);
  const byTrades = await get('/api/xtal/leaderboard?sort=trades', cookie);
  assert.equal(byTrades.status, 200);
  assert.equal(byTrades.body.sort, 'trades');
  const me = byTrades.body.leaderboard.find((r: any) => r.username === 'sort_kid');
  assert.deepEqual([typeof me.rank, me.trades, me.is_you], ['string', '1', true]);
  assert.equal((await get('/api/xtal/leaderboard', cookie)).body.sort, 'return');
  const bad = await get('/api/xtal/leaderboard?sort=wealth', cookie);
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error.code, 'INVALID_SORT');
});
