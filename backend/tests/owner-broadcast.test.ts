// Banner and pop-ups from the owner's Settings (migration 20261104164427_owner_settings_broadcast): only the account in
// xtal_private.owner_accounts, with a live session of its own; same rules and rows as the admin panel; players see them
// with no username attached. Disposable stack only.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import type pg from 'pg';
import { addPlayer, asUser, closeAll, connect, forgetSession, freshSeason } from './helpers.ts';

let c: pg.Client;
before(async () => { c = await connect(); });
after(closeAll);

const one = (uid: string | null, sql: string, params: unknown[] = []) =>
  asUser(c, uid, async () => (await c.query(sql, params)).rows[0]?.r);
const err = async (p: Promise<unknown>) => { try { await p; } catch (e: any) { return e.message as string; } return 'NO_ERROR'; };
const q1 = async (sql: string, params: unknown[] = []) => (await c.query(sql, params)).rows[0];
const banner = (uid: string | null, m: string | null, style: string | null = 'info', hours: number | null = null) =>
  one(uid, 'select public.owner_set_banner($1, $2, $3) r', [m, style, hours]) as Promise<any>;
const notify = (uid: string | null, title: string | null, body: string | null, to: string | null = null) =>
  one(uid, 'select public.owner_notify($1, $2, $3) r', [title, body, to]) as Promise<any>;
const notices = (uid: string) => one(uid, 'select public.player_notices() r') as Promise<any>;

let owner: string, player: string, other: string, auditFrom = 0;
beforeEach(async () => {
  await freshSeason(c, 2);
  owner = await addPlayer(c, 'bc_owner');
  player = await addPlayer(c, 'bc_player');
  other = await addPlayer(c, 'bc_other');
  await c.query(`insert into xtal_private.owner_accounts (user_id) values ($1)`, [owner]);
  auditFrom = Number((await q1(`select coalesce(max(id), 0) m from xtal_private.operator_audit`)).m);
  // Each test starts a fresh rate-limit window (earlier tests and earlier runs are within the same minute).
  await c.query(`update xtal_private.operator_audit set occurred_at = occurred_at - interval '2 minutes' where detail ->> 'via' = 'settings'`);
});

test('nobody but the owner account can post, clear or notify; anon cannot call at all', async () => {
  assert.deepEqual(await banner(player, 'hello'), { error: 'DENIED' });
  assert.deepEqual(await one(player, 'select public.owner_clear_banner() r'), { error: 'DENIED' });
  assert.deepEqual(await notify(player, 'Hi', 'there'), { error: 'DENIED' });
  for (const sql of ["select public.owner_set_banner('x', 'info', null)", 'select public.owner_clear_banner()',
                     "select public.owner_notify('a', 'b', null)"]) {
    assert.match(await err(one(null, sql)), /permission denied/, sql);
  }
  assert.match(await err(one(owner, 'select xtal_private.owner_rate_ok() r')), /permission denied/);
  forgetSession(owner);
  assert.deepEqual(await banner(owner, 'hello'), { error: 'DENIED' });
  assert.equal(Number((await q1(`select count(*) n from xtal_private.announcements`)).n), 0);
  assert.equal(Number((await q1(`select count(*) n from xtal_private.notices`)).n), 0);
});

test('banner: posts as XTAL (owner role, no username), replaces the old one, expires, clears; Settings sees it', async () => {
  const a = await banner(owner, '  Market update tonight  ', 'warning', 2);
  assert.equal(a.banner.message, 'Market update tonight');
  assert.equal(a.banner.style, 'warning');
  const row = await q1(`select created_by, expires_at > now() + interval '119 minutes' and expires_at < now() + interval '121 minutes' ok
                          from xtal_private.announcements where cleared_at is null`);
  assert.deepEqual(row, { created_by: 'owner', ok: true });
  const seen = await notices(player);
  assert.equal(seen.banner.message, 'Market update tonight');
  assert.doesNotMatch(JSON.stringify(seen), /bc_owner/);
  await banner(owner, 'Second', 'info', null);
  assert.equal(Number((await q1(`select count(*) n from xtal_private.announcements where cleared_at is null`)).n), 1);
  assert.equal((await one(owner, 'select public.owner_controls() r')).banner.message, 'Second');
  assert.deepEqual(await one(owner, 'select public.owner_clear_banner() r'), { banner: null });
  assert.equal((await notices(player)).banner, null);
  assert.equal((await one(owner, 'select public.owner_controls() r')).banner, null);
  const audit = (await c.query(`select action from xtal_private.operator_audit where id > $1 and detail ->> 'via' = 'settings' order by id`, [auditFrom])).rows;
  assert.deepEqual(audit.map((r) => r.action), ['banner_set', 'banner_set', 'banner_clear']);
});

test('banner: the admin panel rules apply', async () => {
  for (const [m, style, hours] of [['', 'info', null], [' ', 'info', null], ['x'.repeat(201), 'info', null], ['a\u0007b', 'info', null],
                                   ['ok', 'loud', null], ['ok', null, null], ['ok', 'info', 0], ['ok', 'info', 169]] as const) {
    assert.deepEqual(await banner(owner, m, style, hours), { error: 'INVALID' }, `${m} ${style} ${hours}`);
  }
  assert.equal(Number((await q1(`select count(*) n from xtal_private.announcements`)).n), 0);
});

test('pop-up: everyone, or one player by username; nobody else sees a one-player pop-up; no username attached', async () => {
  assert.deepEqual(await notify(owner, 'Heads up', 'Big moves after 3 PM.'), { sent: true, to: 'everyone' });
  assert.deepEqual(await notify(owner, 'Just you', 'Nice trade.', ' BC_Player '), { sent: true, to: 'bc_player' });
  const p = await notices(player), o = await notices(other);
  assert.deepEqual(p.notices.map((n: any) => n.title).sort(), ['Heads up', 'Just you']);
  assert.deepEqual(o.notices.map((n: any) => n.title), ['Heads up']);
  assert.doesNotMatch(JSON.stringify(p) + JSON.stringify(o), /bc_owner/);
  assert.deepEqual(await notify(owner, 'x', 'y', 'nobody_here'), { error: 'NO_SUCH_PLAYER' });
  await c.query(`update public.profiles set suspended_at = now() where user_id = $1`, [other]);
  assert.deepEqual(await notify(owner, 'x', 'y', 'bc_other'), { error: 'NO_SUCH_PLAYER' });
  for (const [t, b] of [['', 'b'], ['t', ''], ['x'.repeat(81), 'b'], ['t', 'x'.repeat(281)], ['t\n', 'b'], ['t', 'b\u0001']] as const) {
    assert.deepEqual(await notify(owner, t, b), { error: 'INVALID' }, `${t} ${b}`);
  }
  const audit = (await c.query(`select detail ->> 'to' recipient from xtal_private.operator_audit where id > $1 and action = 'notice_sent' order by id`, [auditFrom])).rows;
  assert.deepEqual(audit.map((r) => r.recipient), ['everyone', 'bc_player']);
});

test('rate limit: more than 20 Settings actions in a minute are refused', async () => {
  for (let i = 0; i < 20; i++) await banner(owner, `b${i}`);
  assert.deepEqual(await banner(owner, 'one more'), { error: 'RATE_LIMITED' });
  assert.deepEqual(await notify(owner, 't', 'b'), { error: 'RATE_LIMITED' });
});
