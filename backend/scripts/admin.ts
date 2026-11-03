// XTAL admin CLI. No admin UI exists by design.
//
//   npx tsx scripts/admin.ts <command> [args]
//
// Environment (never commit these; never paste them into logs):
//   XTAL_DATABASE_URL         Postgres connection string for the verified XTAL project
//   XTAL_SUPABASE_URL         (reset-passwords only) project API URL
//   XTAL_SUPABASE_SECRET_KEY  (reset-passwords only) secret key
//   XTAL_PUBLIC_URL           (invites, optional) confirmed site address; adds a join_url column
//   XTAL_PRIVATE_DIR          (optional) where sensitive output goes; default ~/XTAL-private
//   XTAL_DATABASE_CA          (remote) Supabase's root certificate, downloaded from the dashboard
//                             (Project Settings > Database > SSL Configuration); default
//                             ~/XTAL-private/prod-ca-2021.crt. Verification is never turned off.
//
// Sensitive output (invite CSVs, new passwords) is written outside every Git working tree,
// directory mode 0700, files 0600, never overwritten. Nothing sensitive is printed to the console.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomInt } from 'node:crypto';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import pg from 'pg';
import { createClient } from '@supabase/supabase-js';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0, O, 1, I
const OUT_DIR = resolve(process.env.XTAL_PRIVATE_DIR || join(homedir(), 'XTAL-private'));
const args = process.argv.slice(2);
const command = args[0];

