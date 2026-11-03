// Friends, blocking and the available-cash ranking (migration 20261103000000). Disposable stack only.
// Every call goes through the public functions as a signed-in player (or anon), never through the tables.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { addPlayer, asUser, closeAll, connect, freshSeason, forgetSession, invariants } from './helpers.ts';

let c: pg.Client;
before(async () => { c = await connect(); });
after(closeAll);

type Player = { id: string; username: string; rank: string | null; returnBps: string | null };
type Overview = { friends: Player[]; incoming: { id: string; player: Player }[]; outgoing: { id: string; player: Player }[]; blocked: Player[] };

const one = (uid: string | null, sql: string, params: unknown[] = []) =>
  asUser(c, uid, async () => (await c.query(sql, params)).rows[0]?.r);
const friends = (uid: string) => one(uid, 'select public.get_friends() r') as Promise<Overview>;
const find = (uid: string, name: string) => one(uid, 'select public.find_player($1) r', [name]);
const act = (uid: string, kind: string, target: string, requestId: string | null = null, key = randomUUID()) =>
  one(uid, 'select public.friend_action($1, $2, $3, $4) r', [kind, target, requestId, key]) as Promise<Overview>;
const err = async (p: Promise<unknown>) => { try { await p; } catch (e: any) { return e.message as string; } return 'NO_ERROR'; };
// Opaque id of `name` as `viewer` sees it, from an exact lookup.
const idOf = async (viewer: string, name: string) => ((await find(viewer, name)) as { player: Player }).player.id;
const names = (list: Player[]) => list.map((p) => p.username).sort();

let A: string, B: string, C: string;
beforeEach(async () => {
  await freshSeason(c, 2);
  A = await addPlayer(c, 'alpha_one');
  B = await addPlayer(c, 'bravo_two');
  C = await addPlayer(c, 'charlie_three');
});

test('access: anon cannot call anything; no session is refused; private tables are unreadable', async () => {
  for (const sql of ['select public.get_friends()', `select public.find_player('bravo_two')`,
                     `select public.friend_action('block', '${randomUUID()}', null, '${randomUUID()}')`,
                     'select * from public.get_cash_leaderboard()']) {
    assert.match(await err(one(null, sql)), /permission denied/, sql);
  }
  forgetSession(A);
  assert.equal(await err(friends(A)), 'NOT_AUTHENTICATED');
  for (const t of ['friend_requests', 'friendships', 'player_blocks', 'player_refs', 'social_attempts', 'social_actions']) {
    assert.match(await err(one(B, `select count(*) r from xtal_private.${t}`)), /permission denied/, t);
  }
  const grants = (await c.query(`select p.proname, has_function_privilege('anon', p.oid, 'EXECUTE') anon,
      has_function_privilege('authenticated', p.oid, 'EXECUTE') auth from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where (n.nspname = 'xtal_private' and p.proname like 'social%') order by 1`)).rows;
  assert.ok(grants.length >= 7 && grants.every((g) => !g.anon && !g.auth), JSON.stringify(grants));
});

test('lookup: exact username only; missing, self, suspended, beta and blocking-you all look the same (null)', async () => {
  const hit = await find(A, 'bravo_two');
  assert.deepEqual(Object.keys(hit).sort(), ['player', 'relationship']);
  assert.deepEqual(Object.keys(hit.player).sort(), ['id', 'rank', 'returnBps', 'username']);
  assert.equal(hit.player.username, 'bravo_two');
  assert.equal(hit.relationship, 'none');
  assert.notEqual(hit.player.id, B, 'the opaque id is not the account id');
  assert.equal(await idOf(C, 'bravo_two'), hit.player.id, 'stable across viewers');
  for (const q of ['nobody_here', 'BRAVO_TWO', 'bravo', 'bravo_two ', 'alpha_one', "x' or 1=1 --", ''])
    assert.equal(await find(A, q), null, q);
  await c.query(`update public.profiles set suspended_at = now() where user_id = $1`, [C]);
  assert.equal(await find(A, 'charlie_three'), null, 'suspended');
  const D = await addPlayer(c, 'delta_four');
  await c.query(`insert into xtal_private.beta_accounts (slot, username, token_digest, user_id) values (1, 'delta_four', $1, $2)`,
    ['ab'.repeat(32), D]);
  assert.equal(await find(A, 'delta_four'), null, 'beta account');
  await act(B, 'block', await idOf(B, 'alpha_one'));
  assert.equal(await find(A, 'bravo_two'), null, 'B blocked A: A cannot tell B exists');
  assert.equal((await find(B, 'alpha_one')).relationship, 'blocked', 'B sees its own block');
});

