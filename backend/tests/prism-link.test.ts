// Prism account link storage (migration 20261103020000). Disposable stack only.
// The server_prism_* functions are for the service role; players and anon must not reach them or the tables.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import type pg from 'pg';
import { addPlayer, asUser, closeAll, connect, freshSeason } from './helpers.ts';

let c: pg.Client;
before(async () => { c = await connect(); });
after(closeAll);

const svc = async (sql: string, params: unknown[] = []) => {
  await c.query('begin');
  try {
    await c.query('set local role service_role');
    const r = (await c.query(sql, params)).rows[0]?.r;
    await c.query('commit');
    return r;
  } catch (e) {
    await c.query('rollback');
    throw e;
  }
};
const err = async (p: Promise<unknown>) => { try { await p; } catch (e: any) { return e.message as string; } return 'NO_ERROR'; };
const hash = () => createHash('sha256').update(randomBytes(16)).digest('hex');
const start = (uid: string, h = hash()) => svc('select public.server_prism_start($1, $2, $3) r', [uid, h, 'v1.verifier']);
const save = (uid: string, linkId: string, user = 'prism_name') => svc('select public.server_prism_save($1, $2, $3, $4) r', [uid, linkId, user, 'v1.sealed-key']);

let A: string, B: string;
beforeEach(async () => {
  await freshSeason(c, 2);
  A = await addPlayer(c, 'prism_alpha');
  B = await addPlayer(c, 'prism_bravo');
});

test('only the service role reaches the functions; players and anon reach neither functions nor tables', async () => {
  const fns = (await c.query(`select p.oid::regprocedure::text f, has_function_privilege('anon', p.oid, 'EXECUTE') anon,
      has_function_privilege('authenticated', p.oid, 'EXECUTE') auth, has_function_privilege('service_role', p.oid, 'EXECUTE') svc
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like 'server_prism%'`)).rows;
  assert.equal(fns.length, 10);
  for (const f of fns) assert.deepEqual([f.anon, f.auth, f.svc], [false, false, true], f.f);
  assert.match(await err(asUser(c, A, () => c.query(`select public.server_prism_save($1, 'lnk_abcdefghijklmnop', 'x', 'k')`, [A]))), /permission denied/);
  assert.match(await err(asUser(c, A, () => c.query(`select public.server_prism_status($1)`, [B]))), /permission denied/);
  for (const t of ['prism_links', 'prism_link_pending', 'prism_unlink_queue'])
    assert.match(await err(asUser(c, A, () => c.query(`select count(*) from xtal_private.${t}`))), /permission denied/, t);
});

test('start: eligible players only, not when already linked; a new start replaces the old pending one; 10 per hour', async () => {
  assert.equal(await start(A), 'STARTED');
  assert.equal(await start(A), 'STARTED');
  assert.equal((await c.query(`select count(*)::int n from xtal_private.prism_link_pending where user_id = $1`, [A])).rows[0].n, 1);
  await c.query(`update public.profiles set suspended_at = now() where user_id = $1`, [B]);
  assert.equal(await start(B), 'UNAVAILABLE');
  const D = await addPlayer(c, 'prism_beta');
  await c.query(`insert into xtal_private.beta_accounts (slot, username, token_digest, user_id) values (1, 'prism_beta', $1, $2)`, ['cd'.repeat(32), D]);
  assert.equal(await start(D), 'UNAVAILABLE');
  for (let i = 0; i < 8; i++) await start(A);
  assert.equal(await err(start(A)), 'RATE_LIMITED');
  await c.query(`delete from xtal_private.social_attempts`);
  assert.equal(await save(A, 'lnk_abcdefghijklmnop'), 'LINKED');
  assert.equal(await start(A), 'ALREADY_LINKED');
});

test('finish: only the same account, only once, only within 10 minutes', async () => {
  const h = hash();
  await start(A, h);
  assert.equal(await svc('select public.server_prism_finish($1, $2) r', [B, h]), null, 'another account');
  assert.equal(await svc('select public.server_prism_finish($1, $2) r', [A, h]), 'v1.verifier');
  assert.equal(await svc('select public.server_prism_finish($1, $2) r', [A, h]), null, 'used');
  const h2 = hash();
  await start(A, h2);
  await c.query(`update xtal_private.prism_link_pending set created_at = now() - interval '11 minutes'`);
  assert.equal(await svc('select public.server_prism_finish($1, $2) r', [A, h2]), null, 'expired');
  assert.match(await err(start(A, 'not-a-hash')), /check/);
});

