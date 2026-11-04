// B2: a season_clock failure rolls back inside run_job, so it must alert without setting
// TRADING_HALTED. A later success opens the next season and must not be left halted.
// A real conservation break still goes through run_invariant_check and halts the engine.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import type pg from 'pg';
import { addPlayer, closeAll, connect, freshSeason } from './helpers.ts';

let c: pg.Client;
before(async () => { c = await connect(); });
after(async () => { await closeAll(); });

const haltValue = async () =>
  (await c.query(`select value from public.config where key = 'TRADING_HALTED'`)).rows[0].value as string;
const openSeasonId = async () =>
  (await c.query(`select id::text from public.seasons where status = 'open'`)).rows[0].id as string;

async function withThrowingOpenSeason(fn: () => Promise<void>) {
  const original = (await c.query(
    `select pg_get_functiondef('xtal_private.open_season(timestamptz,timestamptz)'::regprocedure) d`,
  )).rows[0].d as string;
  await c.query(`create or replace function xtal_private.open_season(p_starts_at timestamptz, p_ends_at timestamptz)
    returns bigint language plpgsql set search_path = '' as $$
    begin raise exception 'injected open_season failure'; end $$`);
  try {
    await fn();
  } finally {
    await c.query(original);
  }
}

test('a rolled-back open_season failure alerts without halting, then one success opens one season', async () => {
  const { seasonId } = await freshSeason(c);
  await c.query(
    `update public.seasons set starts_at = now() - interval '2 hours', ends_at = now() - interval '1 second' where id = $1`,
    [seasonId],
  );

  await withThrowingOpenSeason(async () => {
    const failed = (await c.query(`select xtal_private.run_job('season_clock') r`)).rows[0].r;
    assert.equal(failed.ok, false);
    assert.match(failed.error, /injected open_season failure/);
    assert.equal(await openSeasonId(), seasonId);
    assert.equal(await haltValue(), '0');
    const alerts = (await c.query(
      `select detail->>'job' job, detail->>'message' message from xtal_private.admin_alerts where kind = 'job_failed' order by id`,
    )).rows;
    assert.equal(alerts.length, 1);
    assert.equal(alerts[0].job, 'season_clock');
    assert.match(alerts[0].message, /injected open_season failure/);
    const hb = (await c.query(
      `select last_error from xtal_private.job_heartbeat where job = 'season_clock'`,
    )).rows[0];
    assert.match(hb.last_error, /injected open_season failure/);
  });

  const seasonsBefore = Number((await c.query(`select count(*)::int n from public.seasons`)).rows[0].n);
  const ok = (await c.query(`select xtal_private.run_job('season_clock') r`)).rows[0].r;
  assert.equal(ok.action, 'reset');
  assert.equal(ok.closed_season_id, seasonId);
  assert.notEqual(ok.new_season_id, seasonId);
  assert.equal(await openSeasonId(), ok.new_season_id);
  assert.equal(Number((await c.query(`select count(*)::int n from public.seasons`)).rows[0].n), seasonsBefore + 1);
  assert.equal((await c.query(`select count(*)::int n from public.seasons where status = 'open'`)).rows[0].n, 1);
  assert.equal(await haltValue(), '0');
  assert.equal(ok.invariants.ok, true);
  assert.equal(ok.invariants.trading_halted, false);
});

test('a conservation break still halts trading and disables the engine', async () => {
  await freshSeason(c);
  const player = await addPlayer(c, 'cons_break');
  await c.query(`update xtal_private.engine_config set engine_enabled = true`);
  const tamper = await c.query(`update public.wallets set cash = cash + 1 where user_id = $1`, [player]);
  assert.equal(tamper.rowCount, 1);
  const r = (await c.query(`select xtal_private.run_job('invariants') r`)).rows[0].r;
  assert.equal(r.ok, false);
  assert.equal(r.error, undefined);
  assert.ok(r.violation_count > 0);
  assert.equal(r.trading_halted, true);
  assert.equal(r.engine_enabled, false);
  assert.equal(await haltValue(), '1');
  assert.equal((await c.query(`select engine_enabled from xtal_private.engine_config`)).rows[0].engine_enabled, false);
  const alerts = (await c.query(
    `select count(*)::int n from xtal_private.admin_alerts where kind = 'invariant_violation'`,
  )).rows[0].n;
  assert.equal(alerts, 1);
});

test('a successful reset does not clear an existing trading halt', async () => {
  const { seasonId } = await freshSeason(c);
  await c.query(`update public.config set value = 1 where key = 'TRADING_HALTED'`);
  await c.query(`update xtal_private.engine_config set engine_enabled = true`);
  await c.query(
    `update public.seasons set starts_at = now() - interval '2 hours', ends_at = now() - interval '1 second' where id = $1`,
    [seasonId],
  );
  const r = (await c.query(`select xtal_private.run_job('season_clock') r`)).rows[0].r;
  assert.equal(r.action, 'reset');
  assert.equal(r.invariants.ok, true);
  assert.equal(r.invariants.trading_halted, true);
  assert.equal(r.invariants.engine_enabled, true);
  assert.equal(await haltValue(), '1');
  assert.equal((await c.query(`select engine_enabled from xtal_private.engine_config`)).rows[0].engine_enabled, true);
});