test('lookup is rate limited: 30 per 10 minutes, misses count too', async () => {
  for (let i = 0; i < 30; i++) await find(A, i % 2 ? 'bravo_two' : `missing_${i}`);
  assert.equal(await err(find(A, 'bravo_two')), 'RATE_LIMITED');
  assert.equal((await find(B, 'alpha_one')).relationship, 'none', 'other players unaffected');
});

test('request, accept: both see the friendship; projections carry only approved fields', async () => {
  const b = await idOf(A, 'bravo_two');
  let o = await act(A, 'request', b);
  assert.deepEqual(o.outgoing.map((r) => r.player.username), ['bravo_two']);
  const inB = await friends(B);
  assert.deepEqual(inB.incoming.map((r) => r.player.username), ['alpha_one']);
  assert.equal((await find(B, 'alpha_one')).relationship, 'incoming');
  assert.equal((await find(A, 'bravo_two')).relationship, 'outgoing');
  o = await act(B, 'accept', await idOf(B, 'alpha_one'), inB.incoming[0].id);
  assert.deepEqual(names(o.friends), ['alpha_one']);
  assert.deepEqual(o.incoming, []);
  const oa = await friends(A);
  assert.deepEqual(names(oa.friends), ['bravo_two']);
  assert.deepEqual(oa.outgoing, []);
  const json = JSON.stringify(oa);
  for (const forbidden of ['cash', 'holding', 'wallet', 'email', 'net_worth', 'trades', B]) assert.ok(!json.includes(forbidden), forbidden);
  for (const p of oa.friends) {
    assert.deepEqual(Object.keys(p).sort(), ['id', 'rank', 'returnBps', 'username']);
    assert.ok(p.rank === null || /^[1-9]\d*$/.test(p.rank));
  }
});

test('being friends opens nothing private: A still cannot read B\'s wallet, holdings, receipts or trades', async () => {
  const b = await idOf(A, 'bravo_two');
  await act(A, 'request', b);
  await act(B, 'request', await idOf(B, 'alpha_one'));
  const ticker = (await c.query(`select ticker_id::text t from public.pools limit 1`)).rows[0].t;
  await c.query(`update public.config set value = 0 where key in ('TRADE_MIN_INTERVAL_MS', 'SELL_COOLDOWN_SECONDS')`);
  await asUser(c, B, async () => c.query(`select public.execute_trade($1, 'buy', 1000)`, [ticker]));
  const seen = await asUser(c, A, async () => (await c.query(`select
      (select count(*) from public.wallets where user_id = $1)::int wallets,
      (select count(*) from public.holdings where user_id = $1)::int holdings,
      (select count(*) from public.ledger where user_id = $1)::int ledger,
      (select count(*) from public.get_my_trades(null, 50))::int my_trades`, [B])).rows[0]);
  assert.deepEqual(seen, { wallets: 0, holdings: 0, ledger: 0, my_trades: 0 });
  const own = await asUser(c, B, async () => (await c.query(`select count(*)::int n from public.holdings where user_id = $1`, [B])).rows[0].n);
  assert.equal(own, 1, 'B can read its own holding, so the zero above is RLS, not an empty table');
  const json = JSON.stringify(await friends(A)) + JSON.stringify(await find(A, 'bravo_two'));
  for (const forbidden of ['cash', 'coins', 'holding', 'ledger', 'receipt', B]) assert.ok(!json.includes(forbidden), forbidden);
});

