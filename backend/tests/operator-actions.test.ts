import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';

async function openClient() {
  const raw = process.env.XTAL_OPERATOR_TEST_DB;
  if (raw) {
    const host = new URL(raw).hostname;
    if (host !== '127.0.0.1' && host !== 'localhost') throw new Error(`Refusing non-local database host ${host}`);
    const client = new pg.Client({ connectionString: raw });
    await client.connect();
    return client;
  }
  const { connect } = await import('./helpers.js');
  return connect();
}

let c: pg.Client;
let operator = '';
let player = '';
let other = '';
let session = '';
let factor = '';
let season = '';
const reason = 'owner correction for the test';

async function call(uid: string | null, role: 'authenticated' | 'anon' | 'service_role', sql: string, args: unknown[] = [], sid = session, aal = 'aal2') {
  await c.query('begin');
  try {
    if (uid) await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: uid, role, session_id: sid, aal })]);
    await c.query(`set local role ${role}`);
    const result = await c.query(sql, args);
    await c.query('commit');
    return result;
  } catch (error) {
    await c.query('rollback');
    throw error;
  }
}
const prepare = (uid: string | null, action: string, payload: unknown, why = reason) =>
  call(uid, uid ? 'authenticated' : 'anon', `select public.operator_prepare($1,$2,$3) as r`, [action, payload, why]).then((r) => r.rows[0].r);
const commit = (uid: string, action: string, payload: unknown, id: string, why = reason) =>
  call(uid, 'authenticated', `select public.operator_commit($1::uuid,$2,$3,$4) as r`, [id, action, payload, why]).then((r) => r.rows[0].r);
async function apply(action: string, payload: unknown) {
  const prepared = await prepare(operator, action, payload);
  assert.equal(prepared.error, undefined, JSON.stringify(prepared));
  const committed = await commit(operator, action, prepared.payload, prepared.operation_id);
  assert.equal(committed.error, undefined, JSON.stringify(committed));
  return { prepared, committed };
}

async function erase(ids: string[]) {
  const clean = ids.filter((id) => /^[0-9a-f-]{36}$/i.test(id));
  if (!clean.length) return;
  await c.query(`alter table public.ledger disable trigger user`);
  await c.query(`delete from public.ledger where user_id = any($1::uuid[])`, [clean]);
  await c.query(`alter table public.ledger enable trigger user`);
  await c.query(`delete from public.wallets where user_id = any($1::uuid[])`, [clean]);
  await c.query(`delete from public.holdings where user_id = any($1::uuid[])`, [clean]);
  await c.query(`delete from xtal_private.launch_queue where user_id = any($1::uuid[])`, [clean]);
  await c.query(`delete from public.invite_codes where used_by = any($1::uuid[]) or batch in ('actiontest','ownerbatch')`, [clean]);
  await c.query(`delete from public.profiles where user_id = any($1::uuid[])`, [clean]);
  await c.query(`delete from xtal_private.operator_sessions where user_id = any($1::uuid[])`, [clean]);
  await c.query(`delete from xtal_private.operator_intents where operator_id = any($1::uuid[])`, [clean]);
  await c.query(`update xtal_private.operator_identity set user_id=null, factor_id=null, enabled=false, bootstrap_digest=null, bootstrap_expires_at=null where user_id = any($1::uuid[])`, [clean]);
  await c.query(`delete from auth.users where id = any($1::uuid[])`, [clean]);
}

