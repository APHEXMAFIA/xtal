// Owner pause from Settings (migration 20261104162356_owner_settings_pause): only an account listed in
// xtal_private.owner_accounts, with a live session of its own, can pause or resume; resume refuses while the books don't
// balance and never leaves a catch-up backlog. Disposable stack only.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import type pg from 'pg';
import { addPlayer, asUser, closeAll, connect, forgetSession, freshSeason, invariants, trade } from './helpers.ts';

let c: pg.Client;
before(async () => { c = await connect(); });
after(closeAll);

const one = (uid: string | null, sql: string, params: unknown[] = []) =>
  asUser(c, uid, async () => (await c.query(sql, params)).rows[0]?.r);
const controls = (uid: string | null) => one(uid, 'select public.owner_controls() r') as Promise<Record<string, unknown>>;
const setPaused = (uid: string | null, paused: boolean | null) =>
  one(uid, 'select public.owner_set_paused($1) r', [paused]) as Promise<Record<string, unknown>>;
const err = async (p: Promise<unknown>) => { try { await p; } catch (e: any) { return e.message as string; } return 'NO_ERROR'; };
const q1 = async (sql: string, params: unknown[] = []) => (await c.query(sql, params)).rows[0];
const halted = async () => Number((await q1(`select value from public.config where key = 'TRADING_HALTED'`)).value);

let owner: string, player: string, tickers: string[], auditFrom = 0;
beforeEach(async () => {
  const w = await freshSeason(c, 2);
  tickers = w.tickers;
  owner = await addPlayer(c, 'owner_acct');
  player = await addPlayer(c, 'plain_player');
  await c.query(`insert into xtal_private.owner_accounts (user_id) values ($1)`, [owner]);
  await c.query(`update public.config set value = 0 where key = 'TRADING_HALTED'`);
  auditFrom = Number((await q1(`select coalesce(max(id), 0) m from xtal_private.operator_audit`)).m);
  // Each test starts a fresh rate-limit window (earlier tests and earlier runs are within the same minute).
  await c.query(`update xtal_private.operator_audit set occurred_at = occurred_at - interval '2 minutes' where detail ->> 'via' = 'settings'`);
});

test('nobody but the listed owner account sees or flips the switch, and the table is off limits', async () => {
  assert.deepEqual(await controls(player), { owner: false });
  assert.deepEqual(await setPaused(player, true), { error: 'DENIED' });
  assert.equal(await halted(), 0);
  assert.match(await err(controls(null)), /permission denied/);
  assert.match(await err(setPaused(null, true)), /permission denied/);
  assert.match(await err(one(player, 'select count(*) r from xtal_private.owner_accounts')), /permission denied/);
  assert.match(await err(one(owner, 'select xtal_private.owner_caller() r')), /permission denied/);
  assert.match(await err(one(player, `insert into xtal_private.owner_accounts (user_id) values (auth.uid()) returning 1 r`)), /permission denied/);
  // No audit row for refused calls.
  assert.equal(Number((await q1(`select count(*) n from xtal_private.operator_audit where detail ->> 'via' = 'settings' and id > $1`, [auditFrom])).n), 0);
});

test('the owner account without a live session, or suspended, is refused', async () => {
  forgetSession(owner);
  assert.deepEqual(await controls(owner), { owner: false });
  assert.deepEqual(await setPaused(owner, true), { error: 'DENIED' });
  const sid = (await q1(`insert into auth.sessions (id, user_id, created_at, updated_at, aal, not_after)
                         values (gen_random_uuid(), $1, now(), now(), 'aal1', now() - interval '1 minute') returning id`, [owner])).id;
  const expired = sid;
  await c.query('begin');
  await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: owner, role: 'authenticated', session_id: expired })]);
  await c.query('set local role authenticated');
  const r = (await c.query('select public.owner_set_paused(true) r')).rows[0].r;
  await c.query('rollback');
  assert.deepEqual(r, { error: 'DENIED' });
  // A session id that isn't a uuid.
  await c.query('begin');
  await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: owner, role: 'authenticated', session_id: 'nope' })]);
  await c.query('set local role authenticated');
  const bad = (await c.query('select public.owner_controls() r')).rows[0].r;
  await c.query('rollback');
  assert.deepEqual(bad, { owner: false });
  assert.equal(await halted(), 0);
});

test('suspended owner account is refused', async () => {
  await c.query(`update public.profiles set suspended_at = now() where user_id = $1`, [owner]);
  assert.deepEqual(await setPaused(owner, true), { error: 'DENIED' });
  assert.equal(await halted(), 0);
});

test('pause stops trading; resume reopens it with no catch-up backlog; both are audited', async () => {
  assert.deepEqual(await controls(owner), { owner: true, paused: false, banner: null });
  const p = await setPaused(owner, true);
  assert.equal(p.ok, true);
  assert.equal(p.paused, true);
  assert.equal(await halted(), 1);
  assert.deepEqual(await controls(owner), { owner: true, paused: true, banner: null });
  assert.equal(await err(trade(c, player, tickers[0], 'buy', '1000')), 'TRADING_HALTED');
  // Market time passes while paused and nobody polls.
  await c.query(`update xtal_private.market_state set last_step_no = last_step_no - 500 where true`);
  const r = await setPaused(owner, false);
  assert.equal(r.ok, true);
  assert.equal(r.paused, false);
  assert.equal(await halted(), 0);
  const behind = Number((await q1(`select floor(extract(epoch from now()) / 15)::bigint - last_step_no d from xtal_private.market_state`)).d);
  assert.ok(behind <= 0, `baseline moved to now (behind ${behind})`);
  await trade(c, player, tickers[0], 'buy', '1000');
  const audit = (await c.query(`select action, detail ->> 'via' via, (detail ->> 'was_paused')::boolean was from xtal_private.operator_audit
                                 where detail ->> 'via' = 'settings' and id > $1 order by id`, [auditFrom])).rows;
  assert.deepEqual(audit, [{ action: 'trading_pause', via: 'settings', was: false }, { action: 'trading_resume', via: 'settings', was: true }]);
  assert.deepEqual(await invariants(c), []);
});

test('resume while already open leaves the engine baseline alone (a quiet period still catches up)', async () => {
  await c.query(`update xtal_private.market_state set last_step_no = last_step_no - 100 where true`);
  const before = (await q1(`select last_step_no from xtal_private.market_state`)).last_step_no;
  const r = await setPaused(owner, false);
  assert.equal(r.ok, true);
  assert.equal((await q1(`select last_step_no from xtal_private.market_state`)).last_step_no, before);
});

test('resume refuses while the books do not balance, and stays paused', async () => {
  await setPaused(owner, true);
  await c.query(`update public.wallets set cash = cash + 1 where user_id = $1`, [player]);
  try {
    const r = await setPaused(owner, false);
    assert.equal(r.ok, false);
    assert.ok(Array.isArray(r.violations) && (r.violations as unknown[]).length > 0);
    assert.equal(await halted(), 1);
  } finally {
    await c.query(`update public.wallets set cash = cash - 1 where user_id = $1`, [player]);
  }
});

test('invalid input and the rate limit', async () => {
  assert.deepEqual(await setPaused(owner, null), { error: 'INVALID' });
  for (let i = 0; i < 10; i++) await setPaused(owner, i % 2 === 0);
  assert.deepEqual(await setPaused(owner, true), { error: 'RATE_LIMITED' });
});
