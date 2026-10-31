// Player erasure through real sign-in, real API calls and the admin function. LOCAL stack only.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import type pg from 'pg';
import { createClient } from '@supabase/supabase-js';
import { addCode, admit, closeAll, connect, freshSeason, invariants, local } from './helpers.ts';

let c: pg.Client;
let tickers: string[];
const PW = 'erase-pass-123';

before(async () => { c = await connect(); ({ tickers } = await freshSeason(c, 2)); });
after(async () => { await closeAll(); });

async function signedIn(name: string) {
  const { API_URL, ANON_KEY, SERVICE_ROLE_KEY } = local();
  const admin = createClient(API_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false } });
  const code = await addCode(c);
  const made = await admin.auth.admin.createUser({ email: `${name}@xtal.local`, password: PW, email_confirm: true,
                                                   user_metadata: { username: name, invite_code: code } });
  assert.equal(made.error, null);
  await admit(c, made.data.user!.id); // admitted from the launch queue, as after opening
  const api = createClient(API_URL, ANON_KEY, { auth: { persistSession: false } });
  const s = await api.auth.signInWithPassword({ email: `${name}@xtal.local`, password: PW });
  assert.equal(s.error, null);
  return { id: made.data.user!.id, api, admin, email: `${name}@xtal.local`, anonKey: ANON_KEY, url: API_URL };
}

test('erase: identity gone, sign-in impossible, money records and invariants intact', async () => {
  const gone = await signedIn('erase_me');
  const other = await signedIn('erase_other');
  // a real trade so there is history that blocks a normal delete
  const t = await gone.api.rpc('execute_trade', { p_ticker_id: tickers[0], p_side: 'buy', p_amount: '5000', p_min_out: null });
  assert.equal(t.error, null);
  const walletBefore = (await c.query(`select cash from public.wallets where user_id = $1`, [gone.id])).rows[0].cash;
  const ledgerBefore = (await c.query(`select count(*)::int n from public.ledger where user_id = $1`, [gone.id])).rows[0].n;

  const r = await c.query(`select xtal_private.admin_erase_player('erase_me') r`);
  assert.equal(r.rows[0].r.action, 'erased');

  // identity removed everywhere a person could be found
  const prof = (await c.query(`select username, display_name, suspended_at is not null s from public.profiles where user_id = $1`, [gone.id])).rows[0];
  assert.match(prof.username, /^removed_[0-9a-f]{12}$/); assert.equal(prof.display_name, prof.username); assert.equal(prof.s, true);
  const u = (await c.query(`select email, encrypted_password, raw_user_meta_data md, banned_until from auth.users where id = $1`, [gone.id])).rows[0];
  assert.doesNotMatch(u.email, /erase_me/); assert.equal(u.encrypted_password, ''); assert.deepEqual(u.md, {});
  assert.ok(u.banned_until);
  for (const t of ['auth.sessions', 'auth.identities']) {
    assert.equal((await c.query(`select count(*)::int n from ${t} where user_id = $1`, [gone.id])).rows[0].n, 0, `${t} cleared`);
  }

  // the old credentials no longer work, and the old session cannot act
  const again = createClient(gone.url, gone.anonKey, { auth: { persistSession: false } });
  assert.ok((await again.auth.signInWithPassword({ email: gone.email, password: PW })).error, 'old password is dead');
  assert.ok((await again.auth.signInWithPassword({ email: u.email, password: PW })).error, 'placeholder address is dead too');
  const stale = await gone.api.rpc('execute_trade', { p_ticker_id: tickers[0], p_side: 'sell', p_amount: '1', p_min_out: null });
  assert.ok(stale.error, 'an access token issued before erasure cannot trade');

  // the name is free to be a different person's later? no: the old username is simply no longer on any row
  assert.equal((await c.query(`select count(*)::int n from public.profiles where username = 'erase_me'`)).rows[0].n, 0);

  // money record untouched; invariants clean; others unaffected; erased player not on the leaderboard
  assert.equal((await c.query(`select cash from public.wallets where user_id = $1`, [gone.id])).rows[0].cash, walletBefore);
  assert.equal((await c.query(`select count(*)::int n from public.ledger where user_id = $1`, [gone.id])).rows[0].n, ledgerBefore);
  assert.deepEqual(await invariants(c), []);
  const board = await other.api.rpc('get_leaderboard', { p_season_id: null, p_sort: 'return' });
  assert.equal(board.error, null);
  assert.ok(!(board.data as Array<{ username: string }>).some((x) => /erase_me|removed_/.test(x.username)), 'erased player is not shown');
  assert.equal((await other.api.rpc('get_snapshot')).error, null, 'other player unaffected');
});

test('erase: unknown name fails; players and the server key cannot call it', async () => {
  await assert.rejects(c.query(`select xtal_private.admin_erase_player('nobody_here')`), /no player named/);
  const p = await signedIn('erase_probe');
  const viaPlayer = await p.api.schema('xtal_private' as never).rpc('admin_erase_player', { p_username: 'erase_probe' });
  assert.ok(viaPlayer.error, 'players cannot reach the private schema');
  const viaPublic = await p.api.rpc('admin_erase_player', { p_username: 'erase_probe' });
  assert.ok(viaPublic.error, 'no public function exists');
  const viaServer = await p.admin.rpc('admin_erase_player', { p_username: 'erase_probe' });
  assert.ok(viaServer.error, 'not even the server key can call it');
  assert.equal((await c.query(`select count(*)::int n from public.profiles where username = 'erase_probe'`)).rows[0].n, 1);
});
