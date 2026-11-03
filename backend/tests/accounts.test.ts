// Account safety (revoked/expired codes, suspension, shared-browser flag, trade-overlap report)
// and lighter polling (server-suggested poll interval, own balances in /market). LOCAL only.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { addCode, addPlayer, asUser, closeAll, connect, freshSeason, invariants, trade, tradeError } from './helpers.ts';

let c: pg.Client;
let tickers: string[];
before(async () => { c = await connect(); });
after(closeAll);
beforeEach(async () => { ({ tickers } = await freshSeason(c, 3)); });

const q1 = async (sql: string, params: unknown[] = []) => (await c.query(sql, params)).rows[0];
// Joins exactly as Auth does: an auth.users insert fires the invite trigger.
const joinWith = (username: string, code: string) => c.query(
  `insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data, created_at, updated_at)
   values ($1, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', $2, $3, now(), now())`,
  [randomUUID(), `${username}@xtal.local`, JSON.stringify({ username, invite_code: code })]);
const market = (user: string, since: string | null = null) =>
  asUser(c, user, async () => (await c.query('select public.get_market($1) m', [since])).rows[0].m);

test('revoked and expired codes are refused like unknown ones; the code stays unused; valid codes still work', async () => {
  const revoked = await addCode(c), expired = await addCode(c), later = await addCode(c);
  await c.query(`update public.invite_codes set revoked_at = now() where code = $1`, [revoked]);
  await c.query(`update public.invite_codes set expires_at = now() - interval '1 minute' where code = $1`, [expired]);
  await c.query(`update public.invite_codes set expires_at = now() + interval '1 day' where code = $1`, [later]);
  await assert.rejects(joinWith('revoked_kid', revoked), /JOIN_REJECTED/);
  await assert.rejects(joinWith('expired_kid', expired), /JOIN_REJECTED/);
  await joinWith('in_time_kid', later);
  const r = (await c.query(`select code, used_by is not null used from public.invite_codes where code = any($1) order by code`,
    [[revoked, expired, later]])).rows;
  assert.deepEqual(Object.fromEntries(r.map((x) => [x.code, x.used])), { [revoked]: false, [expired]: false, [later]: true });
  // A used code can't be revoked afterwards (the history stays honest).
  await assert.rejects(c.query(`update public.invite_codes set revoked_at = now() where code = $1`, [later]), /invite_not_revoked_after_use/);
});

test('suspended: can read, cannot trade, unranked (others stay 1..n), no history row and no new-season cash', async () => {
  const [a, b, d] = [await addPlayer(c, 'sus_a'), await addPlayer(c, 'sus_b'), await addPlayer(c, 'sus_c')];
  await trade(c, a, tickers[0], 'buy', '1000');
  await trade(c, b, tickers[1], 'buy', '500');
  await c.query(`update public.profiles set suspended_at = now(), suspended_note = 'extra account' where user_id = $1`, [a]);
  assert.equal(await tradeError(c, a, tickers[0], 'buy', '500'), 'ACCOUNT_SUSPENDED');
  assert.ok((await market(a)).pools.length === 3); // reading still works
  const ranks = (await c.query(`select user_id::text, rank from xtal_private.season_standings((select id from public.seasons where status = 'open'))`)).rows;
  assert.equal(ranks.find((r) => r.user_id === a).rank, null);
  assert.deepEqual(ranks.filter((r) => r.rank !== null).map((r) => Number(r.rank)).sort(), [1, 2]);
  await c.query('select xtal_private.refresh_leaderboard()');
  const board = (await asUser(c, b, async () => (await c.query('select username from public.get_leaderboard(null)')).rows)).map((r) => r.username);
  assert.deepEqual(board.sort(), ['sus_b', 'sus_c']);
  // Reset: no final standing for the suspended account, no wallet in the next season; invariants hold.
  await c.query(`update public.seasons set starts_at = now() - interval '2 hours', ends_at = now() - interval '1 second' where status = 'open'`);
  const reset = (await q1(`select xtal_private.run_job('season_clock') r`)).r;
  assert.equal(reset.action, 'reset');
  assert.equal((await q1(`select count(*)::int n from public.leaderboard_history where user_id = $1`, [a])).n, 0);
  assert.equal((await q1(`select count(*)::int n from public.leaderboard_history`)).n, 2);
  assert.equal((await q1(`select count(*)::int n from public.wallets where user_id = $1 and season_id = $2`, [a, reset.new_season_id])).n, 0);
  assert.equal((await q1(`select count(*)::int n from public.wallets where user_id = $1 and season_id = $2`, [d, reset.new_season_id])).n, 1);
  assert.deepEqual(await invariants(c), []);
});

