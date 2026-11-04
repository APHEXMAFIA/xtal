// Green dot on the leaderboard (migration 20261104165523_leaderboard_online): get_online_players lists this season's
// unsuspended players whose market polled in the last 2 minutes. Disposable stack only.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import type pg from 'pg';
import { addPlayer, asUser, closeAll, connect, forgetSession, freshSeason } from './helpers.ts';

let c: pg.Client;
before(async () => { c = await connect(); });
after(closeAll);

const one = (uid: string | null, sql: string, params: unknown[] = []) =>
  asUser(c, uid, async () => (await c.query(sql, params)).rows[0]?.r);
const online = (uid: string | null) => one(uid, 'select public.get_online_players() r') as Promise<string[]>;
const err = async (p: Promise<unknown>) => { try { await p; } catch (e: any) { return e.message as string; } return 'NO_ERROR'; };
const seen = (uid: string, ago: string) =>
  c.query(`insert into xtal_private.presence (user_id, last_seen) values ($1, clock_timestamp() - $2::interval)
           on conflict (user_id) do update set last_seen = excluded.last_seen`, [uid, ago]);

let a: string, b: string, d: string;
beforeEach(async () => {
  await freshSeason(c, 2);
  await c.query('delete from xtal_private.presence');
  a = await addPlayer(c, 'dot_alpha');
  b = await addPlayer(c, 'dot_bravo');
  d = await addPlayer(c, 'dot_delta');
});

test('players seen in the last 2 minutes are online; older, suspended or never-seen players are not', async () => {
  await seen(a, '10 seconds');
  await seen(b, '119 seconds');
  await seen(d, '3 minutes');
  assert.deepEqual(await online(a), ['dot_alpha', 'dot_bravo']);
  await c.query(`update public.profiles set suspended_at = now() where user_id = $1`, [b]);
  assert.deepEqual(await online(a), ['dot_alpha']);
  await c.query('delete from xtal_private.presence');
  assert.deepEqual(await online(a), []);
});

test('a market poll marks the caller online', async () => {
  assert.deepEqual(await online(d), []);
  await asUser(c, a, async () => c.query('select public.get_market(null)'));
  assert.deepEqual(await online(d), ['dot_alpha']);
});

test('only this season\'s players appear: a new season starts with nobody on its board online', async () => {
  await seen(a, '5 seconds');
  await freshSeason(c, 2);
  const e = await addPlayer(c, 'dot_echo');
  assert.deepEqual(await online(e), []);
});

test('anon cannot call it; a caller without a live session is refused; presence stays private', async () => {
  assert.match(await err(online(null)), /permission denied/);
  forgetSession(a);
  assert.notEqual(await err(online(a)), 'NO_ERROR');
  assert.match(await err(one(b, 'select count(*) r from xtal_private.presence')), /permission denied/);
});