test('duplicates: repeating a request is a no-op; same key replays; same key, other command is refused', async () => {
  const b = await idOf(A, 'bravo_two');
  const key = randomUUID();
  await act(A, 'request', b, null, key);
  await act(A, 'request', b, null, key);
  await act(A, 'request', b);
  assert.equal((await c.query(`select count(*)::int n from xtal_private.friend_requests`)).rows[0].n, 1);
  assert.equal(await err(act(A, 'cancel', b, null, key)), 'REQUEST_ID_REUSED');
  assert.equal(await err(act(A, 'dance', b)), 'INVALID_REQUEST');
  assert.equal(await err(act(A, 'request', 'not-a-uuid')), 'INVALID_REQUEST');
  assert.equal(await err(act(A, 'request', randomUUID())), 'PLAYER_UNAVAILABLE', 'unknown id');
});

test('yourself: cannot request or block yourself', async () => {
  const a = await idOf(B, 'alpha_one');
  assert.equal(await err(act(A, 'request', a)), 'INVALID_REQUEST');
  assert.equal(await err(act(A, 'block', a)), 'INVALID_REQUEST');
});

test('crossed requests become a friendship; decline, cancel and stale accepts change nothing', async () => {
  const b = await idOf(A, 'bravo_two'), a = await idOf(B, 'alpha_one'), cc = await idOf(A, 'charlie_three');
  await act(A, 'request', b);
  const o = await act(B, 'request', a);
  assert.deepEqual(names(o.friends), ['alpha_one']);
  assert.equal((await c.query(`select count(*)::int n from xtal_private.friend_requests`)).rows[0].n, 0);

  const sent = await act(A, 'request', cc);
  const reqId = sent.outgoing[0].id;
  await act(A, 'cancel', cc, reqId);
  const stale = await act(C, 'accept', await idOf(C, 'alpha_one'), reqId);
  assert.deepEqual(stale.friends, [], 'accepting a canceled request does nothing');
  const again = await act(A, 'request', cc);
  assert.notEqual(again.outgoing[0].id, reqId, 'a new request gets a new id');
  await act(C, 'decline', await idOf(C, 'alpha_one'), again.outgoing[0].id);
  assert.deepEqual((await friends(A)).outgoing, []);
  assert.deepEqual((await friends(C)).friends, []);
});

test('remove ends the friendship for both', async () => {
  const b = await idOf(A, 'bravo_two');
  await act(A, 'request', b);
  await act(B, 'request', await idOf(B, 'alpha_one'));
  await act(A, 'remove', b);
  assert.deepEqual((await friends(A)).friends, []);
  assert.deepEqual((await friends(B)).friends, []);
});

test('block: withdraws requests, hides the friend for the blocker only, refuses new requests; unblock restores', async () => {
  const b = await idOf(A, 'bravo_two'), a = await idOf(B, 'alpha_one'), cc = await idOf(B, 'charlie_three');
  await act(A, 'request', b);
  await act(B, 'request', a);                         // friends
  await act(C, 'request', await idOf(C, 'bravo_two'));  // pending C -> B
  let o = await act(B, 'block', cc);
  assert.deepEqual(o.incoming, [], 'C\'s request withdrawn');
  assert.deepEqual(names(o.blocked), ['charlie_three']);
  assert.deepEqual((await friends(C)).outgoing, [], 'C no longer sees a pending request');
  assert.equal(await err(act(C, 'request', await idOf(A, 'bravo_two'))), 'PLAYER_UNAVAILABLE');
  assert.equal(await err(act(B, 'request', cc)), 'UNBLOCK_FIRST');

  o = await act(B, 'block', a);
  assert.deepEqual(o.friends, [], 'blocked friend hidden from the blocker');
  assert.deepEqual(names((await friends(A)).friends), ['bravo_two'], 'the blocked player is not told');
  o = await act(B, 'unblock', a);
  assert.deepEqual(names(o.friends), ['alpha_one'], 'unblock restores the kept friendship');
  assert.deepEqual(o.incoming, [], 'unblock does not create or accept requests');
  await act(B, 'block', a, null);
  await act(B, 'block', a);                            // repeat is a no-op
  assert.equal((await c.query(`select count(*)::int n from xtal_private.player_blocks where blocked = $1`, [A])).rows[0].n, 1);
});