test('shared-browser flag: server-only recording; admin view lists browsers used by 2+ accounts; 30-day cleanup', async () => {
  const [a, b, d] = [await addPlayer(c, 'br_a'), await addPlayer(c, 'br_b'), await addPlayer(c, 'br_c')];
  const shared = 'a'.repeat(64), solo = 'b'.repeat(64);
  await assert.rejects(asUser(c, a, () => c.query(`select public.server_record_browser($1, $2)`, [shared, a])), /permission denied/);
  await assert.rejects(asUser(c, null, () => c.query(`select public.server_record_browser($1, $2)`, [shared, a])), /permission denied/);
  await c.query('begin'); await c.query('set local role service_role');
  for (const [h, u] of [[shared, a], [shared, b], [shared, a], [solo, d], ['not-a-hash', d]]) {
    await c.query(`select public.server_record_browser($1, $2)`, [h, u]);
  }
  await c.query('commit');
  const flagged = (await c.query('select * from xtal_private.admin_shared_browsers(7)')).rows;
  assert.equal(flagged.length, 1);
  assert.deepEqual(flagged[0].accounts, ['br_a', 'br_b']);
  assert.equal(flagged[0].browser, 'aaaaaaaa'); // only a short prefix of the hash is ever shown
  assert.equal((await q1(`select times from xtal_private.browser_signins where browser_hash = $1 and user_id = $2`, [shared, a])).times, 2);
  await c.query(`update xtal_private.browser_signins set last_at = now() - interval '31 days' where browser_hash = $1`, [solo]);
  const cleaned = (await q1(`select xtal_private.cleanup_job_history() r`)).r;
  assert.equal(cleaned.browser_rows, 1);
});

test('trade-overlap report finds two accounts repeatedly trading one ticker in opposite directions', async () => {
  const [a, b] = [await addPlayer(c, 'ov_a'), await addPlayer(c, 'ov_b')];
  for (let i = 0; i < 4; i++) {
    await trade(c, a, tickers[0], 'buy', '500');
    const held = (await q1(`select coins::text from public.holdings where user_id = $1 and ticker_id = $2`, [a, tickers[0]])).coins;
    await trade(c, b, tickers[0], 'buy', '300');
    const heldB = (await q1(`select coins::text from public.holdings where user_id = $1 and ticker_id = $2`, [b, tickers[0]])).coins;
    await trade(c, b, tickers[0], 'sell', heldB);
    void held;
  }
  const r = (await c.query('select * from xtal_private.admin_trade_overlap(null, 3)')).rows;
  assert.ok(r.some((x) => [x.account_a, x.account_b].sort().join() === 'ov_a,ov_b' && Number(x.pairs) >= 3), JSON.stringify(r));
});

test('poll_ms: quiet, normal, peak and after hours; /market carries the caller\'s own cash and holdings', async () => {
  const a = await addPlayer(c, 'poll_me');
  // Pin the after-hours window away from now so day-time branches are tested first.
  const hour = Number((await q1(`select extract(hour from now() at time zone 'America/Los_Angeles')::int h`)).h);
  const away = (hour + 12) % 24;
  // Production runs poll_quiet_ms = poll_normal_ms = 15000 (the column default since 20261103180000); a distinct
  // quiet value here keeps the quiet branch observable.
  await c.query(`update xtal_private.engine_config set ah_start_hour = $1, ah_end_hour = $2, poll_quiet_ms = 60000`, [away, (away + 1) % 24]);
  assert.equal((await market(a, null)).poll_ms, 60000);            // no trade in 30 minutes: quiet
  await trade(c, a, tickers[0], 'buy', '500');
  const m1 = await market(a, null);
  assert.equal(m1.poll_ms, 15000);                                   // one recent trade: normal
  assert.equal(m1.me.cash, String(10000n - 500n));
  assert.deepEqual(m1.me.holdings.map((h: any) => h.ticker_id), [tickers[0]]);
  assert.ok(m1.me.last_receipt_id);
  await trade(c, a, tickers[1], 'buy', '500');
  await trade(c, a, tickers[2], 'buy', '500');
  const m2 = await market(a, m1.version);
  assert.equal(m2.poll_ms, 5000);                                    // 3 trades in 5 minutes: peak
  assert.equal(m2.me.holdings.length, 3);
  const same = await market(a, m2.version);
  assert.equal(same.changed, false);
  assert.equal(same.poll_ms, 5000);
  assert.equal(same.me, undefined);                                  // unchanged polls stay tiny
  await c.query(`update xtal_private.engine_config set ah_start_hour = $1, ah_end_hour = $2`, [hour, (hour + 1) % 24]);
  assert.equal((await market(a, null)).poll_ms, 45000);             // after hours wins
  await assert.rejects(c.query(`update xtal_private.engine_config set poll_peak_ms = 1000`), /check constraint/);
});
