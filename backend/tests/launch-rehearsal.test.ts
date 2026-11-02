// Launch rehearsal on a compressed, controlled clock (helpers.setLaunchClock moves the two launch instants;
// gate, reset, scrub and admission code run unchanged). Synthetic data shaped like production on 31 Oct 2026:
// one open season that ends at the beta cutoff and is shared by 4 beta accounts and the real players, a few
// coins and no staged next-season coins, real players queued but not admitted. LOCAL stack only.
//
// Schedule being rehearsed (America/Los_Angeles):
//   Sun 1 Nov 2026 6:00 PM  beta cutoff = season end         (2026-11-02 02:00 UTC)
//   Sun 1 Nov 2026 6:01 PM  xtal-season-clock reset         (cron '1 * * * *')
//   Mon 2 Nov 2026 7:00 AM  public opening, admission starts (2026-11-02 15:00 UTC, cron every minute)
// The beta scrub runs every minute from the cutoff; the Auth deletion runs from a daily Vercel cron.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type pg from 'pg';
import { createClient } from '@supabase/supabase-js';
import {
  BETA_END, PUBLIC_OPEN, addPlayer, addSession, asUser, closeAll, connect, invariants, local, setLaunchClock, stageTickers, trade, tradeError, wipe,
} from './helpers.ts';
import { BETA_END_INSTANT, LAUNCH_INSTANT } from '../../lib/prelaunch.ts';

const APP = process.env.XTAL_APP_URL ?? '';
if (APP && !/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(APP)) throw new Error('XTAL_APP_URL must be a local address');