before(async () => {
  c = await openClient();
  await c.query(`set statement_timeout = '20s'`);
  const stale = await c.query(`select id::text from auth.users where email = any($1)`, [['from_player@xtal.local', 'to_player@xtal.local']]);
  await erase(stale.rows.map((row) => row.id));
  await c.query(`delete from xtal_private.operator_sessions; delete from xtal_private.operator_intents; update xtal_private.operator_identity set user_id=null, factor_id=null, enabled=false, bootstrap_digest=null, bootstrap_expires_at=null`);
  const open = await c.query(`select id from public.seasons where status='open'`);
  season = open.rows[0]?.id ?? (await c.query(`insert into public.seasons(starts_at, ends_at, status) values (now() - interval '1 hour', now() + interval '7 days', 'open') returning id`)).rows[0].id;
  operator = randomUUID(); factor = randomUUID(); session = randomUUID();
  await c.query('begin');
  await c.query(`update xtal_private.operator_identity set user_id=$1 where singleton`, [operator]);
  await c.query(`insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data, created_at, updated_at) values ($1,'00000000-0000-0000-0000-000000000000','authenticated','authenticated',$2,'{}'::jsonb,now(),now())`, [operator, `${randomUUID()}@example.invalid`]);
  await c.query('commit');
  await c.query(`insert into auth.mfa_factors(id,user_id,factor_type,status,created_at,updated_at) values($1,$2,'totp','verified',now(),now())`, [factor, operator]);
  await c.query(`insert into auth.sessions(id,user_id,created_at,updated_at,aal,factor_id) values($1,$2,now(),now(),'aal2',$3)`, [session, operator, factor]);
  await c.query(`insert into auth.mfa_amr_claims(id,session_id,created_at,updated_at,authentication_method) values($1,$2,now(),now(),'totp')`, [randomUUID(), session]);
  await c.query(`update xtal_private.operator_identity set factor_id=$1, enabled=true`, [factor]);
  player = await addPlayer('from_player');
  other = await addPlayer('to_player');
});

async function addPlayer(username: string) {
  const code = username === 'from_player' ? 'ABCDEFGH' : 'JKLMNPQR';
  await c.query(`insert into public.invite_codes(code, batch) values($1,'actiontest') on conflict do nothing`, [code]);
  const id = randomUUID();
  await c.query(`insert into auth.users (id, instance_id, aud, role, email, raw_user_meta_data, created_at, updated_at) values ($1,'00000000-0000-0000-0000-000000000000','authenticated','authenticated',$2,$3,now(),now())`, [id, `${username}@xtal.local`, JSON.stringify({ username, invite_code: code })]);
  return id;
}

after(async () => {
  if (!c) return;
  await erase([player, other, operator]);
  if (/^[0-9a-f-]{36}$/i.test(operator)) {
    await c.query(`delete from xtal_private.operator_audit where operator_id=$1 or operator_id is null and action in ('pause_trading','resume_trading','adjust_balance','denied')`, [operator]);
  }
  await c.end();
});

test('non-operators are refused and cannot write the economy tables', async () => {
  await c.query(`delete from xtal_private.operator_attempts where bucket='denied-action'`);
  const halted = (await c.query(`select value from public.config where key='TRADING_HALTED'`)).rows[0].value;
  const before = (await c.query(`select count(*)::int n from xtal_private.operator_audit where action='pause_trading' and outcome='denied'`)).rows[0].n;
  assert.equal((await prepare(player, 'pause_trading', {})).error, 'OPERATOR_DENIED');
  assert.equal((await c.query(`select value from public.config where key='TRADING_HALTED'`)).rows[0].value, halted);
  assert.equal((await c.query(`select count(*)::int n from xtal_private.operator_audit where action='pause_trading' and outcome='denied'`)).rows[0].n, before + 1);
  await assert.rejects(call(null, 'anon', `select public.operator_prepare('pause_trading','{}'::jsonb,'owner correction')`), /permission denied/);
  await assert.rejects(call(operator, 'service_role', `select public.operator_prepare('pause_trading','{}'::jsonb,'owner correction')`), /permission denied/);
  await assert.rejects(call(player, 'authenticated', `update public.config set value=1 where key='TRADING_HALTED'`), /permission denied/);
  await assert.rejects(call(player, 'authenticated', `update public.wallets set cash=cash+1 where user_id=$1`, [player]), /permission denied/);
});

