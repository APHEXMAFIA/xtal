// School hours (migration 20261104052054_school_hours): closed on school days 07:45-14:15 Los Angeles time.
// Disposable stack only. Closed-now cases set the window around the current minute and SCHOOL_DAYS to every day.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import type pg from 'pg';
import { addPlayer, asUser, closeAll, connect, freshSeason, invariants } from './helpers.ts';

let c: pg.Client;
before(async () => { c = await connect(); });
after(closeAll);

const SECRET = 'ab'.repeat(32);
const q1 = async (sql: string, params: unknown[] = []) => (await c.query(sql, params)).rows[0];
const setCfg = async (vals: Record<string, number>) => {
  for (const [k, v] of Object.entries(vals)) await c.query(`update public.config set value = $2 where key = $1`, [k, v]);
};
const err = async (p: Promise<unknown>) => { try { await p; } catch (e: any) { return e.message as string; } return 'NO_ERROR'; };
const nowMin = async () => Number((await q1(`select (extract(hour from now() at time zone 'America/Los_Angeles') * 60 + extract(minute from now() at time zone 'America/Los_Angeles'))::int m`)).m);
const curStep = async () => BigInt((await q1(`select floor(extract(epoch from now()) / 15)::bigint s`)).s);
const closedAt = async (iso: string) => (await q1(`select xtal_private.market_closed_at(timestamptz '${iso}') v`)).v as boolean;

async function world() {
  const w = await freshSeason(c, 4);
  await c.query(`update xtal_private.engine_secret set secret = decode($1, 'hex')`, [SECRET]);
  await c.query(`update xtal_private.engine_config set engine_enabled = true`);
  await c.query(`update public.config set value = 1000000 where key = 'START_BALANCE'`);
  const p = await addPlayer(c, `sh_${Math.floor(Math.random() * 1e6)}`);
  return { ...w, p, ids: w.tickers.map(Number).sort((a, b) => a - b) };
}

test('the closure: 07:45 up to 14:15 Los Angeles time on Monday to Friday, across both DST changes; off means never', async () => {
  await world();
  await setCfg({ SCHOOL_HOURS_ENABLED: 1, SCHOOL_CLOSE_START_MIN: 465, SCHOOL_CLOSE_END_MIN: 855, SCHOOL_DAYS: 31 });
  assert.equal(await closedAt('2026-11-04 07:44:59 America/Los_Angeles'), false);
  assert.equal(await closedAt('2026-11-04 07:45:00 America/Los_Angeles'), true);
  assert.equal(await closedAt('2026-11-04 14:14:59 America/Los_Angeles'), true);
  assert.equal(await closedAt('2026-11-04 14:15:00 America/Los_Angeles'), false);
  assert.equal(await closedAt('2026-11-06 12:00 America/Los_Angeles'), true, 'Friday');
  assert.equal(await closedAt('2026-11-07 10:00 America/Los_Angeles'), false, 'Saturday');
  assert.equal(await closedAt('2026-11-08 10:00 America/Los_Angeles'), false, 'Sunday');
  assert.equal(await closedAt('2026-11-02 08:00 America/Los_Angeles'), true, 'the Monday after DST ends');
  assert.equal(await closedAt('2027-03-15 08:00 America/Los_Angeles'), true, 'the Monday after DST starts');
  assert.equal(await closedAt('2027-03-15 14:15 America/Los_Angeles'), false);
  const reopen = await q1(`select to_char(xtal_private.market_reopens_at(timestamptz '2026-11-04 09:00 America/Los_Angeles') at time zone 'America/Los_Angeles', 'YYYY-MM-DD HH24:MI') v`);
  assert.equal(reopen.v, '2026-11-04 14:15');
  assert.equal((await q1(`select xtal_private.market_reopens_at(timestamptz '2026-11-04 15:00 America/Los_Angeles') v`)).v, null);
  await setCfg({ SCHOOL_HOURS_ENABLED: 0 });
  assert.equal(await closedAt('2026-11-04 09:00 America/Los_Angeles'), false, 'switched off');
});

