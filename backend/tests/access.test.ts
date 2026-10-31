// Access control through the real Data API (PostgREST) and direct role checks.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import type pg from 'pg';
import { createClient } from '@supabase/supabase-js';
import { addPlayer, admit, asUser, closeAll, connect, freshSeason, local, trade } from './helpers.ts';

let c: pg.Client;
let tickers: string[];
let alice: string, bob: string;
const TABLES = ['config', 'profiles', 'invite_codes', 'seasons', 'tickers', 'pools', 'wallets', 'holdings', 'ledger', 'leaderboard_history'];

before(async () => {
  c = await connect();
  ({ tickers } = await freshSeason(c));
  alice = await addPlayer(c, 'alice_a');
  bob = await addPlayer(c, 'bob_a');
  await trade(c, bob, tickers[0], 'buy', '1000');
});
after(closeAll);

test('anon and authenticated roles cannot write any table directly', async () => {
  for (const role of [null, alice]) {
    for (const t of TABLES) {
      const col: Record<string, string> = { config: 'value', profiles: 'username', invite_codes: 'batch', seasons: 'status', tickers: 'name', pools: 'cash', wallets: 'cash', holdings: 'coins', ledger: 'fee', leaderboard_history: 'rank' };
      for (const sql of [`insert into public.${t} default values`, `update public.${t} set ${col[t]} = ${col[t]}`, `delete from public.${t}`]) {
        await assert.rejects(asUser(c, role, () => c.query(sql)), /permission denied/, `${role ? 'authenticated' : 'anon'}: ${sql}`);
      }
    }
  }
});

test('service_role cannot modify financial tables or the ledger', async () => {
  for (const t of ['wallets', 'holdings', 'pools', 'ledger', 'config']) {
    await c.query('begin'); await c.query('set local role service_role');
    await assert.rejects(c.query(`delete from public.${t}`), /permission denied/, t);
    await c.query('rollback');
  }
});

test('ledger is immutable even for the table owner', async () => {
  await assert.rejects(c.query(`update public.ledger set fee = 0`), /append-only/);
  await assert.rejects(c.query(`delete from public.ledger`), /append-only/);
  await assert.rejects(c.query(`truncate public.ledger cascade`), /append-only/);
});

test('players read only their own wallet, holdings and ledger; profiles only through get_profile', async () => {
  const rows: Record<string, any> = await asUser(c, alice, async () => ({
    wallets: (await c.query('select user_id from public.wallets')).rows,
    holdings: (await c.query('select user_id from public.holdings')).rows,
    ledger: (await c.query('select distinct user_id from public.ledger')).rows,
  }));
  // Each denied read in its own transaction (a denial aborts the transaction it happens in).
  const denied = (sql: string) => asUser(c, alice, () => c.query(sql)).then(() => 'readable', (e) => e.message);
  Object.assign(rows, { profiles: await denied('select username from public.profiles'),
                        invites: await denied('select * from public.invite_codes') });
  assert.deepEqual(rows.wallets, [{ user_id: alice }]);
  assert.deepEqual(rows.holdings, []);
  assert.deepEqual(rows.ledger, [{ user_id: alice }]);
  assert.match(rows.profiles, /permission denied/); // own profile comes from get_profile (no admin fields)
  assert.match(rows.invites, /permission denied/);
});

test('private schema and server/admin functions are not callable by players', async () => {
  for (const sql of [
    'select * from xtal_private.admin_alerts',
    'select xtal_private.check_invariants()',
    `select xtal_private.admin_set_trading_halted(true)`,
    'select public.server_weekly_reset()',
    'select public.server_invariant_check()',
    `select public.server_join_attempt(repeat('a', 64))`,
  ]) {
    await assert.rejects(asUser(c, alice, () => c.query(sql)), /permission denied/, sql);
  }
});

test('Data API: anon is denied; signed-in calls return bigint values as strings', async () => {
  const { API_URL, ANON_KEY } = local();
  const anon = createClient(API_URL, ANON_KEY, { auth: { persistSession: false } });
  const t = await anon.rpc('execute_trade', { p_ticker_id: tickers[0], p_side: 'buy', p_amount: '500' });
  assert.ok(t.error, 'anon trade must fail');
  const w = await anon.from('wallets').select('*');
  assert.ok(w.error || (w.data ?? []).length === 0, 'anon must not read wallets');
  const snap = await anon.rpc('get_snapshot');
  assert.ok(snap.error);
});

test('Data API: authenticated player end to end through PostgREST with a real session', async () => {
  const { API_URL, ANON_KEY, SERVICE_ROLE_KEY } = local();
  const admin = createClient(API_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false } });
  const code = (await c.query(`insert into public.invite_codes (code, batch) values ('APXQ2345', 'test') returning code`)).rows[0].code;
  const created = await admin.auth.admin.createUser({ email: 'carol_api@xtal.local', password: 'correct-horse-9', email_confirm: true, user_metadata: { username: 'carol_api', invite_code: code } });
  assert.equal(created.error, null);
  await admit(c, created.data.user!.id); // admitted from the launch queue, as after opening
  const player = createClient(API_URL, ANON_KEY, { auth: { persistSession: false } });
  const signIn = await player.auth.signInWithPassword({ email: 'carol_api@xtal.local', password: 'correct-horse-9' });
  assert.equal(signIn.error, null);
  const r = await player.rpc('execute_trade', { p_ticker_id: tickers[1], p_side: 'buy', p_amount: '777' });
  assert.equal(r.error, null);
  assert.equal(typeof r.data.coins, 'string');
  assert.equal(r.data.wallet_cash, '9223');
  // Amounts beyond JS safe integers are passed as strings and handled exactly (rejected by limits).
  const big = await player.rpc('execute_trade', { p_ticker_id: tickers[1], p_side: 'buy', p_amount: '9007199254740993' });
  assert.equal(big.error?.message, 'ABOVE_MAXIMUM');
  const others = await player.from('wallets').select('user_id');
  assert.deepEqual(others.data?.map((x) => x.user_id), [created.data.user!.id]);
  const direct = await player.from('wallets').update({ cash: 999999 }).eq('user_id', created.data.user!.id).select();
  assert.ok(direct.error, 'direct wallet update must be denied');
  const lb = await player.rpc('get_leaderboard');
  assert.equal(lb.error, null);
  assert.deepEqual(Object.keys(lb.data[0]).sort(), ['is_you', 'pct_return_bps', 'rank', 'trades', 'username']);
});