test('pause is audited only after confirmation and resume refuses a broken invariant', async () => {
  const prepared = await prepare(operator, 'pause_trading', {});
  assert.equal((await c.query(`select value from public.config where key='TRADING_HALTED'`)).rows[0].value, '0');
  assert.equal((await commit(operator, 'pause_trading', prepared.payload, prepared.operation_id)).trading, 'halted');
  assert.equal((await c.query(`select value from public.config where key='TRADING_HALTED'`)).rows[0].value, '1');
  assert.ok((await c.query(`select count(*)::int n from xtal_private.operator_audit where action='pause_trading' and outcome='prepared' and operator_id=$1`, [operator])).rows[0].n > 0);
  assert.ok((await c.query(`select count(*)::int n from xtal_private.operator_audit where action='pause_trading' and outcome='success' and detail->>'reason'=$1`, [reason])).rows[0].n > 0);
  await c.query(`update public.wallets set cash=cash+1 where user_id=$1`, [player]);
  const blocked = await prepare(operator, 'resume_trading', {});
  assert.equal(blocked.error, 'INVARIANTS_BLOCK');
  assert.ok(blocked.checks.includes('wallet_vs_ledger'));
  assert.equal((await c.query(`select value from public.config where key='TRADING_HALTED'`)).rows[0].value, '1');
  assert.ok((await c.query(`select count(*)::int n from xtal_private.operator_audit where action='resume_trading' and outcome='refused'`)).rows[0].n > 0);
  await c.query(`update public.wallets set cash=cash-1 where user_id=$1`, [player]);
  const resumed = await apply('resume_trading', {});
  assert.equal(resumed.committed.trading, 'enabled');
  assert.equal((await c.query(`select value from public.config where key='TRADING_HALTED'`)).rows[0].value, '0');
  assert.deepEqual(await c.query(`select xtal_private.check_invariants() v`).then((r) => r.rows[0].v), []);
});

test('a cash adjustment is a paired ledger transfer and a mismatched confirmation does nothing', async () => {
  const before = (await c.query(`select coalesce(sum(cash),0)::text cash from public.wallets`)).rows[0].cash;
  const prepared = await prepare(operator, 'adjust_balance', { from: 'from_player', to: 'to_player', amount: '1000' });
  assert.equal((await c.query(`select cash::text from public.wallets where user_id=$1`, [player])).rows[0].cash, (await c.query(`select start_cash::text cash from public.wallets where user_id=$1`, [player])).rows[0].cash);
  const tampered = { ...prepared.payload, amount: '1001' };
  assert.equal((await commit(operator, 'adjust_balance', tampered, prepared.operation_id)).error, 'MISMATCH');
  const committed = await commit(operator, 'adjust_balance', prepared.payload, prepared.operation_id);
  assert.equal(committed.replayed, false);
  const replayed = await commit(operator, 'adjust_balance', prepared.payload, prepared.operation_id);
  assert.equal(replayed.replayed, true);
  const fromCash = (await c.query(`select cash::text from public.wallets where user_id=$1`, [player])).rows[0].cash;
  const toCash = (await c.query(`select cash::text from public.wallets where user_id=$1`, [other])).rows[0].cash;
  const start = (await c.query(`select start_cash::text from public.wallets where user_id=$1`, [player])).rows[0].start_cash;
  assert.equal(fromCash, String(BigInt(start) - 1000n));
  assert.equal(toCash, String(BigInt(start) + 1000n));
  assert.equal((await c.query(`select coalesce(sum(cash),0)::text cash from public.wallets`)).rows[0].cash, before);
  const pair = await c.query(`select count(*)::int n, coalesce(sum(cash_delta),0)::text net from public.ledger where type='transfer'`);
  assert.equal(pair.rows[0].n, 2);
  assert.equal(pair.rows[0].net, '0');
  assert.deepEqual((await c.query(`select xtal_private.check_invariants() v`)).rows[0].v, []);
  const audit = (await c.query(`select detail::text detail from xtal_private.operator_audit where action='adjust_balance' and outcome='success'`)).rows[0].detail;
  assert.match(audit, /owner correction/);
  await c.query('begin');
  await c.query(`insert into public.ledger(season_id,user_id,type,cash_delta,coin_delta,fee,pool_cash_delta,pool_coin_delta,transfer_id) values($1,$2,'transfer',5,0,0,0,0,$3)`, [season, player, randomUUID()]);
  const broken = (await c.query(`select xtal_private.check_invariants() v`)).rows[0].v;
  assert.ok(broken.some((item: { check: string }) => item.check === 'transfer_pair'));
  await c.query('rollback');
});

