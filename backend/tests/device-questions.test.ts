// Daily limit for the M5Stack's questions to Claude (migration 20261230050000_device_question_limit).
// Disposable stack only.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import type pg from 'pg';
import { addPlayer, asUser, closeAll, connect, freshSeason } from './helpers.ts';

let c: pg.Client;
let a: string, b: string;
before(async () => { c = await connect(); });
after(closeAll);
beforeEach(async () => {
  await freshSeason(c, 2);
  await c.query('delete from xtal_private.device_questions');
  a = await addPlayer(c, 'device_a');
  b = await addPlayer(c, 'device_b');
});
const count = async (uid: string) =>
  (await c.query('select public.server_device_question($1) r', [uid])).rows[0].r as { ok: boolean; left?: number };

test('a player gets 50 questions a day, and another player is not affected', async () => {
  for (let left = 49; left >= 0; left--) assert.deepEqual(await count(a), { ok: true, left });
  assert.deepEqual(await count(a), { ok: false });
  assert.deepEqual(await count(b), { ok: true, left: 49 });
});

test('yesterday does not count', async () => {
  await c.query(`insert into xtal_private.device_questions values ($1, (now() at time zone 'America/Los_Angeles')::date - 1, 50)`, [a]);
  assert.deepEqual(await count(a), { ok: true, left: 49 });
});

test('everyone together stops at 500', async () => {
  await c.query(`insert into xtal_private.device_questions values ($1, (now() at time zone 'America/Los_Angeles')::date, 499)`, [b]);
  assert.equal((await count(a)).ok, true);
  assert.deepEqual(await count(a), { ok: false });
});

test('players cannot call it', async () => {
  await assert.rejects(asUser(c, a, () => c.query('select public.server_device_question($1)', [a])), /permission denied/);
});
