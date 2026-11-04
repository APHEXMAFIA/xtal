// Part A (speed only): 20261104074109_perf_standings_profile must not change a single result. The definitions it
// replaced are embedded below verbatim (as of 20261103210000) and run side by side with the new ones in one
// transaction, so both see the same data and the same clock. Disposable stack only.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import type pg from 'pg';
import { addPlayer, closeAll, connect, freshSeason, invariants, sessionOf, trade } from './helpers.ts';

let c: pg.Client;
before(async () => { c = await connect(); });
after(closeAll);

const OLD_STANDINGS = `create or replace function xtal_old.season_standings(p_season_id bigint)
returns table(user_id uuid, username text, cash bigint, start_cash bigint, net_worth bigint, pct_return_bps bigint, rank bigint)
language sql stable set search_path = '' as $fn$
  with nw as (
    select w.user_id, w.cash, w.start_cash,
           w.cash + coalesce((
             select sum(xtal_private.liquidation_value(p.cash, p.coins, h.coins))
               from public.holdings h
               join public.pools p on p.ticker_id = h.ticker_id
              where h.user_id = w.user_id and p.season_id = w.season_id and h.coins > 0), 0)::bigint as net_worth
      from public.wallets w
     where w.season_id = p_season_id
  ), pct as (
    select nw.*, xtal_private.floor_div((nw.net_worth - nw.start_cash)::numeric * 10000, nw.start_cash)::bigint as pct_return_bps
      from nw
  ), ranked as (
    select pct.user_id, pr.username, pct.cash, pct.start_cash, pct.net_worth, pct.pct_return_bps,
           pr.suspended_at is not null as suspended,
           rank() over (order by (pr.suspended_at is not null), pct.pct_return_bps desc) as r
      from pct join public.profiles pr on pr.user_id = pct.user_id
  )
  select user_id, username, cash, start_cash, net_worth, pct_return_bps,
         case when suspended then null else r end
    from ranked
   order by suspended, r, username
$fn$`;
const OLD_PROFILE = `create or replace function xtal_old.launch_inner_get_profile() returns jsonb
language plpgsql stable security definer set search_path = '' as $fn$
declare
  v_uid uuid := auth.uid();
  v_profile public.profiles%rowtype;
  v_season public.seasons%rowtype;
  v_rank bigint;
  v_pct bigint;
  v_players bigint;
  v_status text;
begin
  if v_uid is null then perform xtal_private.raise_code('NOT_AUTHENTICATED'); end if;
  select * into v_profile from public.profiles where user_id = v_uid;
  if not found then perform xtal_private.raise_code('NOT_A_PLAYER'); end if;

  -- Current season = the open season row, with the same derived status as get_snapshot.
  select * into v_season from public.seasons where status = 'open';
  if found then
    v_status := case
      when now() >= v_season.ends_at then 'closed'
      when now() < v_season.starts_at then 'pending'
      when xtal_private.cfg('TRADING_HALTED') <> 0 then 'halted'
      else 'open' end;
    select count(*) into v_players from xtal_old.season_standings(v_season.id);
    select s.rank, s.pct_return_bps into v_rank, v_pct
      from xtal_old.season_standings(v_season.id) s where s.user_id = v_uid;
  end if;

  return jsonb_build_object(
    'username', v_profile.username,
    'current', jsonb_build_object(
      'season', case when v_season.id is null then null else jsonb_build_object(
        'id', v_season.id::text, 'starts_at', v_season.starts_at, 'ends_at', v_season.ends_at,
        'status', v_status) end,
      'ranked', v_rank is not null,
      'rank', v_rank::text,
      'pct_return_bps', v_pct::text,
      'players', coalesce(v_players, 0)::text),
    'history', coalesce((
      select jsonb_agg(jsonb_build_object(
               'season_id', s.id::text, 'starts_at', s.starts_at, 'ends_at', s.ends_at,
               'rank', lh.rank::text, 'pct_return_bps', lh.pct_return_bps::text,
               'players', (select count(*) from public.leaderboard_history o
                            where o.season_id = s.id)::text)
             order by s.id desc)
        from public.leaderboard_history lh
        join public.seasons s on s.id = lh.season_id
       where lh.user_id = v_uid and s.status = 'closed'), '[]'::jsonb));
end
$fn$`;

const q1 = async (sql: string, params: unknown[] = []) => (await c.query(sql, params)).rows[0];
// Rows and their order, old vs new: the number of rows in either result that the other lacks.
const standingsDiff = async (season: string) => Number((await q1(`
  select count(*) n from (
    (select row_number() over () rn, s.* from xtal_old.season_standings($1) s
     except all select row_number() over () rn, s.* from xtal_private.season_standings($1) s)
    union all
    (select row_number() over () rn, s.* from xtal_private.season_standings($1) s
     except all select row_number() over () rn, s.* from xtal_old.season_standings($1) s)) d`, [season])).n);

