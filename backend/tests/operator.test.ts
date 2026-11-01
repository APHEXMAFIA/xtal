import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { connect, closeAll, local, wipe, addPlayer, freshSeason, trade } from './helpers.js';

let c: Awaited<ReturnType<typeof connect>>;
let operator: string, player: string, session: string, factor: string;
const admin = () => createClient(local().API_URL, local().SERVICE_ROLE_KEY, {auth:{persistSession:false,autoRefreshToken:false}});
async function inspect(uid: string | null, sid = session, aal = 'aal2', connection = c) {
  await connection.query('begin');
  try {
    await connection.query(`select set_config('request.jwt.claims',$1,true)`, [JSON.stringify({sub:uid,role:uid?'authenticated':'anon',session_id:sid,aal})]);
    await connection.query(`set local role ${uid?'authenticated':'anon'}`);
    const r = await connection.query(`select public.operator_inspect() as r`);
    await connection.query('commit'); return r.rows[0].r;
  } catch(e) {await connection.query('rollback');throw e;}
}
before(async()=>{
  c=await connect();
  await c.query(`delete from xtal_private.operator_sessions; update xtal_private.operator_identity set user_id=null,factor_id=null,enabled=false;`);
  const world=await freshSeason(c,2);
  player=await addPlayer(c,'fixture_player');
  await trade(c,player,world.tickers[0],'buy','1000');
  const token=randomBytes(32).toString('hex');
  await c.query(`update xtal_private.operator_identity set bootstrap_digest=encode(extensions.digest($1,'sha256'),'hex'),bootstrap_expires_at=clock_timestamp()+interval '5 minutes'`,[token]);
  const created=await admin().auth.admin.createUser({email:`${randomUUID()}@example.invalid`,password:randomBytes(30).toString('base64'),email_confirm:true,user_metadata:{xtal_operator_bootstrap:token}});
  assert.equal(created.error,null); operator=created.data.user!.id;
  session=randomUUID();factor=randomUUID();
  await c.query(`insert into auth.mfa_factors(id,user_id,factor_type,status,created_at,updated_at) values($1,$2,'totp','verified',now(),now())`,[factor,operator]);
  await c.query(`insert into auth.sessions(id,user_id,created_at,updated_at,aal,factor_id) values($1,$2,now(),now(),'aal2',$3)`,[session,operator,factor]);
  await c.query(`insert into auth.mfa_amr_claims(id,session_id,created_at,updated_at,authentication_method) values($1,$2,now(),now(),'totp')`,[randomUUID(),session]);
  await c.query(`update xtal_private.operator_identity set factor_id=$1,enabled=true`,[factor]);
});
after(async()=>{
  if(c) await c.query(`delete from xtal_private.operator_sessions; update xtal_private.operator_identity set user_id=null,factor_id=null,enabled=false,bootstrap_digest=null,bootstrap_expires_at=null;`);
  await closeAll();
});
test('operator is excluded from profile, wallet, holdings, ledger and queue; bootstrap secret removed',async()=>{
  for(const table of ['public.profiles','public.wallets','public.holdings','public.ledger','xtal_private.launch_queue']) {
    assert.equal((await c.query(`select count(*)::int as n from ${table} where user_id=$1`,[operator])).rows[0].n,0);
  }
  assert.equal((await c.query(`select (raw_app_meta_data ? 'xtal_operator_bootstrap' or raw_user_meta_data ? 'xtal_operator_bootstrap') as present from auth.users where id=$1`,[operator])).rows[0].present,false);
  await assert.rejects(c.query(`insert into public.profiles(user_id,username,display_name) values($1,'operator_bad','operator_bad')`,[operator]),/NOT_A_PLAYER/);
});
test('anonymous cannot call RPC; ordinary player, wrong session, aal1 denied',async()=>{
  await assert.rejects(inspect(null),/permission denied/);
  assert.equal((await inspect(player)).error,'OPERATOR_DENIED');
  assert.equal((await inspect(operator,randomUUID())).error,'OPERATOR_DENIED');
  assert.equal((await inspect(operator,session,'aal1')).error,'OPERATOR_DENIED');
});
test('metadata cannot grant operator authority',async()=>{
  await c.query(`update auth.users set raw_user_meta_data='{"operator":true,"aal":"aal2"}' where id=$1`,[player]);
  assert.equal((await inspect(player)).error,'OPERATOR_DENIED');
});
test('MFA operator can inspect sanitized bounded records and audit commits',async()=>{
  const result=await inspect(operator);
  assert.ok(Array.isArray(result.players));assert.equal(result.players[0].username,'fixture_player');
  assert.ok(!JSON.stringify(result).includes('@'));assert.ok(!JSON.stringify(result).includes(player));
  assert.equal(result.backup,'Not verified');
  assert.equal(result.players[0].cash,'9000');assert.equal(result.players[0].holdings.length,1);
  assert.equal(result.players[0].trades.length,1);
  assert.ok(BigInt(result.players[0].net_worth)<10000n);
  assert.ok((await c.query(`select count(*)::int as n from xtal_private.operator_audit where action='inspection' and operator_id=$1`,[operator])).rows[0].n>0);
});
test('emergency disable denies immediately',async()=>{
  await c.query(`update xtal_private.operator_identity set enabled=false`);
  assert.equal((await inspect(operator)).error,'OPERATOR_DENIED');
  await c.query(`update xtal_private.operator_identity set enabled=true`);
});
test('removed or replaced factor denies old aal2 session',async()=>{
  await c.query(`update auth.mfa_factors set status='unverified' where id=$1`,[factor]);
  assert.equal((await inspect(operator)).error,'OPERATOR_DENIED');
  await c.query(`update auth.mfa_factors set status='verified' where id=$1`,[factor]);
  await c.query(`update auth.sessions set factor_id=$1 where id=$2`,[randomUUID(),session]);
  assert.equal((await inspect(operator)).error,'OPERATOR_DENIED');
  await c.query(`update auth.sessions set factor_id=$1 where id=$2`,[factor,session]);
});
test('idle, absolute expiry and revocation cannot be revived by refresh',async()=>{
  await c.query(`update xtal_private.operator_sessions set last_seen_at=now()-interval '11 minutes' where session_id=$1`,[session]);
  assert.equal((await inspect(operator)).error,'OPERATOR_DENIED');
  await c.query(`update xtal_private.operator_sessions set last_seen_at=now(),revoked_at=now() where session_id=$1`,[session]);
  assert.equal((await inspect(operator)).error,'OPERATOR_DENIED');
  await c.query(`update xtal_private.operator_sessions set revoked_at=null where session_id=$1`,[session]);
  await c.query(`update auth.sessions set created_at=now()-interval '61 minutes' where id=$1`,[session]);
  assert.equal((await inspect(operator)).error,'OPERATOR_DENIED');
  await c.query(`update auth.sessions set created_at=now() where id=$1`,[session]);
});
test('private tables and service role cannot bypass data authorization',async()=>{
  await c.query('begin');
  await c.query('set local role authenticated');
  await assert.rejects(c.query('select * from xtal_private.operator_identity'),/permission denied/);
  await c.query('rollback');
  const r=await admin().rpc('operator_inspect');assert.ok(r.error);
});
test('rate limit is persistent and bounded, no unlimited attacker keys',async()=>{
  await c.query(`delete from xtal_private.operator_attempts where bucket='signin'`);
  for(let i=0;i<11;i++) assert.equal((await admin().rpc('server_operator_attempt',{p_kind:'signin'})).data,i<10);
  assert.equal((await admin().rpc('server_operator_attempt',{p_kind:randomUUID()})).data,false);
});
test('invalid or consumed bootstrap capability cannot create a second operator',async()=>{
  const r=await admin().auth.admin.createUser({email:`${randomUUID()}@example.invalid`,password:randomBytes(24).toString('base64'),user_metadata:{xtal_operator_bootstrap:randomBytes(32).toString('hex')}});
  assert.ok(r.error);
  assert.equal((await c.query(`select user_id from xtal_private.operator_identity`)).rows[0].user_id,operator);
});
test('parallel inspection serializes one session and records both reads',async()=>{
  const other=await connect();
  const before=(await c.query(`select count(*)::int as n from xtal_private.operator_audit where action='inspection'`)).rows[0].n;
  const results=await Promise.all([inspect(operator),inspect(operator,session,'aal2',other)]);
  assert.ok(results.every(x=>Array.isArray(x.players)));
  assert.equal((await c.query(`select count(*)::int as n from xtal_private.operator_audit where action='inspection'`)).rows[0].n,before+2);
});
test('denial audit survives the denied business result',async()=>{
  await c.query(`delete from xtal_private.operator_attempts where bucket='denied-other'`);
  const before=(await c.query(`select count(*)::int as n from xtal_private.operator_audit where action='denied'`)).rows[0].n;
  assert.equal((await inspect(player)).error,'OPERATOR_DENIED');
  assert.equal((await c.query(`select count(*)::int as n from xtal_private.operator_audit where action='denied'`)).rows[0].n,before+1);
});
test('audit failure prevents data release and rolls back the activity update',async()=>{
  await c.query(`create function xtal_private.operator_test_fail() returns trigger language plpgsql as $$begin if new.action='inspection' then raise exception 'synthetic audit failure'; end if;return new;end$$;
  create trigger operator_test_fail before insert on xtal_private.operator_audit for each row execute function xtal_private.operator_test_fail()`);
  const before=(await c.query(`select reads_count from xtal_private.operator_sessions where session_id=$1`,[session])).rows[0].reads_count;
  try { await assert.rejects(inspect(operator),/synthetic audit failure/); }
  finally {await c.query(`drop trigger operator_test_fail on xtal_private.operator_audit;drop function xtal_private.operator_test_fail()`);}
  assert.equal((await c.query(`select reads_count from xtal_private.operator_sessions where session_id=$1`,[session])).rows[0].reads_count,before);
});
test('deleting Auth session denies an unexpired copied JWT',async()=>{
  await c.query(`delete from auth.sessions where id=$1`,[session]);
  assert.equal((await inspect(operator)).error,'OPERATOR_DENIED');
});
