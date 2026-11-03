// Player inbox (migration 20261103060000): trade receipts, friend events, season results, read state. Disposable
// stack only. Players call the public functions as themselves; the season close is simulated by writing final
// standings the way the reset does.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { addPlayer, asUser, closeAll, connect, freshSeason } from './helpers.ts';

let c: pg.Client;
before(async () => { c = await connect(); });
after(closeAll);

type Item = { id: string; kind: string; at: string; unread: boolean; [k: string]: unknown };
type Inbox = { unread: number; items: Item[] };
const one = (uid: string | null, sql: string, params: unknown[] = []) =>
  asUser(c, uid, async () => (await c.query(sql, params)).rows[0]?.r);
const inbox = (uid: string, before: string | null = null, limit = 30) =>
  one(uid, 'select public.get_inbox($1, $2) r', [before, limit]) as Promise<Inbox>;
const markRead = (uid: string, through: string) => one(uid, 'select public.mark_inbox_read($1) r', [through]) as Promise<number>;
const err = async (p: Promise<unknown>) => { try { await p; } catch (e: any) { return e.message as string; } return 'NO_ERROR'; };
const idOf = async (viewer: string, name: string) => (await one(viewer, 'select public.find_player($1) r', [name])).player.id as string;
const act = (uid: string, kind: string, target: string, requestId: string | null = null) =>
  one(uid, 'select public.friend_action($1, $2, $3, $4) r', [kind, target, requestId, randomUUID()]);
const buy = (uid: string, ticker: string, cash: number) => one(uid, `select public.execute_trade($1, 'buy', $2) r`, [ticker, cash]);

let A: string, B: string, C: string, tickers: string[], season: string;
beforeEach(async () => {
  ({ seasonId: season, tickers } = await freshSeason(c, 2));
  A = await addPlayer(c, 'alpha_one');
  B = await addPlayer(c, 'bravo_two');
  C = await addPlayer(c, 'charlie_three');
});

test('access: anon gets nothing; the tables and helpers are private', async () => {
  for (const sql of ['select public.get_inbox(null, 10)', `select public.mark_inbox_read(now())`]) {
    assert.match(await err(one(null, sql)), /permission denied/, sql);
  }
  for (const t of ['inbox_events', 'inbox_state']) {
    assert.match(await err(one(A, `select count(*) r from xtal_private.${t}`)), /permission denied/, t);
  }
  const grants = (await c.query(`select p.proname, has_function_privilege('anon', p.oid, 'EXECUTE') anon,
      has_function_privilege('authenticated', p.oid, 'EXECUTE') auth from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'xtal_private' and p.proname like 'inbox%'`)).rows;
  assert.ok(grants.length >= 6 && grants.every((g) => !g.anon && !g.auth), JSON.stringify(grants));
});

test('trades: each buy is a receipt in its own inbox only, newest first, with exact amounts; no extra writes', async () => {
  const before = (await c.query('select count(*)::int n from xtal_private.inbox_events')).rows[0].n;
  await buy(A, tickers[0], 500);
  await buy(A, tickers[1], 1000);
  const box = await inbox(A);
  assert.deepEqual(box.items.map((i) => i.kind), ['trade', 'trade']);
  const [newest, older] = box.items;
  assert.ok(newest.at > older.at);
  assert.equal(newest.side, 'buy');
  assert.equal(newest.cash, '1000');
  const row = (await c.query(`select id::text, abs(coin_delta)::text coins, fee::text from public.ledger where user_id = $1 order by id desc limit 1`, [A])).rows[0];
  assert.deepEqual([newest.receipt, newest.coins, newest.fee], [row.id, row.coins, row.fee]);
  assert.equal(box.unread, 2);
  assert.ok(box.items.every((i) => i.unread));
  assert.deepEqual((await inbox(B)).items, [], "another player's trades are not in your inbox");
  assert.equal((await c.query('select count(*)::int n from xtal_private.inbox_events')).rows[0].n, before, 'trades write no inbox rows');
});