// Both functions are SECURITY DEFINER: call them with the player's claims (auth.uid()) without switching role, so the
// test schema holding the old definition needs no grants.
async function asClaims<T>(userId: string, fn: () => Promise<T>): Promise<T> {
  await c.query('begin');
  try {
    await c.query(`select set_config('request.jwt.claims', $1, true)`,
      [JSON.stringify({ sub: userId, role: 'authenticated', session_id: sessionOf(userId) })]);
    const r = await fn();
    await c.query('commit');
    return r;
  } catch (e) { await c.query('rollback'); throw e; }
}

async function world() {
  const w = await freshSeason(c, 4);
  await c.query(`create schema if not exists xtal_old`);
  await c.query(OLD_STANDINGS);
  await c.query(OLD_PROFILE);
  await c.query(`update public.config set value = 1000000 where key = 'START_BALANCE'`);
  const players: string[] = [];
  for (let i = 0; i < 12; i++) players.push(await addPlayer(c, `eq_${i}_${Math.floor(Math.random() * 1e6)}`));
  await c.query(`select xtal_private.grant_wallet(user_id, $1) from public.profiles`, [w.seasonId]);
  return { ...w, players };
}

async function randomTrades(w: Awaited<ReturnType<typeof world>>, n: number) {
  for (let i = 0; i < n; i++) {
    const u = w.players[Math.floor(Math.random() * w.players.length)];
    const sell = Math.random() < 0.4;
    try {
      if (sell) {
        const h = (await c.query(`select ticker_id::text t, coins from public.holdings where user_id = $1 and coins > 0 order by random() limit 1`, [u])).rows[0];
        if (h) await trade(c, u, h.t, 'sell', (BigInt(h.coins) * BigInt(20 + Math.floor(Math.random() * 81))) / 100n || 1n);
      } else {
        await trade(c, u, w.tickers[Math.floor(Math.random() * w.tickers.length)], 'buy', String(100 + Math.floor(Math.random() * 4000)));
      }
    } catch { /* cap, cooldown or cash: skip */ }
  }
}

test('season_standings: identical rows in identical order, for every fee value and with FEE_BPS missing', async () => {
  const w = await world();
  await randomTrades(w, 150);
  assert.ok(Number((await q1(`select count(*) n from public.holdings where coins > 0`)).n) >= 10, 'enough holdings to value');
  assert.equal(await standingsDiff(w.seasonId), 0, 'test fee');
  for (const fee of [0, 1, 37, 250, 999, 9999]) {
    await c.query(`update public.config set value = $1 where key = 'FEE_BPS'`, [fee]);
    assert.equal(await standingsDiff(w.seasonId), 0, `fee ${fee}`);
  }
  await c.query(`update public.config set value = 100 where key = 'FEE_BPS'`);
  await c.query('begin');
  await c.query(`delete from public.config where key = 'FEE_BPS'`);
  const missing = await standingsDiff(w.seasonId);
  await c.query('rollback');
  assert.equal(missing, 0, 'FEE_BPS missing (holdings value as null, which sum() skips)');
  assert.deepEqual(await invariants(c), []);
});

test('season_standings: still identical after more trades and with suspended players (they sort last, unranked)', async () => {
  const w = await world();
  for (let round = 0; round < 4; round++) {
    await randomTrades(w, 50);
    assert.equal(await standingsDiff(w.seasonId), 0, `after round ${round}`);
  }
  await c.query(`update public.profiles set suspended_at = now() where user_id = any($1::uuid[])`, [w.players.slice(0, 3)]);
  assert.equal(await standingsDiff(w.seasonId), 0, 'with suspended players');
  const unranked = Number((await q1(`select count(*) n from xtal_private.season_standings($1) where rank is null`, [w.seasonId])).n);
  assert.equal(unranked, 3);
});

test('launch_inner_get_profile: the same JSON for every player, from one standings build instead of two', async () => {
  const w = await world();
  await randomTrades(w, 120);
  for (const u of w.players) {
    const r = await asClaims(u, async () => (await c.query(`select xtal_old.launch_inner_get_profile() o, xtal_private.launch_inner_get_profile() n`)).rows[0]);
    assert.deepEqual(r.n, r.o, `player ${u}`);
  }
  // A player with no wallet this season: unranked, same answer.
  const late = await addPlayer(c, `eq_late_${Math.floor(Math.random() * 1e6)}`);
  await c.query(`delete from public.wallets where user_id = $1`, [late]).catch(() => {});
  const r = await asClaims(late, async () => (await c.query(`select xtal_old.launch_inner_get_profile() o, xtal_private.launch_inner_get_profile() n`)).rows[0]);
  assert.deepEqual(r.n, r.o, 'player without a ranking row');
});
