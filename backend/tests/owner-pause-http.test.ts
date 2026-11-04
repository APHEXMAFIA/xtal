// Owner pause switch end to end: real accounts through the join route (HttpOnly session cookies), the real
// /api/xtal/owner and /api/site-status routes, and the rendered pages. The owner's own account keeps the site while it is
// paused (so its Settings switch stays reachable); every other viewer gets the paused screen.
// Needs the app running against the local stack:  XTAL_APP_URL=http://127.0.0.1:3620
// Skipped when XTAL_APP_URL is unset; refuses any non-local address.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import type pg from 'pg';
import { addCode, admit, closeAll, connect, freshSeason } from './helpers.ts';

const APP = process.env.XTAL_APP_URL ?? '';
const skip = APP ? false : 'set XTAL_APP_URL to the local app to run route tests';
if (APP && !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(APP)) throw new Error('XTAL_APP_URL must be a local address');

let c: pg.Client;
before(async () => { if (APP) c = await connect(); });
after(async () => { if (APP) await c.query(`update public.config set value = 0 where key = 'TRADING_HALTED'`); await closeAll(); });
beforeEach(async () => {
  if (!APP) return;
  await freshSeason(c, 2);
  await c.query(`update public.config set value = 0 where key = 'TRADING_HALTED'`);
  // A fresh rate-limit window (other owner tests may have run within the same minute).
  await c.query(`update xtal_private.operator_audit set occurred_at = occurred_at - interval '2 minutes' where detail ->> 'via' = 'settings'`);
});

const PASSWORD = 'owner-route-pass-9';
const jar = (setCookies: string[]) => setCookies.map((s) => s.split(';')[0]).filter((kv) => !/=$/.test(kv)).join('; ');

async function call(path: string, cookie: string, body?: unknown, origin = APP) {
  const r = await fetch(APP + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { cookie, origin, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  let parsed: any = null;
  try { parsed = JSON.parse(text); } catch { /* html */ }
  return { status: r.status, body: parsed, text };
}

async function player(username: string) {
  const r = await fetch(APP + '/api/xtal/join', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: APP, 'x-forwarded-for': `10.9.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` },
    body: JSON.stringify({ username, password: PASSWORD, code: await addCode(c) }),
  });
  assert.equal(r.status, 200, await r.clone().text());
  const id = (await c.query('select user_id from public.profiles where username = $1', [username])).rows[0].user_id;
  await admit(c, id);
  return { id, cookie: jar(r.headers.getSetCookie()) };
}

test('only the owner account gets the switch; it pauses for everyone else and keeps the site for itself', { skip }, async () => {
  const owner = await player('route_owner');
  const other = await player('route_other');
  await c.query(`insert into xtal_private.owner_accounts (user_id) values ($1)`, [owner.id]);

  assert.equal((await call('/api/xtal/owner', '')).status, 401);
  assert.deepEqual((await call('/api/xtal/owner', other.cookie)).body.owner, false);
  assert.equal((await call('/api/xtal/owner', other.cookie, { paused: true })).status, 403);
  assert.equal((await call('/api/xtal/owner', owner.cookie, { paused: true }, 'https://evil.invalid')).status, 403);
  assert.equal((await call('/api/xtal/owner', owner.cookie, { paused: 'yes' })).status, 400);
  const g = await call('/api/xtal/owner', owner.cookie);
  assert.equal(g.body.owner, true);
  assert.equal(g.body.paused, false);

  const p = await call('/api/xtal/owner', owner.cookie, { paused: true });
  assert.equal(p.status, 200, p.text);
  assert.equal(p.body.paused, true);

  const anon = await call('/api/site-status', '');
  assert.equal(anon.body.paused, true);
  assert.equal(anon.body.ownerView, undefined);
  assert.equal((await call('/api/site-status', other.cookie)).body.paused, true);
  const mine = await call('/api/site-status', owner.cookie);
  assert.equal(mine.body.paused, false);
  assert.equal(mine.body.ownerView, true);

  const ownerPage = await call('/settings', owner.cookie);
  assert.equal(ownerPage.status, 200);
  assert.match(ownerPage.text, /XTAL is paused for everyone but you/);
  const otherPage = await call('/settings', other.cookie);
  assert.match(otherPage.text, /XTAL is paused/);
  assert.doesNotMatch(otherPage.text, /everyone but you/);

  const r = await call('/api/xtal/owner', owner.cookie, { paused: false });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.body.paused, false);
  assert.equal((await call('/api/site-status', other.cookie)).body.paused, false);
  assert.doesNotMatch((await call('/settings', owner.cookie)).text, /everyone but you/);
});

test('banner and pop-ups from Settings reach players through the real routes, as XTAL', { skip }, async () => {
  const owner = await player('route_bc_owner');
  const other = await player('route_bc_other');
  await c.query(`insert into xtal_private.owner_accounts (user_id) values ($1)`, [owner.id]);
  assert.equal((await call('/api/xtal/owner', other.cookie, { action: 'banner', message: 'x', style: 'info', hours: null })).status, 403);
  assert.equal((await call('/api/xtal/owner', other.cookie, { action: 'notify', title: 't', body: 'b', to: null })).status, 403);
  assert.equal((await call('/api/xtal/owner', owner.cookie, { action: 'banner', message: 'x', style: 'loud' })).status, 400);
  assert.equal((await call('/api/xtal/owner', owner.cookie, { action: 'banner', message: 'x', style: 'info', hours: 0 })).status, 400);
  assert.equal((await call('/api/xtal/owner', owner.cookie, { action: 'nope' })).status, 400);

  const b = await call('/api/xtal/owner', owner.cookie, { action: 'banner', message: 'Route banner', style: 'success', hours: 3 });
  assert.equal(b.status, 200, b.text);
  assert.deepEqual(b.body.banner, { message: 'Route banner', style: 'success' });
  assert.deepEqual((await call('/api/xtal/owner', owner.cookie)).body.banner, { message: 'Route banner', style: 'success' });
  const n = await call('/api/xtal/owner', owner.cookie, { action: 'notify', title: 'Route pop-up', body: 'Hello from XTAL', to: null });
  assert.equal(n.status, 200, n.text);
  assert.equal(n.body.to, 'everyone');
  assert.equal((await call('/api/xtal/owner', owner.cookie, { action: 'notify', title: 't', body: 'b', to: 'no_such_one' })).status, 404);

  const seen = await call('/api/xtal/notices', other.cookie);
  assert.equal(seen.status, 200, seen.text);
  assert.match(seen.text, /Route banner/);
  assert.match(seen.text, /Route pop-up/);
  assert.doesNotMatch(seen.text, /route_bc_owner/);

  const cleared = await call('/api/xtal/owner', owner.cookie, { action: 'clear_banner' });
  assert.equal(cleared.status, 200, cleared.text);
  assert.equal(cleared.body.banner, null);
  assert.doesNotMatch((await call('/api/xtal/notices', other.cookie)).text, /Route banner/);
});
