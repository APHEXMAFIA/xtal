// Invitation redemption through the real Supabase Auth Admin API.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import type pg from 'pg';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { addCode, closeAll, connect, freshSeason, invariants, local } from './helpers.ts';

let c: pg.Client;
let admin: SupabaseClient;
before(async () => {
  c = await connect();
  admin = createClient(local().API_URL, local().SERVICE_ROLE_KEY, { auth: { persistSession: false } });
});
after(closeAll);
beforeEach(async () => { await freshSeason(c); });

const join = (username: string, code: string, email = `${username}@xtal.local`) =>
  admin.auth.admin.createUser({ email, password: 'long-enough-pass-1', email_confirm: true, user_metadata: { username, invite_code: code } });

async function counts() {
  return (await c.query(`select (select count(*) from auth.users) users, (select count(*) from public.profiles) profiles,
    (select count(*) from public.wallets) wallets, (select count(*) from public.ledger where type = 'grant') grants,
    (select count(*) from public.invite_codes where used_by is not null) used`)).rows[0];
}

test('valid code creates user, profile, wallet and grant atomically and consumes the code', async () => {
  const code = await addCode(c);
  const r = await join('newbie', code);
  assert.equal(r.error, null);
  assert.deepEqual(await counts(), { users: '1', profiles: '1', wallets: '1', grants: '1', used: '1' });
  const inv = (await c.query('select used_by from public.invite_codes where code = $1', [code])).rows[0];
  assert.equal(inv.used_by, r.data.user!.id);
  assert.deepEqual(await invariants(c), []);
});

test('lowercase code in the link is accepted (normalized)', async () => {
  const code = await addCode(c);
  assert.equal((await join('lowercase_ok', code.toLowerCase())).error, null);
});

test('used, unknown, malformed codes and bad usernames create nothing', async () => {
  const code = await addCode(c);
  assert.equal((await join('first', code)).error, null);
  const before = await counts();
  for (const [u, k, email] of [
    ['second', code, undefined],            // already used
    ['third', 'ZZZZZZZZ', undefined],       // unknown
    ['fourth', 'SHORT', undefined],         // malformed
    ['Bad Name', await addCode(c), undefined],
    ['xtal_admin', await addCode(c), undefined], // filtered term
    ['first', await addCode(c), undefined],  // duplicate username
    ['mismatch', await addCode(c), 'other@xtal.local'],
  ] as [string, string, string | undefined][]) {
    const r = await join(u, k, email);
    assert.ok(r.error, `${u}/${k} should fail`);
  }
  assert.deepEqual(await counts(), before);
  // Codes used in failed attempts remain redeemable.
  assert.equal((await c.query('select count(*) n from public.invite_codes where used_by is null')).rows[0].n, '4');
});

test('public self-service sign-up is disabled even with a valid code', async () => {
  const code = await addCode(c);
  const anon = createClient(local().API_URL, local().ANON_KEY, { auth: { persistSession: false } });
  const r = await anon.auth.signUp({ email: 'sneaky@xtal.local', password: 'long-enough-pass-1', options: { data: { username: 'sneaky', invite_code: code } } });
  assert.ok(r.error, 'signUp must be rejected');
  assert.equal((await counts()).users, '0');
});

test('race: 12 concurrent redemptions of one code create exactly one account', async () => {
  const code = await addCode(c);
  const results = await Promise.all(Array.from({ length: 12 }, (_, i) => join(`racer_${i}`, code)));
  assert.equal(results.filter((r) => !r.error).length, 1);
  assert.deepEqual(await counts(), { users: '1', profiles: '1', wallets: '1', grants: '1', used: '1' });
});

test('race: 12 concurrent joins with one username and distinct codes create one account', async () => {
  const codes = await Promise.all(Array.from({ length: 12 }, () => addCode(c)));
  const results = await Promise.all(codes.map((k) => join('samename', k)));
  assert.equal(results.filter((r) => !r.error).length, 1);
  assert.deepEqual(await counts(), { users: '1', profiles: '1', wallets: '1', grants: '1', used: '1' });
});

test('join attempt rate limit per hashed IP, enforced under concurrency', async () => {
  const ip = createHash('sha256').update('test-ip-1').digest('hex');
  const call = async () => {
    const k = await connect();
    await k.query('begin'); await k.query('set local role service_role');
    const r = (await k.query('select public.server_join_attempt($1) ok', [ip])).rows[0].ok;
    await k.query('commit');
    return r as boolean;
  };
  const results = await Promise.all(Array.from({ length: 15 }, call));
  assert.equal(results.filter(Boolean).length, 10);
  assert.equal(await call(), false);
  const other = createHash('sha256').update('test-ip-2').digest('hex');
  await c.query('begin'); await c.query('set local role service_role');
  assert.equal((await c.query('select public.server_join_attempt($1) ok', [other])).rows[0].ok, true);
  assert.equal((await c.query(`select public.server_join_attempt('not-a-hash') ok`)).rows[0].ok, false);
  await c.query('commit');
});

test('the raw invite code is not kept in user metadata or in the session token', async () => {
  const code = await addCode(c);
  const r = await join('no_code_kept', code);
  assert.equal(r.error, null);
  const meta = (await c.query('select raw_user_meta_data m from auth.users where id = $1', [r.data.user!.id])).rows[0].m;
  assert.equal(meta.username, 'no_code_kept');
  assert.equal('invite_code' in meta, false);
  const anon = createClient(local().API_URL, local().ANON_KEY, { auth: { persistSession: false } });
  const s = await anon.auth.signInWithPassword({ email: 'no_code_kept@xtal.local', password: 'long-enough-pass-1' });
  assert.equal(s.error, null);
  const payload = JSON.parse(Buffer.from(s.data.session!.access_token.split('.')[1], 'base64url').toString());
  assert.equal(JSON.stringify(payload).includes(code), false);
});

test('a database failure after the code is claimed rolls back user, code, profile and wallet; retry then works', async () => {
  const code = await addCode(c);
  const original = (await c.query(`select pg_get_functiondef('xtal_private.grant_wallet(uuid, bigint)'::regprocedure) d`)).rows[0].d;
  await c.query(`create or replace function xtal_private.grant_wallet(p_user_id uuid, p_season_id bigint) returns boolean
                 language plpgsql set search_path = '' as $$ begin raise exception 'injected failure'; end $$`);
  try {
    assert.ok((await join('unlucky', code)).error);
  } finally {
    await c.query(original);
  }
  assert.deepEqual(await counts(), { users: '0', profiles: '0', wallets: '0', grants: '0', used: '0' });
  assert.equal((await join('unlucky', code)).error, null);
  assert.deepEqual(await counts(), { users: '1', profiles: '1', wallets: '1', grants: '1', used: '1' });
  assert.deepEqual(await invariants(c), []);
});

test('a taken username leaves the code unused; the same code then works with another username', async () => {
  assert.equal((await join('taken_name', await addCode(c))).error, null);
  const code = await addCode(c);
  assert.ok((await join('taken_name', code)).error);
  assert.equal((await c.query('select used_by from public.invite_codes where code = $1', [code])).rows[0].used_by, null);
  assert.equal((await join('fresh_name', code)).error, null);
});