test('friends: a request and its acceptance reach the right player; resends do not flood; blocking clears', async () => {
  const bForA = await idOf(A, 'bravo_two');
  await act(A, 'request', bForA);
  let box = await inbox(B);
  assert.deepEqual(box.items.map((i) => [i.kind, i.player]), [['friend_request', 'alpha_one']]);
  assert.ok(!JSON.stringify(box).includes(A), 'no account ids leave the database');
  // cancel and resend the same day: still one event
  const req = (await one(A, 'select public.get_friends() r')).outgoing[0].id;
  await act(A, 'cancel', bForA, req);
  await act(A, 'request', bForA);
  assert.equal((await inbox(B)).items.length, 1);
  // B accepts: A is told who accepted; B gets nothing new
  const incoming = (await one(B, 'select public.get_friends() r')).incoming[0].id;
  await act(B, 'accept', await idOf(B, 'alpha_one'), incoming);
  assert.deepEqual((await inbox(A)).items.map((i) => [i.kind, i.player]), [['friend_accepted', 'bravo_two']]);
  assert.equal((await inbox(B)).items.length, 1);
  // C requests B, then B blocks C: C's event leaves B's inbox
  await act(C, 'request', await idOf(C, 'bravo_two'));
  assert.equal((await inbox(B)).items.length, 2);
  await act(B, 'block', await idOf(B, 'charlie_three'));
  assert.deepEqual((await inbox(B)).items.map((i) => i.player), ['alpha_one']);
});

test('season results: one event per ranked player with rank, players, return and the display number', async () => {
  await c.query(`insert into public.leaderboard_history (season_id, user_id, pct_return_bps, rank)
                 values ($1, $2, 1250, 1), ($1, $3, -300, 2)`, [season, A, B]);
  const a = (await inbox(A)).items.find((i) => i.kind === 'season_result')!;
  const number = (await c.query('select coalesce(number::bigint, id)::text n from public.seasons where id = $1', [season])).rows[0].n;
  assert.deepEqual([a.season, a.rank, a.players, a.pct_return_bps], [number, '1', '2', '1250']);
  assert.equal((await inbox(B)).items.find((i) => i.kind === 'season_result')!.rank, '2');
  assert.deepEqual((await inbox(C)).items, [], 'unranked players get no result');
});

test('read state: marking read clears the count, never moves backwards or into the future; notices carry it', async () => {
  await buy(A, tickers[0], 500);
  await buy(A, tickers[1], 500);
  const box = await inbox(A);
  assert.equal(box.unread, 2);
  assert.equal((await one(A, 'select public.player_notices() r')).unread, 2);
  assert.equal(await markRead(A, box.items[1].at), 1, 'reading through the older one leaves the newer unread');
  assert.equal(await markRead(A, '2000-01-01T00:00:00Z'), 1, 'an earlier time does not move it back');
  assert.equal(await markRead(A, box.items[0].at), 0);
  assert.ok((await inbox(A)).items.every((i) => !i.unread));
  await markRead(A, '2999-01-01T00:00:00Z');
  await buy(A, tickers[0], 500);
  assert.equal((await inbox(A)).unread, 1, 'a future time is clamped to now, so later items are still new');
  assert.equal((await one(A, 'select public.player_notices() r')).unread, 1);
  assert.match(await err(markRead(A, null as unknown as string)), /INVALID_REQUEST/);
});

test('paging: before and limit walk the list without gaps or repeats', async () => {
  for (const [i, t] of [tickers[0], tickers[1], tickers[0]].entries()) await buy(A, t, 500 + i);
  const first = await inbox(A, null, 2);
  const rest = await inbox(A, first.items.at(-1)!.at, 2);
  assert.deepEqual([...first.items, ...rest.items].map((i) => i.cash), ['502', '501', '500']);
});
