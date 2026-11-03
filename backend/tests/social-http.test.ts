// Friends and cash ranking end to end: real accounts through the join route (HttpOnly session cookies),
// the real /friends, /friends/find and /leaderboard/cash routes, and the site's own validators on the
// real responses. Needs the app running against the local stack:  XTAL_APP_URL=http://127.0.0.1:3620
// Skipped when XTAL_APP_URL is unset; refuses any non-local address.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { addCode, admit, closeAll, connect, freshSeason } from './helpers.ts';
import { validateFriends, validateLookup } from '../../lib/social.ts';
import { validateCashRanking } from '../../lib/cash-leaderboard.ts';

const APP = process.env.XTAL_APP_URL ?? '';
const skip = APP ? false : 'set XTAL_APP_URL to the local app to run route tests';
if (APP && !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(APP)) throw new Error('XTAL_APP_URL must be a local address');

let c: pg.Client;
before(async () => { if (APP) c = await connect(); });
after(closeAll);
beforeEach(async () => { if (APP) await freshSeason(c, 2); });

const PASSWORD = 'social-route-pass-9';
const jar = (setCookies: string[]) => setCookies.map((s) => s.split(';')[0]).filter((kv) => !/=$/.test(kv)).join('; ');

async function call(path: string, cookie: string, body?: unknown, origin = APP) {
  const r = await fetch(APP + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { cookie, origin, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await r.text();
  return { status: r.status, body: JSON.parse(text), text };
}

async function player(username: string) {
  const r = await fetch(APP + '/api/xtal/join', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: APP, 'x-forwarded-for': `10.8.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` },
    body: JSON.stringify({ username, password: PASSWORD, code: await addCode(c) }),
  });
  assert.equal(r.status, 200, await r.clone().text());
  const id = (await c.query('select user_id from public.profiles where username = $1', [username])).rows[0].user_id;
  await admit(c, id);
  return { id, cookie: jar(r.headers.getSetCookie()) };
}

test('signed out: every social route answers 401; cross-site posts are refused', { skip }, async () => {
  const a = await player('route_alpha');
  for (const [path, body] of [['/api/xtal/friends', undefined], ['/api/xtal/leaderboard/cash', undefined],
                              ['/api/xtal/friends/find', { username: 'route_alpha' }],
                              ['/api/xtal/friends', { kind: 'block', targetId: randomUUID(), idempotencyKey: randomUUID() }]] as const) {
    const r = await call(path, '', body);
    assert.equal(r.status, 401, `${path} ${r.text}`);
    assert.equal(r.body.error.code, 'SESSION_EXPIRED');
  }
  assert.equal((await call('/api/xtal/friends/find', a.cookie, { username: 'route_alpha' }, 'https://evil.invalid')).status, 403);
  assert.equal((await call('/api/xtal/friends', a.cookie, { kind: 'block', targetId: randomUUID(), idempotencyKey: randomUUID() }, 'https://evil.invalid')).status, 403);
});

test('two real players: find, request, accept, block, unblock through the routes; responses pass the site validators', { skip }, async () => {
  const a = await player('route_alpha'), b = await player('route_bravo');
  let r = await call('/api/xtal/friends', a.cookie);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(validateFriends(r.body.friends), { friends: [], incoming: [], outgoing: [], blocked: [] });

  r = await call('/api/xtal/friends/find', a.cookie, { username: 'route_bravo' });
  const look = validateLookup(r.body.result)!;
  assert.equal(look.relationship, 'none');
  assert.deepEqual(Object.keys(r.body.result.player).sort(), ['id', 'rank', 'returnBps', 'username']);
  assert.equal((await call('/api/xtal/friends/find', a.cookie, { username: 'nobody_here' })).body.result, null);
  assert.equal((await call('/api/xtal/friends/find', a.cookie, { username: 'route_alpha' })).body.result, null, 'self');

  r = await call('/api/xtal/friends', a.cookie, { kind: 'request', targetId: look.player.id, idempotencyKey: randomUUID() });
  assert.equal(r.status, 200, r.text);
  const sent = validateFriends(r.body.friends);
  assert.equal(sent.outgoing[0].player.username, 'route_bravo');

  const inbox = validateFriends((await call('/api/xtal/friends', b.cookie)).body.friends);
  const key = randomUUID();
  const accept = { kind: 'accept', targetId: inbox.incoming[0].player.id, requestId: inbox.incoming[0].id, idempotencyKey: key };
  r = await call('/api/xtal/friends', b.cookie, accept);
  assert.deepEqual(validateFriends(r.body.friends).friends.map((p) => p.username), ['route_alpha']);
  r = await call('/api/xtal/friends', b.cookie, accept);
  assert.equal(r.status, 200, 'a retried request with the same key replays');
  r = await call('/api/xtal/friends', b.cookie, { ...accept, kind: 'decline' });
  assert.deepEqual([r.status, r.body.error.code], [409, 'REQUEST_ID_REUSED']);

  r = await call('/api/xtal/friends', b.cookie, { kind: 'block', targetId: inbox.incoming[0].player.id, idempotencyKey: randomUUID() });
  const blocked = validateFriends(r.body.friends);
  assert.deepEqual([blocked.friends.length, blocked.blocked[0].username], [0, 'route_alpha']);
  assert.equal((await call('/api/xtal/friends/find', a.cookie, { username: 'route_bravo' })).body.result, null, 'A cannot see B');
  r = await call('/api/xtal/friends', a.cookie, { kind: 'request', targetId: look.player.id, idempotencyKey: randomUUID() });
  assert.deepEqual([r.status, r.body.error.code], [409, 'PLAYER_UNAVAILABLE']);
  r = await call('/api/xtal/friends', b.cookie, { kind: 'unblock', targetId: inbox.incoming[0].player.id, idempotencyKey: randomUUID() });
  assert.deepEqual(validateFriends(r.body.friends).friends.map((p) => p.username), ['route_alpha']);

  for (const bad of [{ kind: 'request', targetId: 'x', idempotencyKey: randomUUID() }, { kind: 'hug', targetId: look.player.id, idempotencyKey: randomUUID() },
                     { kind: 'request', targetId: look.player.id }, { kind: 'accept', targetId: look.player.id, requestId: 'nope', idempotencyKey: randomUUID() }]) {
    assert.equal((await call('/api/xtal/friends', a.cookie, bad)).status, 400, JSON.stringify(bad));
  }
  const raw = JSON.stringify(validateFriends((await call('/api/xtal/friends', a.cookie)).body.friends));
  for (const forbidden of ['cash', 'wallet', 'holding', 'email', b.id]) assert.ok(!raw.includes(forbidden), forbidden);
});

test('cash ranking through the route: exact integer cash, current season, the viewer marked', { skip }, async () => {
  const a = await player('route_alpha'), b = await player('route_bravo');
  const r = await call('/api/xtal/leaderboard/cash', a.cookie);
  assert.equal(r.status, 200, r.text);
  const season = (await c.query(`select id::text from public.seasons where status = 'open'`)).rows[0].id;
  assert.equal(r.body.seasonId, season);
  const rows = validateCashRanking(r.body.leaderboard);
  assert.deepEqual(rows.map((x) => [x.username, x.isYou]).sort(), [['route_alpha', true], ['route_bravo', false]]);
  const wallets = (await c.query(`select p.username, w.cash::text from public.wallets w join public.profiles p using (user_id) where w.season_id = $1`, [season])).rows;
  for (const w of wallets) assert.equal(rows.find((x) => x.username === w.username)!.cashAtoms, w.cash);
  void b;
});
