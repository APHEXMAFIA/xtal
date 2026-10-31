// get_profile: own identity, current standing and past results; nothing about other players' money.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { createClient } from '@supabase/supabase-js';
import { addPlayer, asUser, closeAll, connect, freshSeason, local, stageTickers, trade, wipe } from './helpers.ts';

let c: pg.Client;
before(async () => { c = await connect(); });
after(closeAll);

const profile = (userId: string | null) =>
  asUser(c, userId, async () => (await c.query('select public.get_profile() p')).rows[0].p);
const leaderboard = (userId: string, seasonId: string | null) =>
  asUser(c, userId, async () => (await c.query('select * from public.get_leaderboard($1)', [seasonId])).rows);
const reset = async () => {
  await c.query('begin'); await c.query('set local role service_role');
  const r = (await c.query('select public.server_weekly_reset() r')).rows[0].r;
  await c.query('commit');
  return r;
};

test('current standing equals the leaderboard calculation; only own fields are returned', async () => {
  const { seasonId, tickers } = await freshSeason(c);
  const a = await addPlayer(c, 'prof_a');
  const b = await addPlayer(c, 'prof_b');
  await trade(c, a, tickers[0], 'buy', '3000');
  await trade(c, b, tickers[1], 'buy', '2000');
  await trade(c, b, tickers[0], 'buy', '400');

  const p = await profile(a);
  const mine = (await leaderboard(a, null)).find((r) => r.is_you);
  assert.equal(p.username, 'prof_a');
  assert.deepEqual(p.current.season.id, seasonId);
  assert.equal(p.current.season.status, 'open');
  assert.equal(p.current.ranked, true);
  assert.equal(p.current.rank, String(mine.rank));
  assert.equal(p.current.pct_return_bps, mine.pct_return_bps);
  assert.equal(p.current.players, '2');
  assert.deepEqual(p.history, []);
  // Exact shape: no email, cash, net worth, holdings or other players.
  assert.deepEqual(Object.keys(p).sort(), ['current', 'history', 'username']);
  assert.deepEqual(Object.keys(p.current).sort(), ['pct_return_bps', 'players', 'rank', 'ranked', 'season']);
  const text = JSON.stringify(p);
  assert.ok(!text.includes('@') && !text.includes('prof_b'), text);
  for (const v of [p.current.rank, p.current.pct_return_bps, p.current.players]) assert.equal(typeof v, 'string');
});

test('previous seasons come from leaderboard history, newest first', async () => {
  const { seasonId, tickers } = await freshSeason(c);
  const a = await addPlayer(c, 'hist_a');
  const b = await addPlayer(c, 'hist_b');
  await trade(c, a, tickers[0], 'buy', '5000');
  await trade(c, b, tickers[0], 'buy', '1000');
  await trade(c, a, tickers[0], 'sell', '20000');
  await stageTickers(c, 5);
  await c.query(`update public.seasons set starts_at = now() - interval '2 hours', ends_at = now() - interval '1 second' where status = 'open'`);
  assert.equal((await reset()).action, 'reset');

  const p = await profile(a);
  const final = (await leaderboard(a, seasonId)).find((r) => r.is_you);
  const stored = (await c.query('select rank, pct_return_bps from public.leaderboard_history where season_id = $1 and user_id = $2', [seasonId, a])).rows[0];
  assert.equal(p.history.length, 1);
  assert.equal(p.history[0].season_id, seasonId);
  assert.equal(p.history[0].rank, String(stored.rank));
  assert.equal(p.history[0].rank, String(final.rank));
  assert.equal(p.history[0].pct_return_bps, String(stored.pct_return_bps));
  assert.equal(p.history[0].players, '2');
  // New season: everyone restarts with cash only.
  assert.notEqual(p.current.season.id, seasonId);
  assert.equal(p.current.pct_return_bps, '0');
  assert.equal(p.current.rank, '1');
});

test('no season yet: no current standing, no history', async () => {
  await wipe(c);
  const a = await addPlayer(c, 'early_a');
  // Since the launch gate, every player read needs a fresh open season (launch_season_ready): with none,
  // even the player's own profile is refused (fail closed), so a failed weekly reset hides the profile page too.
  await assert.rejects(profile(a), /SEASON_CLOSED/);
  assert.equal((await c.query('select count(*)::int n from public.seasons')).rows[0].n, 0);
});

test('missing profile is refused, never created; anon is denied', async () => {
  await freshSeason(c);
  const ghost = randomUUID();
  // No account or no live session: the launch gate refuses before any player check.
  await assert.rejects(profile(ghost), /SEASON_CLOSED/);
  assert.equal((await c.query('select count(*)::int n from public.profiles where user_id = $1', [ghost])).rows[0].n, 0);
  await assert.rejects(profile(null), /permission denied/);
  const { API_URL, ANON_KEY } = local();
  const anon = createClient(API_URL, ANON_KEY, { auth: { persistSession: false } });
  assert.ok((await anon.rpc('get_profile')).error);
});
