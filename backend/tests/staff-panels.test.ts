// Owner and moderator panels (migration 20261103040000). Real Auth with TOTP on the disposable stack: both staff
// identities are provisioned with one-use bootstrap tokens and pinned factors, exactly as in production.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type pg from 'pg';
import { addPlayer, asUser, closeAll, connect, freshSeason, invariants, local } from './helpers.ts';

let c: pg.Client;
let owner: SupabaseClient, mod: SupabaseClient, ownerSecret: string, modSecret: string, ownerFactor: string;
let A: string, B: string, tickers: string[];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function totp(encoded: string, stepOffset = 0) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = '';
  for (const x of encoded.replace(/=/g, '')) bits += alphabet.indexOf(x.toUpperCase()).toString(2).padStart(5, '0');
  const bytes = Buffer.from(bits.match(/.{8}/g)!.map((x) => parseInt(x, 2)));
  const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000) + stepOffset));
  const digest = createHmac('sha1', bytes).update(counter).digest(), offset = digest[19] & 15;
  return String((digest.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

// Bootstraps one staff identity ('operator' or 'moderator'), enrolls TOTP, pins it and enables it.
async function provision(kind: 'operator' | 'moderator') {
  const s = local();
  const admin = createClient(s.API_URL, s.SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  const token = randomBytes(32).toString('hex'), password = randomBytes(24).toString('base64'), email = `${randomUUID()}@example.invalid`;
  await c.query(`update xtal_private.${kind}_identity set bootstrap_digest = encode(extensions.digest($1, 'sha256'), 'hex'), bootstrap_expires_at = now() + interval '5 minutes'`, [token]);
  const created = await admin.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { [`xtal_${kind}_bootstrap`]: token } });
  assert.equal(created.error, null);
  const client = createClient(s.API_URL, s.ANON_KEY, { auth: { persistSession: false, autoRefreshToken: false } });
  assert.equal((await client.auth.signInWithPassword({ email, password })).error, null);
  const enrolled = await client.auth.mfa.enroll({ factorType: 'totp', friendlyName: kind });
  assert.equal(enrolled.error, null);
  const factor = enrolled.data!.id, secret = enrolled.data!.totp.secret;
  const ch = await client.auth.mfa.challenge({ factorId: factor });
  assert.equal((await client.auth.mfa.verify({ factorId: factor, challengeId: ch.data!.id, code: totp(secret) })).error, null);
  await c.query(`update xtal_private.${kind}_identity set factor_id = $1, enabled = true`, [factor]);
  return { client, secret, factor, userId: created.data.user!.id };
}
const rpc = async (cl: SupabaseClient, fn: string, args: Record<string, unknown> = {}) => {
  const r = await cl.rpc(fn, args);
  if (r.error) throw new Error(r.error.message);
  return r.data;
};

before(async () => {
  c = await connect();
  await c.query(`delete from xtal_private.operator_sessions; delete from xtal_private.operator_attempts;
    update xtal_private.operator_identity set user_id = null, factor_id = null, enabled = false, bootstrap_digest = null, bootstrap_expires_at = null;
    update xtal_private.moderator_identity set user_id = null, factor_id = null, enabled = false, bootstrap_digest = null, bootstrap_expires_at = null;`);
  ({ tickers } = await freshSeason(c, 2));
  await c.query(`update public.config set value = 0 where key in ('TRADE_MIN_INTERVAL_MS', 'SELL_COOLDOWN_SECONDS')`);
  A = await addPlayer(c, 'tester_one');
  B = await addPlayer(c, 'tester_two');
  const o = await provision('operator'); owner = o.client; ownerSecret = o.secret; ownerFactor = o.factor;
  const m = await provision('moderator'); mod = m.client; modSecret = m.secret;
  // staff are not players: no profile, wallet or queue row
  const notPlayers = (await c.query(`select count(*)::int n from public.profiles where user_id in ($1, $2)`, [o.userId, m.userId])).rows[0].n;
  assert.equal(notPlayers, 0);
});
after(async () => {
  await c.query(`delete from xtal_private.operator_sessions;
    update xtal_private.operator_identity set user_id = null, factor_id = null, enabled = false;
    update xtal_private.moderator_identity set user_id = null, factor_id = null, enabled = false;
    update public.config set value = 0 where key = 'TRADING_HALTED'`);
  await closeAll();
});

test('roles: owner and moderator are told apart; players and anon get nothing', async () => {
  assert.equal((await rpc(owner, 'staff_overview')).role, 'owner');
  assert.equal((await rpc(mod, 'staff_overview')).role, 'moderator');
  for (const fn of ['staff_overview', 'staff_clear_banner', 'staff_market']) {
    const r = await asUser(c, A, async () => (await c.query(`select public.${fn}() r`)).rows[0].r);
    assert.deepEqual(r, { error: 'DENIED' }, `player: ${fn}`);
    await assert.rejects(asUser(c, null, () => c.query(`select public.${fn}()`)), /permission denied/, `anon: ${fn}`);
  }
  // the moderator cannot use the owner's player inspection
  assert.equal((await rpc(mod, 'operator_inspect', { p_search: '', p_offset: 0 })).error, 'OPERATOR_DENIED');
});

test('moderator: banner yes; pop-ups, market, glides, trading and balances no', async () => {
  assert.equal((await rpc(mod, 'staff_set_banner', { p_message: 'Moderator says hi', p_style: 'info', p_hours: 2 })).banner.message, 'Moderator says hi');
  for (const [fn, args] of [
    ['staff_notify', { p_title: 't', p_body: 'b', p_recipient: null }],
    ['staff_market', {}],
    ['staff_glide', { p_symbol: 'X', p_target_price: 100, p_glide_hours: 2, p_hold_hours: 0, p_announce: null }],
    ['staff_glide_stop', { p_symbol: 'X' }],
    ['staff_trading', { p_paused: true }],
    ['staff_suspend', { p_player: 'tester_one', p_suspended: true, p_note: 'x' }],
  ] as const) assert.deepEqual(await rpc(mod, fn, args), { error: 'DENIED' }, fn);
  const ov = await rpc(mod, 'staff_overview');
  assert.ok(!JSON.stringify(ov).match(/cash|holding|net_worth|glide|target/i), 'overview carries no balances or market internals');
  assert.equal((await rpc(mod, 'staff_clear_banner')).banner, null);
});

test('banner and pop-ups reach players; read pop-ups stay read; one-player pop-ups go only to that player', async () => {
  await rpc(owner, 'staff_set_banner', { p_message: 'Season ends Sunday 6 PM', p_style: 'warning', p_hours: null });
  const seen = await asUser(c, A, async () => (await c.query(`select public.player_notices() r`)).rows[0].r);
  assert.deepEqual([seen.banner.message, seen.banner.style], ['Season ends Sunday 6 PM', 'warning']);
  assert.deepEqual(await rpc(owner, 'staff_set_banner', { p_message: '   ', p_style: 'info', p_hours: null }), { error: 'INVALID' });
  assert.equal((await rpc(owner, 'staff_notify', { p_title: 'Hello all', p_body: 'Welcome to Season One.', p_recipient: null })).to, 'everyone');
  assert.equal((await rpc(owner, 'staff_notify', { p_title: 'Just you', p_body: 'Nice trading.', p_recipient: 'tester_one' })).to, 'tester_one');
  assert.deepEqual(await rpc(owner, 'staff_notify', { p_title: 'x', p_body: 'y', p_recipient: 'nobody_here' }), { error: 'NO_SUCH_PLAYER' });
  const a = await asUser(c, A, async () => (await c.query(`select public.player_notices() r`)).rows[0].r);
  const b = await asUser(c, B, async () => (await c.query(`select public.player_notices() r`)).rows[0].r);
  assert.deepEqual(a.notices.map((n: any) => n.title).sort(), ['Hello all', 'Just you']);
  assert.deepEqual(b.notices.map((n: any) => n.title), ['Hello all']);
  const ids = a.notices.map((n: any) => n.id);
  assert.equal(await asUser(c, A, async () => (await c.query(`select public.mark_notices_read($1::bigint[]) r`, [ids])).rows[0].r), 2);
  assert.deepEqual((await asUser(c, A, async () => (await c.query(`select public.player_notices() r`)).rows[0].r)).notices, []);
  // B cannot mark A's private pop-up
  const priv = (await c.query(`select id from xtal_private.notices where user_id = $1`, [A])).rows[0].id;
  assert.equal(await asUser(c, B, async () => (await c.query(`select public.mark_notices_read($1::bigint[]) r`, [[priv]])).rows[0].r), 0);
  await rpc(owner, 'staff_clear_banner');
  assert.equal((await asUser(c, A, async () => (await c.query(`select public.player_notices() r`)).rows[0].r)).banner, null);
});

test('who is online, and the trade feed: real time for the owner, five minutes late for the moderator', async () => {
  await asUser(c, A, () => c.query(`select public.get_market(null)`));
  const online = (await rpc(mod, 'staff_overview')).online.map((o: any) => o.username);
  assert.ok(online.includes('tester_one') && !online.includes('tester_two'), JSON.stringify(online));
  await asUser(c, B, () => c.query(`select public.execute_trade($1, 'buy', 1000)`, [tickers[0]]));
  const o = await rpc(owner, 'staff_trades', { p_limit: 20 });
  assert.equal(o.delayedMinutes, 0);
  assert.deepEqual(o.trades.map((t: any) => [t.username, t.side]), [['tester_two', 'buy']]);
  const m = await rpc(mod, 'staff_trades', { p_limit: 20 });
  assert.equal(m.delayedMinutes, 5);
  assert.deepEqual(m.trades, [], 'a trade made seconds ago is not in the moderator feed yet');
  assert.ok(!JSON.stringify(m).match(/cash_delta|holding|net_worth/));
});

test('market actions need a fresh code; glide with an announcement, stop, pause and resume; everything audited', async () => {
  const sym = (await c.query(`select symbol, start_price from public.tickers where id = $1`, [tickers[0]])).rows[0];
  // the code from sign-in counts as fresh for five minutes; age it to prove the check
  await c.query(`update auth.mfa_amr_claims set updated_at = now() - interval '6 minutes' where session_id in (select session_id from xtal_private.operator_sessions)`);
  assert.deepEqual(await rpc(owner, 'staff_glide', { p_symbol: sym.symbol, p_target_price: Number(sym.start_price), p_glide_hours: 24, p_hold_hours: 24, p_announce: null }), { error: 'CODE_REQUIRED' });
  await sleep(30_100 - (Date.now() % 30_000));   // a new TOTP step (codes cannot be replayed)
  const ch = await owner.auth.mfa.challenge({ factorId: ownerFactor });
  assert.equal((await owner.auth.mfa.verify({ factorId: ownerFactor, challengeId: ch.data!.id, code: totp(ownerSecret) })).error, null);
  const g = await rpc(owner, 'staff_glide', { p_symbol: sym.symbol, p_target_price: Number(sym.start_price), p_glide_hours: 24, p_hold_hours: 24,
    p_announce: `${sym.symbol} is returning to its normal price over the next 24 hours.` });
  assert.equal(g.announced, true);
  assert.equal((await rpc(owner, 'staff_market')).coins.find((x: any) => x.symbol === sym.symbol).glide.targetPrice, String(sym.start_price));
  const seen = await asUser(c, A, async () => (await c.query(`select public.player_notices() r`)).rows[0].r);
  assert.match(seen.banner.message, /returning to its normal price/);
  assert.equal((await rpc(owner, 'staff_glide_stop', { p_symbol: sym.symbol })).stopped, true);
  assert.equal((await rpc(owner, 'staff_trading', { p_paused: true })).trading_halted, true);
  assert.equal((await c.query(`select value from public.config where key = 'TRADING_HALTED'`)).rows[0].value, '1');
  assert.equal((await rpc(owner, 'staff_trading', { p_paused: false })).trading_halted, false);
  assert.deepEqual(await rpc(owner, 'staff_glide', { p_symbol: 'NOPE', p_target_price: 100, p_glide_hours: 2, p_hold_hours: 0, p_announce: null }), { error: 'NO_SUCH_COIN' });
  // suspend and restore a player: no trading while suspended, balances untouched
  const cashBefore = (await c.query(`select cash::text from public.wallets where user_id = $1`, [A])).rows[0].cash;
  assert.deepEqual(await rpc(owner, 'staff_suspend', { p_player: 'tester_one', p_suspended: true, p_note: '  ' }), { error: 'INVALID' });
  assert.deepEqual(await rpc(owner, 'staff_suspend', { p_player: 'nobody_here', p_suspended: true, p_note: 'alt' }), { error: 'NO_SUCH_PLAYER' });
  assert.equal((await rpc(owner, 'staff_suspend', { p_player: 'tester_one', p_suspended: true, p_note: 'extra account' })).suspended, true);
  await assert.rejects(asUser(c, A, () => c.query(`select public.execute_trade($1, 'buy', 1000)`, [tickers[0]])), /SUSPENDED/);
  assert.equal((await c.query(`select cash::text from public.wallets where user_id = $1`, [A])).rows[0].cash, cashBefore);
  assert.equal((await rpc(owner, 'staff_suspend', { p_player: 'tester_one', p_suspended: false, p_note: null })).suspended, false);
  assert.equal((await c.query(`select suspended_at, suspended_note from public.profiles where user_id = $1`, [A])).rows[0].suspended_note, null);
  const audit = (await c.query(`select role, action from xtal_private.operator_audit where role is not null order by id`)).rows.map((r) => `${r.role}:${r.action}`);
  for (const a of ['moderator:banner_set', 'moderator:banner_clear', 'owner:notice_sent', 'owner:glide_start', 'owner:glide_stop', 'owner:trading_pause', 'owner:trading_resume', 'owner:player_suspend', 'owner:player_unsuspend'])
    assert.ok(audit.includes(a), a);
  assert.deepEqual(await invariants(c), []);
});

test('a disabled identity or a revoked session loses access at once', async () => {
  await c.query(`update xtal_private.moderator_identity set enabled = false`);
  assert.deepEqual(await rpc(mod, 'staff_overview'), { error: 'DENIED' });
  await c.query(`update xtal_private.moderator_identity set enabled = true`);
  await c.query(`update xtal_private.operator_sessions set revoked_at = now() where user_id = (select user_id from xtal_private.operator_identity)`);
  assert.deepEqual(await rpc(owner, 'staff_overview'), { error: 'DENIED' });
  void modSecret;
});
