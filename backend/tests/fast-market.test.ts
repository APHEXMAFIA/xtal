// The fast market: routine moves summed per hour, the step-length switch, and the on/off scripts.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type pg from 'pg';
import { closeAll, connect, freshSeason, invariants } from './helpers.ts';

let c: pg.Client;
let season = '';
let tickers: string[] = [];
const script = (name: string) => readFileSync(new URL(`../../docs/${name}`, import.meta.url), 'utf8');
const one = async (sql: string, args: unknown[] = []) => (await c.query(sql, args)).rows[0];
const count = async (sql: string) => Number((await one(sql)).n);
const engineRows = () => count(`select count(*) n from public.ledger where type = 'engine'`);
const settings = async () => (await one(
  `select to_jsonb(e) - 'updated_at' - 'swing_anchor_since_step' - 'swing_event_since_step' as j
     from xtal_private.engine_config e`)).j;

async function steps(n: number, from: number) {
  await c.query(`do $$
    declare v_secret bytea; ids bigint[]; s bigint;
    begin
      select secret into v_secret from xtal_private.engine_secret where season_id = ${season};
      select array_agg(ticker_id order by ticker_id) into ids from public.pools where season_id = ${season};
      perform 1 from public.pools where ticker_id = any (ids) order by ticker_id for update;
      for s in ${from} .. ${from + n - 1} loop
        perform xtal_private.engine_step(${season}, s, false, v_secret, ids);
      end loop;
    end $$`);
}

before(async () => {
  c = await connect();
  ({ seasonId: season, tickers } = await freshSeason(c, 4));
  await c.query(`select xtal_private.admin_schedule_jobs(false)`);
  await c.query(`update xtal_private.engine_config set engine_enabled = true, p_jump_bps = 5000, calm_p_jump_bps = 5000`);
});
after(async () => {
  await c.query(`select xtal_private.admin_schedule_jobs(false)`);
  await closeAll();
});

test('switched off, every engine move is its own ledger row', async () => {
  await steps(40, 1_000_000);
  assert.ok(await engineRows() > 0);
  assert.equal(await count(`select count(*) n from xtal_private.engine_flow`), 0);
  assert.deepEqual(await invariants(c), []);
});

test('switched on, moves are summed per coin and hour and the books still balance', async () => {
  const rows = await engineRows();
  await c.query(`update xtal_private.engine_config set sum_moves = true`);
  await steps(200, 2_000_000);
  assert.equal(await engineRows(), rows);
  const flow = await one(`select count(*)::int n, sum(delta)::text total, sum(moves)::int moves from xtal_private.engine_flow`);
  assert.ok(flow.n > 0 && flow.n <= tickers.length * 2, `rows ${flow.n}`);
  assert.equal(flow.total, '0');
  assert.ok(flow.moves > flow.n);
  assert.deepEqual(await invariants(c), []);
});

test('while summing, a step saves one chart point per coin and it shows the latest price', async () => {
  const ticks = () => count(`select count(*) n from xtal_private.price_ticks where source = 'engine'`);
  const n0 = await ticks();
  // one statement is one transaction, so these steps share a timestamp, like the moves inside one step
  await steps(50, 2_500_000);
  const added = (await ticks()) - n0;
  assert.ok(added > 0 && added <= tickers.length, `added ${added}`);
  assert.equal(await count(`select count(*) n from public.pools p where p.season_id = ${season} and not exists (
    select 1 from xtal_private.price_ticks t where t.ticker_id = p.ticker_id and t.cash = p.cash and t.coins = p.coins
       and t.version = (select max(version) from xtal_private.price_ticks x where x.ticker_id = p.ticker_id))`), 0);
});

test('a move that was already counted is refused', async () => {
  const two = [tickers[0], tickers[1]];
  const apply = (step: number) => c.query(
    `select xtal_private.engine_apply($1, $2, 0::smallint, 'engine', $3::bigint[], '{5,-5}'::bigint[])`, [season, step, two]);
  await apply(3_000_000);
  await assert.rejects(apply(3_000_000), /ENGINE_STEP_REPLAY/);
  assert.deepEqual(await invariants(c), []);
});

test('the on and off scripts switch the market there and back exactly', async () => {
  await c.query(`delete from xtal_private.engine_config`);
  await c.query(`insert into xtal_private.engine_config (id, engine_enabled) values (true, true)`);
  await c.query(`update xtal_private.engine_config set ah_every_steps = 1`);
  await c.query(`select xtal_private.admin_schedule_jobs(true)`);
  // the settings the off script restores are production's
  await c.query(script('fast_market_off.sql'));
  const before15 = await settings();

  await c.query(script('fast_market_on.sql'));
  const fast = await settings();
  assert.equal(fast.step_seconds, 5);
  assert.equal(fast.sum_moves, true);
  assert.equal(fast.ah_every_steps, 1);
  assert.equal(fast.quiet_gap_steps, 60);
  assert.equal(fast.max_replay_steps, 60);
  assert.equal((await one(`select schedule from cron.job where jobname = 'xtal-engine'`)).schedule, '5 seconds');
  const base = await one(`select last_step_no::text n, floor(extract(epoch from now()) / 5)::bigint::text now from xtal_private.market_state`);
  assert.ok(Math.abs(Number(base.n) - Number(base.now)) <= 3);
  // the job really runs and moves prices
  const version = () => count(`select version n from xtal_private.market_state`);
  const v0 = await version();
  await new Promise((r) => setTimeout(r, 16_000));
  assert.ok(await version() > v0, 'no price moved');
  assert.deepEqual(await invariants(c), []);

  await c.query(script('fast_market_off.sql'));
  assert.deepEqual(await settings(), before15);
  assert.equal((await one(`select schedule from cron.job where jobname = 'xtal-engine'`)).schedule, '15 seconds');
  assert.deepEqual(await invariants(c), []);
});