let c: pg.Client, c2: pg.Client;
let cronJobs: { jobname: string; schedule: string; command: string }[] = [];
before(async () => {
  c = await connect();
  c2 = await connect();
  // Drive the jobs by hand, the way pg_cron calls them; the real scheduler is checked at the end.
  cronJobs = (await c.query(`select jobname, schedule, command from cron.job where jobname in ('xtal_launch_queue_admit', 'xtal-beta-scrub')`)).rows;
  // Production has both until the cutoff; the scrub removes its own job once it has run after the cutoff
  // (earlier test files run after a shifted cutoff), so put it back for the end state.
  for (const j of cronJobs) await c.query(`select cron.unschedule($1)`, [j.jobname]);
  if (!cronJobs.some((j) => j.jobname === 'xtal-beta-scrub'))
    cronJobs.push({ jobname: 'xtal-beta-scrub', schedule: '* * * * *', command: 'select xtal_private.scrub_expired_beta()' });
});
after(async () => {
  for (const j of cronJobs) {
    await c.query(`select cron.unschedule(jobname) from cron.job where jobname = $1`, [j.jobname]);
    await c.query(`select cron.schedule($1, $2, $3)`, [j.jobname, j.schedule, j.command]);
  }
  await closeAll();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (t: number) => { if (t > Date.now()) await sleep(t - Date.now()); };
const one = async (sql: string, args: unknown[] = []) => (await c.query(sql, args)).rows[0];
const allowed = (userId: string) => asUser(c, userId, async () => (await c.query('select public.market_access_allowed() a')).rows[0].a as boolean);
const seasonClock = async () => (await one(`select xtal_private.run_job('season_clock') r`)).r;

test('timezone: the launch instants are Sunday 6 PM and Monday 7 AM in Los Angeles, in the database and the site', async () => {
  const r = await one(`select
      timestamptz '${BETA_END}' = (timestamp '2026-11-01 18:00' at time zone 'America/Los_Angeles') beta_ok,
      timestamptz '${PUBLIC_OPEN}' = (timestamp '2026-11-02 07:00' at time zone 'America/Los_Angeles') open_ok,
      to_char(timestamptz '${BETA_END}' at time zone 'America/Los_Angeles', 'Dy YYYY-MM-DD HH24:MI') beta_local,
      to_char(timestamptz '${PUBLIC_OPEN}' at time zone 'America/Los_Angeles', 'Dy YYYY-MM-DD HH24:MI') open_local,
      xtal_private.next_season_end(timestamptz '${BETA_END}', timestamptz '${BETA_END}' + interval '1 minute') next_end,
      xtal_private.next_sunday_6pm(timestamptz '2026-10-31 12:00+00') sunday`);
  assert.equal(r.beta_ok, true);
  assert.equal(r.open_ok, true);
  assert.equal(r.beta_local, 'Sun 2026-11-01 18:00'); // US daylight saving ended at 2 AM that day: UTC-8
  assert.equal(r.open_local, 'Mon 2026-11-02 07:00');
  assert.equal(new Date(r.next_end).toISOString(), '2026-11-09T02:00:00.000Z', 'the first public season ends Sun 8 Nov 6 PM');
  assert.equal(new Date(r.sunday).toISOString(), new Date(BETA_END.replace(' ', 'T').replace('+00', 'Z')).toISOString());
  assert.equal(new Date(BETA_END_INSTANT).getTime(), Date.parse(BETA_END.replace(' ', 'T').replace('+00', 'Z')));
  assert.equal(new Date(LAUNCH_INSTANT).getTime(), Date.parse(PUBLIC_OPEN.replace(' ', 'T').replace('+00', 'Z')));
  // Every function that knows a launch instant uses exactly these two.
  const other = await one(`select count(*)::int n from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname in ('public', 'xtal_private') and p.prokind = 'f' and pg_get_functiondef(p.oid) ~ '2026-1[01]-[0-9]{2} [0-9]{2}:[0-9]{2}'
       and replace(replace(pg_get_functiondef(p.oid), '${BETA_END}', ''), '${PUBLIC_OPEN}', '') ~ '2026-1[01]-[0-9]{2} [0-9]{2}:[0-9]{2}'`);
  assert.equal(other.n, 0);
});

// A beta slot, then its account. viaAuth: through the Auth admin API, as the production bootstrap did (needed
// when Auth itself later loads or deletes the user); otherwise a direct insert that fires the same trigger.
async function betaAccount(slot: number, username: string, viaAuth = false) {
  const token = randomBytes(32).toString('hex').toUpperCase();
  await c.query(`select public.server_prepare_beta_slot($1::smallint, $2, $3)`, [slot, username, createHash('sha256').update(token).digest('hex')]);
  let id: string = randomUUID();
  if (viaAuth) {
    const { API_URL, SERVICE_ROLE_KEY } = local();
    const admin = createClient(API_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false } });
    const made = await admin.auth.admin.createUser({ email: `${username}@xtal.local`, password: randomBytes(16).toString('hex'), email_confirm: true,
      user_metadata: { username, invite_code: token } });
    assert.equal(made.error, null);
    id = made.data.user!.id;
  } else {
    await c.query(`insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data, created_at, updated_at, email_confirmed_at)
       values ($1, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', $2, $3, now(), now(), now())`,
      [id, `${username}@xtal.local`, JSON.stringify({ username, invite_code: token })]);
  }
  await addSession(c, id);
  return id;
}