test('two players at once: crossed requests and double accepts end in exactly one friendship', async () => {
  const c2 = await connect();
  const as = (client: pg.Client, uid: string, sql: string, params: unknown[]) =>
    (async () => {
      await client.query('begin');
      await client.query(`select set_config('request.jwt.claims', $1, true)`,
        [JSON.stringify({ sub: uid, role: 'authenticated', session_id: (await c.query(`select id::text from auth.sessions where user_id = $1`, [uid])).rows[0].id })]);
      await client.query('set local role authenticated');
      try { const r = (await client.query(sql, params)).rows[0]; await client.query('commit'); return r; }
      catch (e) { await client.query('rollback'); throw e; }
    })();
  const b = await idOf(A, 'bravo_two'), a = await idOf(B, 'alpha_one');
  const sql = 'select public.friend_action($1, $2, null, $3) r';
  for (let round = 0; round < 5; round++) {
    await c.query('delete from xtal_private.friendships; delete from xtal_private.friend_requests; delete from xtal_private.social_attempts');
    await Promise.all([as(c, A, sql, ['request', b, randomUUID()]), as(c2, B, sql, ['request', a, randomUUID()])]);
    const n = (await c.query(`select (select count(*) from xtal_private.friendships)::int f, (select count(*) from xtal_private.friend_requests)::int r`)).rows[0];
    assert.deepEqual(n, { f: 1, r: 0 }, `round ${round}`);
  }
  await c.query('delete from xtal_private.friendships; delete from xtal_private.friend_requests; delete from xtal_private.social_attempts');
  const sent = await act(A, 'request', b);
  const accept = 'select public.friend_action($1, $2, $3, $4) r';
  const key = randomUUID();
  const rs = await Promise.allSettled([as(c, B, accept, ['accept', a, sent.outgoing[0].id, key]),
                                       as(c2, B, accept, ['accept', a, sent.outgoing[0].id, key])]);
  assert.ok(rs.every((r) => r.status === 'fulfilled'), JSON.stringify(rs));
  assert.equal((await c.query(`select count(*)::int n from xtal_private.friendships`)).rows[0].n, 1);
  assert.equal((await c.query(`select count(*)::int n from xtal_private.social_actions where key = $1`, [key])).rows[0].n, 1);
  await c2.end();
});

test('suspended players disappear and cannot be requested; erasure deletes their social data', async () => {
  const b = await idOf(A, 'bravo_two'), cc = await idOf(A, 'charlie_three');
  await act(A, 'request', b);
  await act(B, 'request', await idOf(B, 'alpha_one'));
  await act(A, 'request', cc);
  await c.query(`update public.profiles set suspended_at = now() where user_id = $1`, [B]);
  const o = await friends(A);
  assert.deepEqual(o.friends, [], 'suspended friend hidden');
  assert.equal(await err(act(A, 'request', b)), 'PLAYER_UNAVAILABLE');
  assert.equal(await err(friends(B)), 'ACCOUNT_SUSPENDED');
  await c.query(`update public.profiles set suspended_at = null where user_id = $1`, [B]);
  assert.deepEqual(names((await friends(A)).friends), ['bravo_two'], 'lifting a suspension restores it');

  await c.query(`select xtal_private.admin_erase_player('charlie_three')`);
  const left = (await c.query(`select (select count(*) from xtal_private.friend_requests where $1 in (from_user, to_user))::int r,
      (select count(*) from xtal_private.player_refs where user_id = $1)::int f`, [C])).rows[0];
  assert.deepEqual(left, { r: 0, f: 0 });
  assert.equal(await err(act(A, 'request', cc)), 'PLAYER_UNAVAILABLE', 'old id no longer resolves');
  assert.deepEqual((await friends(A)).outgoing, []);
});