test('while closed: trades and comeback claims are refused, the engine does not move, no event flags, the site shows closed', async (t) => {
  const w = await world();
  const m = await nowMin();
  if (m < 10 || m > 1425) { t.skip('too close to midnight Los Angeles time for a window around now'); return; }
  await setCfg({ SCHOOL_HOURS_ENABLED: 1, SCHOOL_CLOSE_START_MIN: m - 10, SCHOOL_CLOSE_END_MIN: m + 10, SCHOOL_DAYS: 127 });
  assert.equal(await err(asUser(c, w.p, () => c.query(`select public.execute_trade($1, 'buy', 500)`, [w.ids[0]]))), 'MARKET_CLOSED');
  assert.equal(await err(asUser(c, w.p, () => c.query(`select public.claim_comeback()`))), 'MARKET_CLOSED');
  const cur = await curStep();
  await c.query(`update xtal_private.market_state set last_step_no = $1`, [String(cur - 15n)]);
  await asUser(c, w.p, () => c.query(`select public.get_market(null)`));
  assert.equal((await q1(`select count(*)::int n from public.ledger where type in ('engine', 'engine_catchup')`)).n, 0, 'no engine moves');
  assert.ok(BigInt((await q1(`select last_step_no s from xtal_private.market_state`)).s) >= cur, 'the baseline moved past the closed steps');
  assert.deepEqual((await q1(`select xtal_private.engine_event_flags($1) v`, [String(cur)])).v, []);
  assert.equal((await q1(`select public.server_site_paused() v`)).v, true);
  const s = (await q1(`select public.server_site_status() v`)).v;
  assert.equal(s.closed, true);
  assert.equal(s.paused, false);
  assert.ok(Date.parse(s.reopensAt) > Date.now());
  // switched off: trading works again at once
  await setCfg({ SCHOOL_HOURS_ENABLED: 0 });
  const r = (await asUser(c, w.p, async () => (await c.query(`select public.execute_trade($1, 'buy', 500) r`, [w.ids[0]])).rows[0].r));
  assert.ok(r.receipt_id);
  assert.equal((await q1(`select public.server_site_paused() v`)).v, false);
  assert.deepEqual(await invariants(c), []);
});

test('after the closure the market picks up from its end: the closed hours are not caught up', async (t) => {
  const w = await world();
  const m = await nowMin();
  if (m < 3) { t.skip('too close to midnight Los Angeles time'); return; }
  // A closure that started up to 400 minutes ago and ended 1 minute ago; the last poll was 7 hours ago.
  await setCfg({ SCHOOL_HOURS_ENABLED: 1, SCHOOL_CLOSE_START_MIN: Math.max(0, m - 400), SCHOOL_CLOSE_END_MIN: m - 1, SCHOOL_DAYS: 127 });
  const end = BigInt((await q1(`select xtal_private.market_closure_end_step(now(), 15) s`)).s);
  await c.query(`update xtal_private.market_state set last_step_no = $1`, [String((await curStep()) - 1680n)]);
  await c.query(`update xtal_private.engine_config set p_jump_bps = 5000`);
  await asUser(c, w.p, () => c.query(`select public.get_market(null)`));
  assert.equal((await q1(`select count(*)::int n from public.ledger where type = 'engine_catchup'`)).n, 0, 'no catch-up of the closed hours');
  const early = (await q1(`select count(*)::int n from public.ledger where type = 'engine' and step_no <= $1`, [String(end)])).n;
  assert.equal(early, 0, 'no steps from before the closure ended');
  assert.deepEqual(await invariants(c), []);
});

test('events on school days are scheduled after the closure plus the warning; weekends keep 08:00-21:00', async () => {
  const w = await world();
  await setCfg({ SCHOOL_HOURS_ENABLED: 1, SCHOOL_CLOSE_START_MIN: 465, SCHOOL_CLOSE_END_MIN: 855, SCHOOL_DAYS: 31 });
  const d0 = Number((await q1(`select xtal_private.engine_la_day(floor(extract(epoch from timestamptz '2026-11-09 12:00 America/Los_Angeles') / 15)::bigint, 15) d`)).d);
  const live = `array[${w.ids.join(',')}]::bigint[]`;
  const rows = (await c.query(`
      select d, extract(isodow from date '2000-01-01' + d)::int dow, e.ticker_id::int t, e.warn_step, e.start_step, e.end_step,
             to_char(to_timestamp(e.warn_step * 15) at time zone 'America/Los_Angeles', 'HH24:MI') w,
             to_char(to_timestamp(e.end_step * 15) at time zone 'America/Los_Angeles', 'HH24:MI') en
        from generate_series($2::int, $2::int + 27) d,
             lateral xtal_private.engine_day_events(decode('${SECRET}', 'hex'), $1, d, ${live}) e`, [w.seasonId, d0])).rows;
  const days = new Map<number, typeof rows>();
  for (const r of rows) days.set(r.d, [...(days.get(r.d) ?? []), r]);
  assert.equal(days.size, 28);
  for (const [d, list] of days) {
    assert.ok(list.length >= 5 && list.length <= 8, `day ${d}: ${list.length} events`);
    for (const e of list) {
      if (e.dow <= 5) assert.ok(e.w >= '14:15', `school day ${d}: warning at ${e.w}`);
      else assert.ok(e.w >= '07:55', `weekend day ${d}: warning at ${e.w}`);
      assert.ok(e.en <= '21:00', `day ${d}: ends ${e.en}`);
    }
    const byCoin = new Map<number, typeof rows>();
    for (const e of list) byCoin.set(e.t, [...(byCoin.get(e.t) ?? []), e]);
    for (const [, mine] of byCoin) {
      if (mine.length < 2) continue;
      const [a, b] = mine.sort((x, y) => (BigInt(x.start_step) < BigInt(y.start_step) ? -1 : 1));
      assert.ok(BigInt(b.warn_step) >= BigInt(a.end_step), `day ${d}: one coin's events overlap`);
    }
  }
  assert.ok(rows.some((r) => r.dow > 5 && r.w < '14:00'), 'weekends still have morning events');
});
