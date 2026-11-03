// Prism link end to end: real accounts and sessions, the real /link/prism/start, /link/prism, /api/xtal/prism
// and cleanup cron routes, against a local FAKE Prism that follows docs/PRISM_LINK.md (exact redirect_uri,
// client secret fingerprint, PKCE S256, one-time codes, Bearer key checks, unlink).
// Needs the app running against the local stack with PRISM_BASE_URL pointing at the fake:
//   PRISM_BASE_URL=http://127.0.0.1:$PRISM_FAKE_PORT PRISM_CLIENT_ID=xtal-dev PRISM_CLIENT_SECRET=$PRISM_FAKE_SECRET
//   PRISM_REDIRECT_URI=$XTAL_APP_URL/link/prism PRISM_KEY_ENCRYPTION_KEY=<32 random bytes, base64url>
// and the test with XTAL_APP_URL, PRISM_FAKE_PORT, PRISM_FAKE_SECRET, CRON_SECRET. Skipped otherwise; local only.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import type pg from 'pg';
import { addCode, admit, closeAll, connect, freshSeason } from './helpers.ts';

const APP = process.env.XTAL_APP_URL ?? '';
const PORT = Number(process.env.PRISM_FAKE_PORT ?? 0);
const SECRET = process.env.PRISM_FAKE_SECRET ?? '';
const CRON = process.env.CRON_SECRET ?? '';
const skip = APP && PORT && SECRET && CRON ? false : 'set XTAL_APP_URL, PRISM_FAKE_PORT, PRISM_FAKE_SECRET and CRON_SECRET to run';
if (APP && !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(APP)) throw new Error('XTAL_APP_URL must be a local address');
const REDIRECT = `${APP}/link/prism`;
const b64u = (b: Buffer) => b.toString('base64url');
const sha = (s: string) => createHash('sha256').update(s).digest();