function flag(name: string): string | undefined {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
}
function need(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Set ${name} in the environment`);
  return v;
}
function insideGitWorkTree(dir: string): boolean {
  try {
    return execFileSync('git', ['-C', dir, 'rev-parse', '--is-inside-work-tree'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() === 'true';
  } catch {
    return false;
  }
}
function writeSensitive(file: string, content: string): string {
  mkdirSync(OUT_DIR, { recursive: true, mode: 0o700 });
  if (insideGitWorkTree(OUT_DIR)) throw new Error(`${OUT_DIR} is inside a Git working tree; set XTAL_PRIVATE_DIR to a private folder outside every repository`);
  const path = join(OUT_DIR, file);
  writeFileSync(path, content, { mode: 0o600, flag: 'wx' });
  return path;
}
// "23.45" -> 2345n (hundredths of XT). Rejects more than two decimals.
function xt(input: string | undefined): string {
  if (!input || !/^\d+(\.\d{1,2})?$/.test(input)) throw new Error(`expected an XT amount like 23.45, got ${input ?? 'nothing'}`);
  const [whole, frac = ''] = input.split('.');
  return (BigInt(whole) * 100n + BigInt(frac.padEnd(2, '0'))).toString();
}
const csv = (v: string) => (/[",\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v);
const randomCode = () => Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
const randomPassword = () => Array.from({ length: 16 }, () => 'abcdefghjkmnpqrstuvwxyz23456789'[randomInt(31)]).join('');

// Supabase project ref from a direct (db.REF.supabase.co) or pooler (user postgres.REF) URL.
function projectRef(url: string): string | null {
  const u = new URL(url);
  return /^db\.([a-z0-9]{20})\.supabase\.co$/.exec(u.hostname)?.[1]
    ?? /^postgres\.([a-z0-9]{20})$/.exec(decodeURIComponent(u.username))?.[1] ?? null;
}
const isLocalUrl = (url: string) => ['127.0.0.1', 'localhost'].includes(new URL(url).hostname);

async function db(): Promise<pg.Client> {
  const url = need('XTAL_DATABASE_URL');
  const host = new URL(url).hostname;
  const local = isLocalUrl(url);
  if (!local && !args.includes('--yes')) {
    throw new Error(`Target database host is ${host}. Confirm it is the XTAL project, then re-run with --yes.`);
  }
  // Supabase signs its database certificates with its own root, which Node does not trust by default.
  const caPath = process.env.XTAL_DATABASE_CA || join(homedir(), 'XTAL-private', 'prod-ca-2021.crt');
  let ca: string | undefined;
  if (!local) {
    try { ca = readFileSync(caPath, 'utf8'); } catch {
      throw new Error(`Supabase root certificate not found at ${caPath}. Download it from Project Settings > Database > SSL Configuration.`);
    }
  }
  // pg lets sslmode in the URL override the ssl option, so drop it and verify with the pinned root.
  const u = new URL(url); u.searchParams.delete('sslmode');
  const c = new pg.Client({ connectionString: u.toString(), ssl: local ? undefined : { rejectUnauthorized: true, ca } });
  await c.connect();
  return c;
}

const commands: Record<string, () => Promise<void>> = {
  // invites --batch NAME --count N --target local|PROJECT_REF [--yes]
  // Registers N new codes in one transaction and writes them (no names) to a private CSV.
  // --target must match the database in XTAL_DATABASE_URL, so codes cannot land in the wrong project.
  async invites() {
    const batch = flag('batch'), count = Number(flag('count')), target = flag('target');
    if (!batch || !/^[A-Za-z0-9_-]{1,40}$/.test(batch) || !Number.isInteger(count) || count < 1 || count > 500 || !target) {
      throw new Error('usage: invites --batch NAME --count 1..500 --target local|PROJECT_REF');
    }
    const url = need('XTAL_DATABASE_URL');
    const actual = isLocalUrl(url) ? 'local' : projectRef(url);
    if (actual !== target) throw new Error(`--target ${target} does not match XTAL_DATABASE_URL (${actual ?? 'unrecognized host'}); nothing created`);
    const base = process.env.XTAL_PUBLIC_URL?.replace(/\/$/, '');
    if (base && !/^https:\/\/[a-z0-9.-]+$/i.test(base) && !isLocalUrl(base)) throw new Error('XTAL_PUBLIC_URL must be an https origin with no path');
    const c = await db();
    const codes: string[] = [];
    try {
      await c.query('begin');
      if ((await c.query('select 1 from public.invite_codes where batch = $1 limit 1', [batch])).rowCount) {
        throw new Error(`batch ${batch} already exists; choose a new batch name`);
      }
      while (codes.length < count) {
        const code = randomCode();
        const r = await c.query(`insert into public.invite_codes (code, batch) values ($1, $2) on conflict do nothing`, [code, batch]);
        if (r.rowCount === 1) codes.push(code);
      }
      // Write the file before committing: if it cannot be written, no codes are registered.
      const header = base ? 'code,batch,join_url' : 'code,batch';
      const path = writeSensitive(`invites-${target}-${batch}.csv`, header + '\n'
        + codes.map((k) => (base ? [k, batch, `${base}/join#c=${k}`] : [k, batch]).map(csv).join(',')).join('\n') + '\n');
      try {
        await c.query('commit');
      } catch (e) {
        unlinkSync(path); // never leave a file of codes that were not registered
        throw e;
      }
      console.log(`Registered ${codes.length} codes in batch ${batch} on ${target}. CSV: ${path}`);
    } catch (e) {
      await c.query('rollback').catch(() => {});
      throw e;
    } finally {
      await c.end();
    }
  },

  // invites-revoke --batch NAME            cancel every UNUSED code in a batch
  // invites-revoke --code CODE             cancel one unused code (type it from the private CSV)
  // Revoked codes fail exactly like unknown ones. Codes already used are never touched.
  async 'invites-revoke'() {
    const batch = flag('batch'), code = flag('code')?.trim().toUpperCase();
    if (!batch === !code) throw new Error('usage: invites-revoke --batch NAME | --code CODE');
    if (code && !/^[A-HJ-NP-Z2-9]{8}$/.test(code)) throw new Error('not a valid code format');
    const c = await db();
    try {
      const r = await c.query(`update public.invite_codes set revoked_at = now()
                                where used_by is null and revoked_at is null and ${batch ? 'batch = $1' : 'code = $1'}`, [batch ?? code]);
      console.log(`Revoked ${r.rowCount} unused code(s).`);
    } finally { await c.end(); }
  },

  // invites-expire --batch NAME --days N   unused codes in the batch stop working after N days
  async 'invites-expire'() {
    const batch = flag('batch'), days = Number(flag('days'));
    if (!batch || !Number.isInteger(days) || days < 1 || days > 365) throw new Error('usage: invites-expire --batch NAME --days 1..365');
    const c = await db();
    try {
      const r = await c.query(`update public.invite_codes set expires_at = now() + make_interval(days => $2)
                                where batch = $1 and used_by is null and revoked_at is null returning expires_at`, [batch, days]);
      console.log(`${r.rowCount} unused code(s) in ${batch} expire ${r.rows[0]?.expires_at?.toISOString() ?? '(none left)'}.`);
    } finally { await c.end(); }
  },

  // invites-report --batch NAME — who joined with this batch, and when (usernames only, never codes).
  async 'invites-report'() {
    const batch = flag('batch');
    if (!batch) throw new Error('usage: invites-report --batch NAME');
    const c = await db();
    try {
      const counts = await c.query(`select count(*) total, count(used_by) redeemed, count(revoked_at) revoked,
                                           count(*) filter (where used_by is null and expires_at <= now()) expired
                                      from public.invite_codes where batch = $1`, [batch]);
      console.table(counts.rows);
      console.table((await c.query('select * from xtal_private.admin_invite_report($1)', [batch])).rows);
    } finally { await c.end(); }
  },

  // players list | players suspend USERNAME --note "why" | players unsuspend USERNAME
  // players shared-browsers [--days 7] | players overlap [--season ID]
  async players() {
    const [, sub, name] = args;
    const c = await db();
    try {
      if (sub === 'suspend' || sub === 'unsuspend') {
        if (!name || !/^[a-z0-9_]{3,20}$/.test(name)) throw new Error(`usage: players ${sub} USERNAME${sub === 'suspend' ? ' --note "reason"' : ''}`);
        const note = sub === 'suspend' ? (flag('note') ?? 'extra account') : null;
        const r = await c.query(`update public.profiles set suspended_at = ${sub === 'suspend' ? 'now()' : 'null'}, suspended_note = $2
                                  where username = $1`, [name, note]);
        if (r.rowCount !== 1) throw new Error(`no player named ${name}`);
        console.log(sub === 'suspend'
          ? `Suspended ${name}: can sign in and look, can't trade, not ranked, no cash in later seasons.`
          : `Unsuspended ${name}. They get cash again from the next season (or ask before granting mid-season).`);
      } else if (sub === 'erase') {
        // Removes the person's identity but keeps the fake-money records (see 20261030000000_player_erasure.sql).
        if (!name || !/^[a-z0-9_]{3,20}$/.test(name)) throw new Error('usage: players erase USERNAME --yes');
        if (!args.includes('--yes')) throw new Error(`players erase ${name} is permanent (the name, sign-in and sessions cannot be restored); re-run with --yes`);
        const r = await c.query('select xtal_private.admin_erase_player($1) as r', [name]);
        console.log('Erased:', JSON.stringify(r.rows[0].r));
      } else if (sub === 'shared-browsers') {
        const days = Number(flag('days') ?? 7);
        const r = await c.query('select * from xtal_private.admin_shared_browsers($1)', [days]);
        console.log('Browsers used by more than one account (often an innocent shared computer; review before acting):');
        console.table(r.rows);
      } else if (sub === 'overlap') {
        const r = await c.query('select * from xtal_private.admin_trade_overlap($1)', [flag('season') ?? null]);
        console.log('Account pairs repeatedly trading the same ticker in opposite directions within 60 s (a lead, not proof):');
        console.table(r.rows);
      } else {
        const r = await c.query(`select pr.username, pr.created_at, ic.batch, pr.suspended_at is not null suspended, pr.suspended_note
                                   from public.profiles pr left join public.invite_codes ic on ic.used_by = pr.user_id
                                  order by pr.created_at`);
        console.table(r.rows);
      }
    } finally { await c.end(); }
  },

  // invites-status --batch NAME — counts only; never prints codes.
  async 'invites-status'() {
    const batch = flag('batch');
    if (!batch) throw new Error('usage: invites-status --batch NAME');
    const c = await db();
    try {
      const r = await c.query(`select count(*) total, count(used_by) redeemed, count(*) - count(used_by) unused
                                 from public.invite_codes where batch = $1`, [batch]);
      console.table(r.rows);
    } finally { await c.end(); }
  },

  // tickers list | tickers add SYMBOL "Name" START_PRICE_XT | tickers approve ID --reviewed | tickers unapprove ID
  async tickers() {
    const [, sub, a, b, price] = args;
    const c = await db();
    try {
      if (sub === 'add') {
        const r = await c.query('select xtal_private.admin_add_ticker($1, $2, $3) id', [a, b, xt(price)]);
        console.log(`Staged ticker id ${r.rows[0].id} (unapproved). Review manually before approving.`);
      } else if (sub === 'approve') {
        if (!args.includes('--reviewed')) {
          throw new Error('Manual review required: confirm the symbol and name do not reference a real person '
            + '(including classmates or teachers), a school, or anything offensive, then pass --reviewed.');
        }
        await c.query('select xtal_private.admin_set_ticker_approved($1, true)', [a]);
        console.log(`Approved ticker ${a}.`);
      } else if (sub === 'unapprove') {
        await c.query('select xtal_private.admin_set_ticker_approved($1, false)', [a]);
        console.log(`Unapproved ticker ${a}. If it is live, trading in it stops immediately.`);
      } else {
        const r = await c.query(`select t.id, coalesce(t.season_id::text, 'staged') season, t.symbol, t.name, t.approved,
                                        to_char(t.start_price / 100.0, 'FM999990.00') start_xt
                                   from public.tickers t order by t.season_id nulls first, t.symbol`);
        console.table(r.rows);
      }
    } finally { await c.end(); }
  },

  // reset-passwords --usernames path/to/usernames.txt   (one username per line)
  async 'reset-passwords'() {
    const file = flag('usernames');
    if (!file) throw new Error('usage: reset-passwords --usernames FILE');
    const usernames = readFileSync(file, 'utf8').split(/\r?\n/).map((s) => s.trim().toLowerCase()).filter(Boolean);
    const c = await db();
    const r = await c.query('select user_id, username from public.profiles where username = any($1)', [usernames]);
    await c.end();
    const found = new Map(r.rows.map((x) => [x.username as string, x.user_id as string]));
    const admin = createClient(need('XTAL_SUPABASE_URL'), need('XTAL_SUPABASE_SECRET_KEY'), { auth: { persistSession: false } });
    const lines = ['username,new_password,status'];
    let done = 0;
    for (const u of usernames) {
      const id = found.get(u);
      if (!id) { lines.push(`${csv(u)},,unknown_username`); continue; }
      const password = randomPassword();
      const { error } = await admin.auth.admin.updateUserById(id, { password });
      lines.push(error ? `${csv(u)},,failed` : `${csv(u)},${password},reset`);
      if (!error) done++;
    }
    const path = writeSensitive(`password-resets-${new Date().toISOString().replace(/[:.]/g, '-')}.csv`, lines.join('\n') + '\n');
    console.log(`Reset ${done} of ${usernames.length} passwords. Hand out from: ${path} (delete after use).`);
  },

  // check — run the invariant check now (halts trading on mismatch) and show open alerts.
  async check() {
    const c = await db();
    const r = await c.query('select xtal_private.run_invariant_check() r');
    const v = await c.query('select xtal_private.check_invariants() v');
    const alerts = await c.query(`select id, kind, created_at from xtal_private.admin_alerts where acknowledged_at is null order by id`);
    await c.end();
    console.log(JSON.stringify(r.rows[0].r));
    if (v.rows[0].v.length) console.log(JSON.stringify(v.rows[0].v, null, 2));
    if (alerts.rows.length) console.table(alerts.rows);
  },

  // alerts ack ID
  async alerts() {
    const c = await db();
    if (args[1] === 'ack') await c.query('update xtal_private.admin_alerts set acknowledged_at = now() where id = $1', [args[2]]);
    const r = await c.query(`select id, kind, created_at, acknowledged_at, detail from xtal_private.admin_alerts order by id desc limit 20`);
    await c.end();
    for (const row of r.rows) console.log(JSON.stringify(row));
  },

  // season status | season start-first --ends-at ISO | season halt | season resume
  async season() {
    const sub = args[1];
    const c = await db();
    try {
      if (sub === 'start-first') {
        // Default: the next Sunday 6:00 PM Los Angeles. Later seasons keep that wall-clock time.
        const ends = flag('ends-at') ?? (await c.query('select xtal_private.next_sunday_6pm() t')).rows[0].t.toISOString();
        if (Number.isNaN(Date.parse(ends))) throw new Error('usage: season start-first [--ends-at 2026-11-01T18:00:00-08:00]');
        const r = await c.query('select xtal_private.admin_start_first_season($1) id', [ends]);
        console.log(`Opened season ${r.rows[0].id}. Later seasons end at the same Los Angeles wall-clock time each week.`);
      } else if (sub === 'halt' || sub === 'resume') {
        const r = await c.query('select xtal_private.admin_set_trading_halted($1) r', [sub === 'halt']);
        console.log(JSON.stringify(r.rows[0].r));
      } else {
        const r = await c.query(`select id, status, starts_at, ends_at,
            (select value from public.config where key = 'TRADING_HALTED') halted,
            (select count(*) from public.wallets w where w.season_id = s.id) players
          from public.seasons s order by id desc limit 5`);
        console.table(r.rows);
      }
    } finally { await c.end(); }
  },
  // market status | market seed XT | market seed --suggest
  async market() {
    const [, sub, value] = args;
    const c = await db();
    try {
      if (sub === 'seed') {
        // Next season's pool seed cash per ticker = active players x 50.00 XT / tickers, at least 1,500.00 XT
        // (user decision 2026-10-28, replacing the 275-400 XT clamp): an 8 XT buy moves the price about 1%,
        // a whole 50 XT balance about 7%. Above the floor the pools grow with the number of players.
        const r = await c.query(`select
            (select count(*) from public.wallets w join public.seasons s on s.id = w.season_id and s.status = 'open') players,
            (select count(*) from public.tickers where season_id is null and approved) staged,
            (select count(*) from public.tickers t join public.seasons s on s.id = t.season_id and s.status = 'open' where t.approved) live`);
        const { players, staged, live } = r.rows[0];
        const tickers = Number(staged) || Number(live) || 4;
        const raw = (BigInt(players) * 5000n) / BigInt(tickers);
        const suggested = (raw < 150000n ? 150000n : raw).toString();
        const amount = args.includes('--suggest') ? suggested : xt(value);
        if (BigInt(amount) <= 0n) throw new Error('seed must be positive');
        await c.query(`update public.config set value = $1, updated_at = now() where key = 'POOL_SEED_CASH'`, [amount]);
        console.log(`Next season pool seed: ${(Number(amount) / 100).toFixed(2)} XT per ticker `
          + `(${players} players x 50.00 XT / ${tickers} tickers = ${(Number(raw) / 100).toFixed(2)}, `
          + `with the 1,500.00 floor suggests ${(Number(suggested) / 100).toFixed(2)}).`);
      } else {
        const r = await c.query('select xtal_private.admin_status() s');
        console.log(JSON.stringify(r.rows[0].s, null, 2));
      }
    } finally { await c.end(); }
  },

  // engine status | engine on | engine off | engine set KEY VALUE   (docs/ENGINE_OPS.md)
  // The engine_config CHECK constraints reject unsafe values (e.g. p_bias_bps above 6000, jumps above 400 bps).
  async engine() {
    const [, sub, key, value] = args;
    const c = await db();
    try {
      if (sub === 'on' || sub === 'off') {
        await c.query('select xtal_private.admin_engine_set($1)', [sub === 'on']);
        console.log(`Engine ${sub}. Turning it back on never replays a backlog.`);
      } else if (sub === 'set') {
        const allowed = ['p_jump_bps', 'p_bias_bps', 'edge_pull', 'ah_p_jump_bps', 'ah_every_steps', 'quiet_sigma_bps',
                         'quiet_cap_bps', 'quiet_revert', 'max_jump_bps', 'band_bps', 'tiers', 'ah_tiers',
                         // engine v3 (docs/ENGINE_SPEC.md section 15)
                         'moods_enabled', 'mood_weights', 'mood_bias_bps', 'events_enabled', 'events_min', 'events_max',
                         'event_kinds', 'event_warn_minutes', 'event_start_hour', 'event_end_hour',
                         'tempo_enabled', 'tempo_weights', 'calm_p_jump_bps', 'busy_p_jump_bps', 'busy_trades_5m',
                         // engine v4 swings (section 16) and the 3 Nov 2026 retune (section 17)
                         'band_up_bps', 'event_max_total_bps', 'events_per_coin', 'swings_enabled', 'swing_block_minutes',
                         'swing_new_round_pct', 'swing_max_blocks', 'swing_sigma', 'swing_gain_up', 'swing_gain_down',
                         'swing_boost', 'swing_catchup_cap_bps', 'swing_catchup_hours', 'swing_flow_neutral'];
        if (!key || !allowed.includes(key) || value === undefined) throw new Error(`usage: engine set ${allowed.join('|')} VALUE`);
        const cast = /tiers|weights|kinds/.test(key) ? '::jsonb' : (key.endsWith('_enabled') || key === 'swing_flow_neutral') ? '::boolean' : '::numeric';
        if (key === 'band_bps' || key === 'band_up_bps') {
          // Pools keep the band limits set when the season opened; a mid-season change only moves the swing targets.
          console.warn('Warning: band changes take effect on pools only at the next season open. Change bands at the Sunday reset.');
        }
        const eventKey = /^event|^events_/.test(key);
        if (eventKey) {
          console.warn('Warning: event settings reshape today\'s schedule immediately. Change them between 21:05 and 07:45 Los Angeles time.');
        }
        // The recomputed schedule's earlier events never ran, so event anchoring restarts from now (ENGINE_SPEC section 17).
        const restart = eventKey ? ', swing_event_since_step = floor(extract(epoch from now()) / step_seconds)::bigint' : '';
        await c.query(`update xtal_private.engine_config set ${key} = $1${cast}${restart}, updated_at = now() where true`, [value]);
        console.log(`Engine ${key} = ${value}. Prefer changing settings at the Sunday reset so the week stays fair.`);
      } else {
        const r = await c.query(`select to_jsonb(c) - 'id' cfg, xtal_private.engine_regime() regime,
                                        (select last_step_at from xtal_private.market_state) last_step_at,
                                        (select count(*) from xtal_private.engine_errors where at > now() - interval '1 day') errors_24h
                                   from xtal_private.engine_config c`);
        console.log(JSON.stringify(r.rows[0], null, 2));
      }
    } finally { await c.end(); }
  },

  // jobs on | jobs off — schedule or remove the pg_cron jobs (season clock, invariants/reconcile, cleanup). The engine needs no job.
  async jobs() {
    if (args[1] !== 'on' && args[1] !== 'off') throw new Error('usage: jobs on|off');
    const c = await db();
    const r = await c.query('select xtal_private.admin_schedule_jobs($1) r', [args[1] === 'on']);
    await c.end();
    console.log(JSON.stringify(r.rows[0].r));
  },

  // export-trades [--season ID] — trade timestamps per username, for spotting machine-regular accounts.
  async 'export-trades'() {
    const season = flag('season');
    const c = await db();
    const r = await c.query(`select p.username, t.symbol, l.type side, l.created_at
        from public.ledger l join public.profiles p on p.user_id = l.user_id join public.tickers t on t.id = l.ticker_id
       where l.type in ('buy', 'sell')
         and l.season_id = coalesce($1::bigint, (select id from public.seasons order by (status = 'open') desc, id desc limit 1))
       order by p.username, l.created_at`, [season ?? null]);
    await c.end();
    const path = writeSensitive(`trades-${season ?? 'current'}-${new Date().toISOString().replace(/[:.]/g, '-')}.csv`,
      'username,ticker,side,executed_at\n' + r.rows.map((x) => [x.username, x.symbol, x.side, x.created_at.toISOString()].map(csv).join(',')).join('\n') + '\n');
    console.log(`Exported ${r.rows.length} trades: ${path}`);
  },
};

const run = commands[command ?? ''];
if (!run) {
  console.log(`commands: ${Object.keys(commands).join(', ')}`);
  process.exit(command ? 1 : 0);
}
run().catch((e: Error) => { console.error(e.message); process.exit(1); });