test('save: one link per account and per Prism link; ineligible accounts refused; bad values rejected', async () => {
  assert.equal(await save(A, 'lnk_abcdefghijklmnop'), 'LINKED');
  assert.equal(await save(A, 'lnk_qrstuvwxyz012345'), 'ALREADY_LINKED');
  assert.equal(await save(B, 'lnk_abcdefghijklmnop'), 'LINK_TAKEN');
  await c.query(`update public.profiles set suspended_at = now() where user_id = $1`, [B]);
  assert.equal(await save(B, 'lnk_qrstuvwxyz012345'), 'UNAVAILABLE');
  await c.query(`update public.profiles set suspended_at = null where user_id = $1`, [B]);
  assert.match(await err(save(B, 'not_a_link_id')), /check/);
  assert.match(await err(save(B, 'lnk_qrstuvwxyz012345', '')), /check/);
});

test('status, mark and unlink: the key goes back only to the server; unlink returns it and deletes the row', async () => {
  assert.deepEqual(await svc('select public.server_prism_status($1) r', [A]), { eligible: true, link: null });
  await save(A, 'lnk_abcdefghijklmnop');
  const s = await svc('select public.server_prism_status($1) r', [A]);
  assert.deepEqual([s.link.linkId, s.link.username, s.link.active, s.link.keyEnc], ['lnk_abcdefghijklmnop', 'prism_name', true, 'v1.sealed-key']);
  await svc(`select public.server_prism_mark($1, 'lnk_abcdefghijklmnop', false, null) r`, [A]);
  assert.equal((await svc('select public.server_prism_status($1) r', [A])).link.active, false);
  await svc(`select public.server_prism_mark($1, 'lnk_abcdefghijklmnop', true, 'renamed') r`, [A]);
  const renamed = (await svc('select public.server_prism_status($1) r', [A])).link;
  assert.deepEqual([renamed.username, renamed.active], ['renamed', true]);
  await svc(`select public.server_prism_mark($1, 'lnk_otherotherother', false, null) r`, [A]);
  assert.equal((await svc('select public.server_prism_status($1) r', [A])).link.active, true, 'another link id changes nothing');
  assert.equal(await svc('select public.server_prism_unlink($1) r', [A]), 'v1.sealed-key');
  assert.equal(await svc('select public.server_prism_unlink($1) r', [A]), null);
});

test('erasure queues the Prism unlink and removes the link and pending rows; the queue retries then gives up', async () => {
  await save(A, 'lnk_abcdefghijklmnop');
  await start(B);
  await save(B, 'lnk_qrstuvwxyz012345');
  await c.query(`select xtal_private.admin_erase_player('prism_alpha')`);
  assert.equal((await c.query(`select count(*)::int n from xtal_private.prism_links where user_id = $1`, [A])).rows[0].n, 0);
  const q = (await c.query(`select id, key_enc from xtal_private.prism_unlink_queue`)).rows;
  assert.deepEqual(q.map((r) => r.key_enc), ['v1.sealed-key']);
  const taken = (await c.query(`begin; set local role service_role; select * from public.server_prism_queue_take(10); commit;`) as unknown as pg.QueryResult[])[2].rows;
  assert.equal(taken.length, 1);
  for (let i = 0; i < 29; i++) await svc('select public.server_prism_queue_done($1, false) r', [q[0].id]);
  assert.equal((await c.query(`select attempts from xtal_private.prism_unlink_queue`)).rows[0].attempts, 29);
  await svc('select public.server_prism_queue_done($1, false) r', [q[0].id]);
  assert.equal((await c.query(`select count(*)::int n from xtal_private.prism_unlink_queue`)).rows[0].n, 0, 'dropped after 30 failures');
  await svc('select public.server_prism_queue_add($1) r', ['v1.x']);
  const id = (await c.query(`select id from xtal_private.prism_unlink_queue`)).rows[0].id;
  await svc('select public.server_prism_queue_done($1, true) r', [id]);
  assert.equal((await c.query(`select count(*)::int n from xtal_private.prism_unlink_queue`)).rows[0].n, 0);
  assert.equal((await svc('select public.server_prism_status($1) r', [B])).link.linkId, 'lnk_qrstuvwxyz012345', 'other links untouched');
});