test('expired requests (30 days) are not shown, cannot be accepted, and a new request replaces them', async () => {
  const b = await idOf(A, 'bravo_two');
  const sent = await act(A, 'request', b);
  await c.query(`update xtal_private.friend_requests set created_at = now() - interval '31 days'`);
  assert.deepEqual((await friends(A)).outgoing, []);
  assert.deepEqual((await friends(B)).incoming, []);
  assert.equal((await find(A, 'bravo_two')).relationship, 'none');
  const o = await act(B, 'accept', await idOf(B, 'alpha_one'), sent.outgoing[0].id);
  assert.deepEqual(o.friends, []);
  const again = await act(A, 'request', b);
  assert.equal(again.outgoing.length, 1);
  assert.notEqual(again.outgoing[0].id, sent.outgoing[0].id);
});

test('actions are rate limited (20 new requests per hour)', async () => {
  const ids: string[] = [];
  for (let i = 0; i < 21; i++) {
    const p = await addPlayer(c, `extra_${i}`);
    void p;
    ids.push((await asUser(c, A, async () => (await c.query(`select public.find_player($1) r`, [`extra_${i}`])).rows[0].r)).player.id);
    if (i % 25 === 24) await c.query(`delete from xtal_private.social_attempts where kind = 'find'`);
  }
  for (let i = 0; i < 20; i++) {
    if (i === 10) await c.query(`delete from xtal_private.social_attempts where kind = 'find'`);
    await act(A, 'request', ids[i]);
  }
  assert.equal(await err(act(A, 'request', ids[20])), 'RATE_LIMITED');
  await act(A, 'cancel', ids[0], (await friends(A)).outgoing.find((r) => r.player.id === ids[0])!.id);
});

test('cash ranking: current season, wallet cash only, ties share a rank, suspended left out, gate enforced', async () => {
  await c.query(`update public.wallets set cash = 700 where user_id = $1`, [A]);
  await c.query(`update public.wallets set cash = 900 where user_id = $1`, [B]);
  await c.query(`update public.wallets set cash = 700 where user_id = $1`, [C]);
  const rows = (await asUser(c, A, async () => (await c.query(`select * from public.get_cash_leaderboard()`)).rows));
  assert.deepEqual(rows.map((r) => [String(r.rank), r.username, r.cash_atoms, r.is_you]),
    [['1', 'bravo_two', '900', false], ['2', 'alpha_one', '700', true], ['2', 'charlie_three', '700', false]]);
  assert.deepEqual(Object.keys(rows[0]).sort(), ['cash_atoms', 'is_you', 'rank', 'season_id', 'username']);
  await c.query(`update public.profiles set suspended_at = now() where user_id = $1`, [C]);
  assert.equal((await asUser(c, A, async () => (await c.query(`select * from public.get_cash_leaderboard()`)).rows)).length, 2);
  // Same gate and answer as get_leaderboard: a token without a live session gets SEASON_CLOSED.
  forgetSession(B);
  assert.equal(await err(asUser(c, B, async () => c.query(`select * from public.get_cash_leaderboard()`))), 'SEASON_CLOSED');
  // put the wallets back so the books balance again
  await c.query(`update public.wallets w set cash = (select sum(cash_delta) from public.ledger l where l.user_id = w.user_id and l.season_id = w.season_id)`);
  assert.deepEqual(await invariants(c), []);
});