test('a transfer that would break the invariant rolls back and is audited', async () => {
  const cash = (await c.query(`select cash::text from public.wallets where user_id=$1`, [player])).rows[0].cash;
  await c.query(`create function xtal_private.operator_test_break() returns trigger language plpgsql as $$begin update public.wallets set cash=cash+1 where user_id=new.user_id; return new; end$$`);
  await c.query(`create trigger operator_test_break after insert on public.ledger for each row when (new.type='transfer') execute function xtal_private.operator_test_break()`);
  try {
    const prepared = await prepare(operator, 'adjust_balance', { from: 'to_player', to: 'from_player', amount: '100' });
    const result = await commit(operator, 'adjust_balance', prepared.payload, prepared.operation_id);
    assert.equal(result.error, 'INVARIANTS_BLOCK');
  } finally {
    await c.query(`drop trigger if exists operator_test_break on public.ledger; drop function if exists xtal_private.operator_test_break()`);
  }
  assert.equal((await c.query(`select cash::text from public.wallets where user_id=$1`, [player])).rows[0].cash, cash);
  assert.deepEqual((await c.query(`select xtal_private.check_invariants() v`)).rows[0].v, []);
  assert.ok((await c.query(`select count(*)::int n from xtal_private.operator_audit where action='adjust_balance' and outcome='refused'`)).rows[0].n > 0);
});

test('suspension, invites, and alerts are confirmed and audited', async () => {
  await apply('suspend_player', { username: 'from_player' });
  assert.equal((await c.query(`select suspended_at is not null as s from public.profiles where user_id=$1`, [player])).rows[0].s, true);
  await apply('unsuspend_player', { username: 'from_player' });
  assert.equal((await c.query(`select suspended_at is null as s from public.profiles where user_id=$1`, [player])).rows[0].s, true);
  const generated = await apply('generate_invites', { batch: 'ownerbatch', count: 2 });
  assert.equal(generated.committed.codes.length, 2);
  for (const code of generated.committed.codes) assert.match(code, /^[A-HJ-NP-Z2-9]{8}$/);
  const audit = (await c.query(`select string_agg(detail::text, ' ') detail from xtal_private.operator_audit where action='generate_invites'`)).rows[0].detail;
  for (const code of generated.committed.codes) assert.equal(audit.includes(code), false);
  await apply('revoke_invite', { code: generated.committed.codes[0] });
  assert.equal((await c.query(`select revoked_at is not null as s from public.invite_codes where code=$1`, [generated.committed.codes[0]])).rows[0].s, true);
  const revokeAudit = (await c.query(`select detail::text detail from xtal_private.operator_audit where action='revoke_invite' and outcome='success'`)).rows[0].detail;
  assert.equal(revokeAudit.includes(generated.committed.codes[0]), false);
  const alert = (await c.query(`insert into xtal_private.admin_alerts(kind, detail) values('job_failed', jsonb_build_object('job','invariants','message','synthetic')) returning id::text`)).rows[0].id;
  await apply('acknowledge_alert', { id: alert });
  assert.equal((await c.query(`select acknowledged_at is not null as s from xtal_private.admin_alerts where id=$1`, [alert])).rows[0].s, true);
  assert.equal((await prepare(operator, 'acknowledge_alert', { id: alert })).error, 'ALREADY_ACKNOWLEDGED');
});