test('rehearsal: cutoff, reset, beta removal, opening and admission at up to 100 a minute', async () => {
  await wipe(c);
  await c.query(`delete from xtal_private.beta_accounts`);
  const t0 = Date.now();
  const betaEnd = new Date(t0 + 20_000), opening = new Date(t0 + 40_000);
  assert.equal(await setLaunchClock(c, betaEnd, opening), 17);
  const tickers = await stageTickers(c, 4);
  const season1 = String((await one(`select xtal_private.admin_start_first_season($1) id`, [betaEnd])).id);

  // 4 beta accounts and 150 real players; the first 20 real players are signed in, the rest offline.
  const beta: string[] = [];
  for (let i = 1; i <= 4; i++) beta.push(await betaAccount(i, `beta_tester_${i}`));
  const real: string[] = [];
  for (let i = 0; i < 150; i++) real.push(await addPlayer(c, `real_${String(i).padStart(3, '0')}`, { admitted: false, session: i < 20 }));
  const queueBefore = (await c.query(`select user_id, queue_no from xtal_private.launch_queue order by queue_no`)).rows;
  assert.equal(queueBefore.length, 150, 'every real player is queued; no beta account is');
  assert.deepEqual(queueBefore.map((r) => r.user_id), real, 'queue order is sign-up order');
  const codesBefore = (await one(`select count(*)::int n from public.invite_codes where used_by is not null`)).n;
  assert.equal(Number((await one(`select count(*) n from public.wallets where season_id = $1`, [season1])).n), 154);

  // Before the cutoff: beta trades, real players wait, nothing admits, the season is not due.
  for (const id of beta) assert.equal(await allowed(id), true);
  await trade(c, beta[0], tickers[0], 'buy', '5000');
  await trade(c, beta[1], tickers[1], 'buy', '3000');
  assert.equal(await allowed(real[0]), false);
  assert.equal(await tradeError(c, real[0], tickers[0], 'buy', '1000'), 'SEASON_CLOSED');
  assert.equal((await one(`select xtal_private.admit_launch_batch() n`)).n, 0);
  assert.equal(await seasonClock().then((r) => r.reason), 'NOT_DUE');

  // Cutoff. Existing beta sessions lose access at once, before any job has run.
  await until(betaEnd.getTime() + 500);
  for (const id of beta) assert.equal(await allowed(id), false);
  assert.equal(await tradeError(c, beta[0], tickers[0], 'sell', '1000'), 'SEASON_CLOSED');
  assert.equal(await allowed(real[0]), false);
  assert.equal(await tradeError(c, real[0], tickers[0], 'buy', '1000'), 'SEASON_CLOSED');

  // 6:00 PM beta scrub (every minute): identities removed, sessions deleted, sign-in banned; a repeat does nothing.
  assert.equal((await one(`select xtal_private.scrub_expired_beta() n`)).n, 4);
  assert.equal((await one(`select xtal_private.scrub_expired_beta() n`)).n, 0);
  assert.equal(Number((await one(`select count(*) n from auth.sessions where user_id = any($1::uuid[])`, [beta])).n), 0);
  assert.equal(Number((await one(`select count(*) n from public.profiles where user_id = any($1::uuid[]) and username like 'beta_tester%'`, [beta])).n), 0);

  // 6:01 PM season clock: closes the beta season and opens a fresh one with fresh pools and wallets.
  const reset = await seasonClock();
  assert.equal(reset.action, 'reset', JSON.stringify(reset));
  const season2 = reset.new_season_id;
  const s2 = await one(`select starts_at, ends_at, status from public.seasons where id = $1`, [season2]);
  assert.ok(new Date(s2.starts_at) >= betaEnd);
  assert.equal(new Date(s2.ends_at).getTime(), new Date((await one(`select xtal_private.next_season_end($1, now()) e`, [betaEnd])).e).getTime());
  // The reset copies the coins into new ticker rows: ids change with the season (clients must refetch).
  const tickers2 = (await c.query(`select id from public.tickers where season_id = $1 order by id`, [season2])).rows.map((r) => r.id);
  assert.equal(tickers2.filter((id) => tickers.includes(id)).length, 0);
  const pools = (await c.query(`select p.cash, p.coins, p.seed_cash, p.seed_coins, p.rot_net from public.pools p where season_id = $1`, [season2])).rows;
  assert.equal(pools.length, 4, 'the same 4 coins carry over when no new coins are staged');
  for (const p of pools) {
    assert.equal(p.cash, p.seed_cash);
    assert.equal(p.coins, p.seed_coins);
    assert.equal(p.seed_cash, String((await one(`select value from public.config where key = 'POOL_SEED_CASH'`)).value));
    assert.equal(p.rot_net, '0');
  }
  const wallets = (await c.query(`select user_id, cash, start_cash from public.wallets where season_id = $1`, [season2])).rows;
  assert.equal(wallets.length, 150, 'every real player gets a fresh wallet');
  assert.ok(wallets.every((w) => w.cash === w.start_cash && w.cash === '10000'));
  assert.equal(wallets.filter((w) => beta.includes(w.user_id)).length, 0, 'no beta wallet');
  // Real registrations, invites and queue positions survive the reset.
  assert.deepEqual((await c.query(`select user_id, queue_no from xtal_private.launch_queue order by queue_no`)).rows, queueBefore);
  assert.equal((await one(`select count(*)::int n from public.invite_codes where used_by is not null`)).n, codesBefore);
  assert.equal(Number((await one(`select count(*) n from public.profiles where user_id = any($1::uuid[])`, [real])).n), 150);
  // A retry of the season clock (or a second scheduler run) does nothing.
  assert.equal((await seasonClock()).reason, 'NOT_DUE');
  assert.equal(Number((await one(`select count(*) n from public.seasons`)).n), 2);

  // Overnight: still closed to real players, nothing admits before 7 AM.
  assert.equal(await allowed(real[0]), false);
  assert.equal((await one(`select xtal_private.admit_launch_batch() n`)).n, 0);

  // 7:00 AM opening. Two scheduler runs at the same moment admit one batch of 100, in queue order,
  // offline accounts included; a third run in the same minute admits nobody.
  await until(opening.getTime() + 500);
  const [x, y] = await Promise.all([c.query(`select xtal_private.admit_launch_batch() n`), c2.query(`select xtal_private.admit_launch_batch() n`)]);
  assert.equal(x.rows[0].n + y.rows[0].n, 100);
  assert.equal((await one(`select xtal_private.admit_launch_batch() n`)).n, 0);
  const admitted = (await c.query(`select user_id from xtal_private.launch_queue where admitted_at is not null order by queue_no`)).rows.map((r) => r.user_id);
  assert.deepEqual(admitted, real.slice(0, 100));

  // Admitted and signed in: plays. Admitted but offline: needs to sign in first. Not yet admitted: waits.
  assert.equal(await allowed(real[0]), true);
  const t = await trade(c, real[0], tickers2[0], 'buy', '2000');
  assert.equal(t.season_id, season2);
  assert.equal(await allowed(real[50]), false, 'admitted, but no session yet');
  await addSession(c, real[50]);
  assert.equal(await allowed(real[50]), true);
  await addSession(c, real[120]);
  assert.equal(await allowed(real[120]), false, 'signed in but not admitted yet');

  // Rankings: the new season has no beta accounts; the beta season's history is hidden from real players.
  const board = await asUser(c, real[0], async () => (await c.query(`select * from public.get_leaderboard(null, 'return')`)).rows);
  assert.ok(board.length > 0);
  assert.equal(board.filter((r) => /beta|removed_/.test(r.username)).length, 0);
  const old = await asUser(c, real[0], async () => (await c.query(`select * from public.get_leaderboard($1, 'return')`, [season1])).rows).catch((e) => e.message);
  assert.ok(Array.isArray(old) ? old.length === 0 : true, `beta season history visible: ${JSON.stringify(old).slice(0, 200)}`);
  const seasons = await asUser(c, real[0], async () => (await c.query(`select id from public.get_seasons()`)).rows.map((r) => r.id));
  assert.equal(seasons.includes(season1), false, 'the beta season is not listed');
  assert.ok(seasons.includes(season2));

  // After trading starts, a retried reset cannot reset the economy.
  assert.equal((await seasonClock()).reason, 'NOT_DUE');
  assert.equal(Number((await one(`select count(*) n from public.ledger where season_id = $1 and type = 'buy'`, [season2])).n), 1);

  // The real scheduler: put the minute job back and let pg_cron admit the remaining 50 by itself.
  const job = cronJobs.find((j) => j.jobname === 'xtal_launch_queue_admit');
  assert.ok(job, 'the admission job exists in this database');
  await c.query(`select cron.schedule($1, $2, $3)`, [job.jobname, job.schedule, job.command]);
  const deadline = Date.now() + 75_000;
  let waiting = 50;
  while (waiting > 0 && Date.now() < deadline) {
    await sleep(2000);
    waiting = Number((await one(`select count(*) n from xtal_private.launch_queue where admitted_at is null`)).n);
  }
  assert.equal(waiting, 0, 'pg_cron admitted the rest within a minute');
  assert.equal(await allowed(real[120]), true);
  assert.deepEqual(await invariants(c), []);
});