// ---- fake Prism -------------------------------------------------------------------------------------
type Mode = 'allow' | 'cancel' | 'already' | 'bad_token' | 'down';
const fake = {
  mode: 'allow' as Mode,
  username: 'gabe_test',
  codes: new Map<string, { challenge: string; used: boolean; username: string }>(),
  keys: new Map<string, { linkId: string; username: string; alive: boolean }>(),
  unlinkCalls: 0,
  tokenCalls: 0,
  lastLinkQuery: null as URLSearchParams | null,
};
let server: Server;
function send(res: import('node:http').ServerResponse, status: number, body?: unknown, headers: Record<string, string> = {}) {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(body === undefined ? '' : JSON.stringify(body));
}
async function body(req: import('node:http').IncomingMessage): Promise<any> {
  let s = '';
  for await (const chunk of req) s += chunk;
  try { return JSON.parse(s); } catch { return null; }
}
function startFake() {
  server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${PORT}`);
    if (url.pathname === '/link' && req.method === 'GET') {
      const q = url.searchParams;
      fake.lastLinkQuery = q;
      if (q.get('client_id') !== 'xtal-dev' || q.get('redirect_uri') !== REDIRECT) return send(res, 400, { error: 'unknown client' });
      const state = q.get('state') ?? '';
      const back = (params: Record<string, string>) => send(res, 302, undefined, { location: `${REDIRECT}?${new URLSearchParams({ ...params, state })}` });
      if (q.get('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(q.get('code_challenge') ?? '') || !state) return back({ error: 'invalid_request' });
      if (fake.mode === 'cancel') return back({ error: 'access_denied' });
      if (fake.mode === 'already') return back({ error: 'already_linked' });
      const code = b64u(randomBytes(24));
      fake.codes.set(code, { challenge: q.get('code_challenge')!, used: false, username: fake.username });
      return back({ code });
    }
    if (url.pathname === '/api/link') {
      if (fake.mode === 'down') return send(res, 503, { error: 'down' });
      const auth = req.headers.authorization ?? '';
      if (req.method === 'GET') {
        const k = fake.keys.get(auth.replace(/^Bearer /, ''));
        return k?.alive ? send(res, 200, { linkId: k.linkId, username: k.username }) : send(res, 401, { error: 'invalid_key' });
      }
      const b = await body(req);
      if (b?.action === 'unlink') {
        fake.unlinkCalls++;
        const k = fake.keys.get(auth.replace(/^Bearer /, ''));
        if (!k) return send(res, 401, { error: 'invalid_key' });
        k.alive = false;
        return send(res, 200, { ok: true });
      }
      if (b?.action === 'token') {
        fake.tokenCalls++;
        if (b.client_id !== 'xtal-dev' || !sha(String(b.client_secret)).equals(sha(SECRET))) return send(res, 401, { error: 'invalid_client' });
        const entry = fake.codes.get(String(b.code));
        const ok = fake.mode !== 'bad_token' && entry && !entry.used && b.redirect_uri === REDIRECT &&
          b64u(sha(String(b.code_verifier))) === entry.challenge;
        if (entry) entry.used = true;
        if (!ok) return send(res, 400, { error: 'invalid_grant' });
        const key = 'plk_' + b64u(randomBytes(32)), linkId = 'lnk_' + b64u(randomBytes(12));
        fake.keys.set(key, { linkId, username: entry!.username, alive: true });
        return send(res, 200, { key, linkId, username: entry!.username });
      }
      return send(res, 400, { error: 'invalid_request' });
    }
    send(res, 404, { error: 'not found' });
  });
  return new Promise<void>((ok) => server.listen(PORT, '127.0.0.1', ok));
}

// ---- XTAL side --------------------------------------------------------------------------------------
let c: pg.Client;
before(async () => { if (!skip) { c = await connect(); await startFake(); } });
after(async () => { await closeAll(); server?.close(); });
beforeEach(async () => {
  if (skip) return;
  await freshSeason(c, 2);
  Object.assign(fake, { mode: 'allow', username: 'gabe_test', unlinkCalls: 0, tokenCalls: 0, lastLinkQuery: null });
  fake.codes.clear();
  fake.keys.clear();
});

const PASSWORD = 'prism-route-pass-9';
type Jar = Map<string, string>;
const cookieHeader = (jar: Jar) => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
function absorb(jar: Jar, res: Response) {
  for (const sc of res.headers.getSetCookie()) {
    const [kv] = sc.split(';');
    const i = kv.indexOf('=');
    const k = kv.slice(0, i), v = kv.slice(i + 1);
    if (!v || /max-age=0/i.test(sc)) jar.delete(k); else jar.set(k, v);
  }
}
async function player(username: string) {
  const r = await fetch(APP + '/api/xtal/join', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: APP, 'x-forwarded-for': `10.6.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` },
    body: JSON.stringify({ username, password: PASSWORD, code: await addCode(c) }),
  });
  assert.equal(r.status, 200, await r.clone().text());
  const id = (await c.query('select user_id from public.profiles where username = $1', [username])).rows[0].user_id;
  await admit(c, id);
  const jar: Jar = new Map();
  absorb(jar, r);
  return { id, jar };
}
async function go(jar: Jar, url: string, init: RequestInit = {}) {
  const r = await fetch(url, { ...init, redirect: 'manual', headers: { ...(init.headers ?? {}), cookie: cookieHeader(jar) } });
  if (url.startsWith(APP)) absorb(jar, r);
  return r;
}
// The Settings button's request: the server answers {location} (Prism's Allow page or a Settings result).
async function startLink(jar: Jar, origin = APP) {
  const r = await go(jar, APP + '/link/prism/start', { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: '{}' });
  const location = r.status === 200 ? ((await r.json()).location as string) : '';
  return { status: r.status, cookies: r.headers.getSetCookie(), location };
}
// Start, let the fake Prism answer, follow back to XTAL. Returns XTAL's final redirect target.
async function linkFlow(jar: Jar) {
  const s = await startLink(jar);
  assert.equal(s.status, 200);
  const toPrism = s.location;
  const p = await fetch(toPrism, { redirect: 'manual' });
  assert.equal(p.status, 302, await p.text());
  const back = await go(jar, p.headers.get('location')!);
  assert.equal(back.status, 303);
  return { result: new URL(back.headers.get('location')!).searchParams.get('prism'), prismUrl: toPrism, callback: p.headers.get('location')!, back };
}
const status = async (jar: Jar) => {
  const r = await go(jar, APP + '/api/xtal/prism');
  return { code: r.status, text: await r.text() };
};

test('link: PKCE S256 request, state cookie, server-side code swap, encrypted key, status shows only the username', { skip }, async () => {
  const a = await player('prism_route_a');
  assert.deepEqual(JSON.parse((await status(a.jar)).text).prism, { available: true, linked: false });
  const s = await startLink(a.jar);
  const sc = s.cookies.find((x) => x.startsWith('xtal_prism_state='))!;
  assert.match(sc, /HttpOnly/i);
  assert.match(sc, /Path=\/link\/prism/i);
  assert.match(sc, /SameSite=lax/i);
  const q = new URL(s.location).searchParams;
  assert.deepEqual([q.get('client_id'), q.get('redirect_uri'), q.get('code_challenge_method')], ['xtal-dev', REDIRECT, 'S256']);
  assert.match(q.get('state')!, /^[A-Za-z0-9_-]{43}$/);
  assert.match(q.get('code_challenge')!, /^[A-Za-z0-9_-]{43}$/);
  const p = await fetch(s.location, { redirect: 'manual' });
  const back = await go(a.jar, p.headers.get('location')!);
  assert.equal(new URL(back.headers.get('location')!).searchParams.get('prism'), 'linked');
  assert.equal(back.headers.get('referrer-policy'), 'no-referrer');
  assert.ok(!a.jar.has('xtal_prism_state'), 'state cookie cleared');
  const st = await status(a.jar);
  assert.deepEqual(JSON.parse(st.text).prism, { available: true, linked: true, username: 'gabe_test', active: true });
  const [key] = [...fake.keys.keys()];
  assert.ok(!st.text.includes(key) && !st.text.includes('plk_') && !st.text.includes('lnk_'), 'no key or link id leaves the server');
  const row = (await c.query(`select key_enc, link_id from xtal_private.prism_links where user_id = $1`, [a.id])).rows[0];
  assert.ok(row.key_enc.startsWith('v1.') && !row.key_enc.includes(key), 'stored encrypted');
  const pending = (await c.query(`select count(*)::int n from xtal_private.prism_link_pending`)).rows[0].n;
  assert.equal(pending, 0);
  // the same callback again: pending already used, code not swapped twice
  const again = await go(a.jar, p.headers.get('location')!);
  assert.equal(new URL(again.headers.get('location')!).searchParams.get('prism'), 'error', 'no state cookie any more');
  assert.equal(fake.tokenCalls, 1);
  // starting again while linked
  const s2 = await startLink(a.jar);
  assert.equal(new URL(s2.location).searchParams.get('prism'), 'already_linked_here');
});

test('cancel, Prism already linked, refused code: nothing is linked', { skip }, async () => {
  const a = await player('prism_route_a');
  fake.mode = 'cancel';
  assert.equal((await linkFlow(a.jar)).result, 'cancelled');
  fake.mode = 'already';
  assert.equal((await linkFlow(a.jar)).result, 'prism_already_linked');
  fake.mode = 'bad_token';
  assert.equal((await linkFlow(a.jar)).result, 'error');
  assert.equal((await c.query(`select count(*)::int n from xtal_private.prism_links`)).rows[0].n, 0);
  assert.deepEqual(JSON.parse((await status(a.jar)).text).prism, { available: true, linked: false });
});

test('state is bound to the browser and the account: tampered, missing, another player\'s, cross-site start', { skip }, async () => {
  const a = await player('prism_route_a'), b = await player('prism_route_b');
  // tampered state
  const s = await startLink(a.jar);
  const p = await fetch(s.location, { redirect: 'manual' });
  const cb = new URL(p.headers.get('location')!);
  cb.searchParams.set('state', 'x'.repeat(43));
  assert.equal(new URL((await go(a.jar, cb.toString())).headers.get('location')!).searchParams.get('prism'), 'error');
  // B's browser carrying A's callback and A's state cookie: the pending link belongs to A, so B gets nothing
  const s2 = await startLink(a.jar);
  const p2 = await fetch(s2.location, { redirect: 'manual' });
  const stolen: Jar = new Map(b.jar);
  stolen.set('xtal_prism_state', a.jar.get('xtal_prism_state')!);
  assert.equal(new URL((await go(stolen, p2.headers.get('location')!)).headers.get('location')!).searchParams.get('prism'), 'expired');
  assert.equal((await c.query(`select count(*)::int n from xtal_private.prism_links`)).rows[0].n, 0);
  assert.equal(fake.tokenCalls, 0, 'no code was swapped');
  // missing cookie
  const s3 = await startLink(b.jar);
  const p3 = await fetch(s3.location, { redirect: 'manual' });
  b.jar.delete('xtal_prism_state');
  assert.equal(new URL((await go(b.jar, p3.headers.get('location')!)).headers.get('location')!).searchParams.get('prism'), 'error');
  // cross-site start and signed-out start
  assert.equal((await startLink(a.jar, 'https://evil.invalid')).status, 403);
  const out = await startLink(new Map());
  assert.equal(new URL(out.location).pathname, '/sign-in');
  assert.equal((await status(new Map())).code, 401);
});

test('key checks: a dead key shows the link as not active, a revived key restores it and picks up a new username', { skip }, async () => {
  const a = await player('prism_route_a');
  await linkFlow(a.jar);
  const [key] = [...fake.keys.keys()];
  fake.keys.get(key)!.alive = false;
  await c.query(`update xtal_private.prism_links set checked_at = now() - interval '11 minutes'`);
  assert.equal(JSON.parse((await status(a.jar)).text).prism.active, false);
  fake.keys.get(key)!.alive = true;
  fake.keys.get(key)!.username = 'gabe_renamed';
  await c.query(`update xtal_private.prism_links set checked_at = now() - interval '11 minutes'`);
  assert.deepEqual(JSON.parse((await status(a.jar)).text).prism, { available: true, linked: true, username: 'gabe_renamed', active: true });
  fake.mode = 'down';
  await c.query(`update xtal_private.prism_links set checked_at = now() - interval '11 minutes'`);
  assert.equal(JSON.parse((await status(a.jar)).text).prism.active, true, 'Prism down: last known state kept');
});

test('unlink reaches Prism; when Prism is down it is queued and the cleanup cron finishes it; erasure too', { skip }, async () => {
  const a = await player('prism_route_a'), b = await player('prism_route_b');
  await linkFlow(a.jar);
  let r = await go(a.jar, APP + '/api/xtal/prism', { method: 'POST', headers: { origin: APP, 'content-type': 'application/json' }, body: JSON.stringify({ action: 'unlink' }) });
  assert.deepEqual(JSON.parse(await r.text()).prism, { available: true, linked: false });
  assert.equal(fake.unlinkCalls, 1);
  assert.ok([...fake.keys.values()].every((k) => !k.alive));
  assert.equal((await go(a.jar, APP + '/api/xtal/prism', { method: 'POST', headers: { origin: 'https://evil.invalid', 'content-type': 'application/json' }, body: '{"action":"unlink"}' })).status, 403);

  await linkFlow(a.jar);
  fake.mode = 'down';
  r = await go(a.jar, APP + '/api/xtal/prism', { method: 'POST', headers: { origin: APP, 'content-type': 'application/json' }, body: JSON.stringify({ action: 'unlink' }) });
  assert.equal(JSON.parse(await r.text()).prism.linked, false, 'gone on XTAL at once');
  assert.equal((await c.query(`select count(*)::int n from xtal_private.prism_unlink_queue`)).rows[0].n, 1);

  fake.mode = 'allow';
  await linkFlow(b.jar);
  await c.query(`select xtal_private.admin_erase_player('prism_route_b')`);
  assert.equal((await c.query(`select count(*)::int n from xtal_private.prism_unlink_queue`)).rows[0].n, 2);
  assert.equal((await fetch(APP + '/api/cron/beta-cleanup')).status, 401);
  await fetch(APP + '/api/cron/beta-cleanup', { headers: { authorization: `Bearer ${CRON}` } });
  assert.equal((await c.query(`select count(*)::int n from xtal_private.prism_unlink_queue`)).rows[0].n, 0);
  assert.ok([...fake.keys.values()].every((k) => !k.alive), 'every key unlinked on Prism');
});

test('suspended accounts: linking hidden and refused', { skip }, async () => {
  const a = await player('prism_route_a');
  await c.query(`update public.profiles set suspended_at = now() where user_id = $1`, [a.id]);
  assert.deepEqual(JSON.parse((await status(a.jar)).text).prism, { available: false });
  const s = await startLink(a.jar);
  assert.equal(new URL(s.location).searchParams.get('prism'), 'unavailable');
});
