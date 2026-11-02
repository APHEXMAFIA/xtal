// Controlled causal test requiring the installed 36-migration schema on the named disposable stack.
// Its guard anchor deliberately rejects corrected schemas. Never targets hosted Auth.
import assert from 'node:assert/strict';
import {createClient} from '@supabase/supabase-js';
import {connect,closeAll,freshSeason,local,addCode} from '../tests/helpers.ts';
const s=local();assert.equal(s.PROJECT_ID,'xtal-monday-auth');
const c=await connect();await freshSeason(c,4);
const original=(await c.query(`select pg_get_functiondef('xtal_private.on_auth_user_created()'::regprocedure) d`)).rows[0].d;
const anchor="  if new.email_confirmed_at is null then raise exception 'JOIN_REJECTED' using errcode = 'XT403'; end if;\n";
assert.equal(original.split(anchor).length,2);
const admin=createClient(s.API_URL,s.SERVICE_ROLE_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
const code=await addCode(c),password='synthetic-causal-password-1';
const request={email:'causal_app@xtal.local',password,email_confirm:true,user_metadata:{username:'causal_app',invite_code:code}};
try {
 const before=await admin.auth.admin.createUser(request);assert.ok(before.error);assert.equal(before.error.status,500);
 assert.equal((await c.query('select used_by from public.invite_codes where code=$1',[code])).rows[0].used_by,null);
 await c.query(original.replace(anchor,''));
 const after=await admin.auth.admin.createUser(request);assert.equal(after.error,null);assert.ok(after.data.user?.email_confirmed_at);
 const player=createClient(s.API_URL,s.ANON_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
 assert.equal((await player.auth.signInWithPassword({email:request.email,password})).error,null);
 console.log('CAUSAL REPRODUCTION: only removing the insert-time confirmed-email guard changes valid Auth-admin provisioning from 500/no-consumption to success/confirmed/sign-in.');
} finally {await c.query(original);await closeAll();}