test('failure: a blocked reset keeps the queue closed; the next run recovers without double-resetting', async () => {
  await wipe(c);
  await c.query(`delete from xtal_private.beta_accounts`);
  const t0 = Date.now();
  const betaEnd = new Date(t0 + 4_000), opening = new Date(t0 + 8_000);
  await setLaunchClock(c, betaEnd, opening);
  const tickers = await stageTickers(c, 3);
  await c.query(`select xtal_private.admin_start_first_season($1)`, [betaEnd]);
  const p = await addPlayer(c, 'waiting_one', { admitted: false });
  await until(opening.getTime() + 500);

  // The 6:01 PM reset could not open a season (here: no approved coins to carry over).
  for (const id of tickers) await c.query(`select xtal_private.admin_set_ticker_approved($1, false)`, [id]);
  const blocked = await seasonClock();
  assert.equal(blocked.action, 'blocked');
  assert.equal(Number((await one(`select count(*) n from xtal_private.admin_alerts where kind = 'reset_blocked'`)).n), 1);
  assert.equal(Number((await one(`select count(*) n from public.seasons where status = 'open'`)).n), 1, 'old season still open');
  assert.equal((await one(`select xtal_private.launch_season_ready() r`)).r, false);
  assert.equal((await one(`select xtal_private.admit_launch_batch() n`)).n, 0, 'no admission without a fresh season');
  assert.equal(await allowed(p), false);

  // Fixed, then the next hourly run resets once and admission starts.
  for (const id of tickers) await c.query(`select xtal_private.admin_set_ticker_approved($1, true)`, [id]);
  assert.equal((await seasonClock()).action, 'reset');
  assert.equal((await seasonClock()).reason, 'NOT_DUE');
  assert.equal((await one(`select xtal_private.admit_launch_batch() n`)).n, 1);
  assert.equal(await allowed(p), true);
  assert.equal((await one(`select value from public.config where key = 'TRADING_HALTED'`)).value, '0');
  assert.deepEqual(await invariants(c), []);
});

