// The engine and the weekly reset THROUGH THE REAL DATA API (PostgREST). PostgREST refuses an UPDATE or DELETE
// without a WHERE clause, even inside a function, and a direct database connection does not. Tests that call the
// functions over a direct connection therefore miss it: the engine's bookkeeping failed in production on the
// first signed-in poll. LOCAL stack only.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import type pg from 'pg';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { addCode, admit, closeAll, connect, freshSeason, invariants, local } from './helpers.ts';

let c: pg.Client;
let tickers: string[];
let A: { id: string; api: SupabaseClient };
let service: SupabaseClient;
const PW = 'engine-rest-pass-1';

async function player(name: string) {
  const { API_URL, ANON_KEY, SERVICE_ROLE_KEY } = local();
  const admin = createClient(API_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false } });
  const created = await admin.auth.admin.createUser({ email: `${name}@xtal.local`, password: PW, email_confirm: true,
                                                      user_metadata: { username: name, invite_code: await addCode(c) } });
  assert.equal(created.error, null);
  await admit(c, created.data.user!.id); // admitted from the launch queue, as after opening
  const api = createClient(API_URL, ANON_KEY, { auth: { persistSession: false } });
  assert.equal((await api.auth.signInWithPassword({ email: `${name}@xtal.local`, password: PW })).error, null);
  return { id: created.data.user!.id, api };
}
const curStep = async () => BigInt((await c.query(`select floor(extract(epoch from now()) / step_seconds)::bigint s from xtal_private.engine_config`)).rows[0].s);
const lastStep = async () => BigInt((await c.query('select last_step_no::text s from xtal_private.market_state')).rows[0].s);
const engineErrors = async () => (await c.query('select message from xtal_private.engine_errors')).rows.map((r) => r.message);
const rows = async (type: string) => Number((await c.query('select count(*)::int n from public.ledger where type = $1', [type])).rows[0].n);

before(async () => { c = await connect(); service = createClient(local().API_URL, local().SERVICE_ROLE_KEY, { auth: { persistSession: false } }); });
after(closeAll);
beforeEach(async () => {
  ({ tickers } = await freshSeason(c, 4));
  A = await player('rest_a');
  await c.query(`update public.config set value = case key when 'START_BALANCE' then 1000000 when 'TRADE_MIN_INTERVAL_MS' then 0 else value end`);
  // Same odds day and night, so the test does not depend on the time of day (after hours the engine fires rarely).
  await c.query(`update xtal_private.engine_config set engine_enabled = true, p_jump_bps = 5000, ah_p_jump_bps = 5000, ah_every_steps = 1`);
});

test('polling: get_market advances the engine over the API, with no engine error', async () => {
  await c.query('update xtal_private.market_state set last_step_no = $1', [String((await curStep()) - 6n)]);
  const r = await A.api.rpc('get_market', { p_since: null });
  assert.equal(r.error, null);
  assert.deepEqual(await engineErrors(), []);
  assert.equal(await lastStep(), await curStep(), 'the step baseline moved');
  assert.ok(await rows('engine') > 0, 'engine moves were applied');
  assert.deepEqual(await invariants(c), []);
});

test('polling after a long gap: one catch-up over the API', async () => {
  await c.query('update xtal_private.market_state set last_step_no = $1', [String((await curStep()) - 60n)]);
  assert.equal((await A.api.rpc('get_market', { p_since: null })).error, null);
  assert.deepEqual(await engineErrors(), []);
  assert.ok(await rows('engine_catchup') >= 2, 'catch-up rows');
  assert.ok((await c.query('select last_catchup is not null ok from xtal_private.market_state')).rows[0].ok);
  assert.deepEqual(await invariants(c), []);
});

test('a trade over the API advances the engine first (waiting mode) and succeeds', async () => {
  await c.query('update xtal_private.market_state set last_step_no = $1', [String((await curStep()) - 4n)]);
  const r = await A.api.rpc('execute_trade', { p_ticker_id: tickers[0], p_side: 'buy', p_amount: '1000' });
  assert.equal(r.error, null);
  assert.deepEqual(await engineErrors(), []);
  assert.equal(await lastStep(), await curStep());
  assert.deepEqual(await invariants(c), []);
});

test('engine switched off: the baseline still moves over the API (no backlog on re-enable)', async () => {
  await c.query('update xtal_private.engine_config set engine_enabled = false');
  await c.query('update xtal_private.market_state set last_step_no = $1', [String((await curStep()) - 6n)]);
  assert.equal((await A.api.rpc('get_market', { p_since: null })).error, null);
  assert.deepEqual(await engineErrors(), []);
  assert.equal(await lastStep(), await curStep());
  assert.equal(await rows('engine'), 0);
});

test('the Sunday reset over the API (server_weekly_reset, secret key) opens the next season', async () => {
  await c.query(`update public.seasons set starts_at = now() - interval '2 hours', ends_at = now() - interval '1 second' where status = 'open'`);
  const r = await service.rpc('server_weekly_reset');
  assert.equal(r.error, null, JSON.stringify(r.error));
  assert.equal(r.data.action, 'reset');
  assert.equal((await c.query(`select count(*)::int n from public.seasons where status = 'open'`)).rows[0].n, 1);
  assert.deepEqual(await invariants(c), []);
});

test('the money-check fallback over the API (server_invariant_check) halts trading and the engine on a violation', async () => {
  assert.equal((await service.rpc('server_invariant_check')).data.ok, true);
  await c.query('update public.wallets set cash = cash + 1 where user_id = $1', [A.id]); // breaks the closed economy
  const r = await service.rpc('server_invariant_check');
  assert.equal(r.error, null, JSON.stringify(r.error));
  assert.equal(r.data.ok, false);
  assert.equal(r.data.engine_enabled, false);
  assert.equal(r.data.trading_halted, true);
});