test('beta Auth deletion through the cleanup route: refused without the secret, deletes after the scrub, safe to repeat', { skip: APP ? false : 'set XTAL_APP_URL' }, async () => {
  await wipe(c);
  await c.query(`delete from xtal_private.beta_accounts`);
  const betaEnd = new Date(Date.now() + 3_000);
  await setLaunchClock(c, betaEnd, new Date(Date.now() + 6_000));
  await stageTickers(c, 2);
  await c.query(`select xtal_private.admin_start_first_season($1)`, [betaEnd]);
  const ids = [await betaAccount(1, 'beta_tester_1', true), await betaAccount(2, 'beta_tester_2', true)];
  // The local app's cron secret (its environment, else its env file); never printed.
  const secret = process.env.CRON_SECRET ?? /^CRON_SECRET=(.+)$/m.exec(readFileSync(new URL('../../.env.local', import.meta.url), 'utf8'))?.[1]?.trim();
  assert.ok(secret);
  const run = (auth?: string) => fetch(APP + '/api/cron/beta-cleanup', { headers: auth ? { authorization: auth } : {} });
  assert.equal((await run()).status, 401);
  assert.equal((await run('Bearer wrong')).status, 401);
  // Before the cutoff the database hands out no targets.
  assert.equal((await run(`Bearer ${secret}`)).status, 200);
  assert.equal(Number((await one(`select count(*) n from auth.users where id = any($1::uuid[])`, [ids])).n), 2);
  await until(betaEnd.getTime() + 500);
  const r = await run(`Bearer ${secret}`);
  assert.equal(r.status, 200, await r.text());
  assert.equal(Number((await one(`select count(*) n from auth.users where id = any($1::uuid[])`, [ids])).n), 0);
  assert.equal(Number((await one(`select count(*) n from xtal_private.beta_accounts where auth_deleted_at is not null`)).n), 2);
  assert.equal((await run(`Bearer ${secret}`)).status, 200, 'a repeat run is a no-op');
  assert.deepEqual(await invariants(c), []);
});
