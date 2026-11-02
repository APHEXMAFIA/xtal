// Disposable loopback only: proposed hosted disable_signup=true must not break the app's admin join.
import {after,test} from 'node:test';
import assert from 'node:assert/strict';
import {createClient} from '@supabase/supabase-js';
import {connect,closeAll,freshSeason,addCode,local,invariants} from './helpers.ts';
after(closeAll);
const APP=process.env.XTAL_APP_URL??'';
if(APP&&!/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(APP)) throw Error('loopback app required');
test('disabled provider signup preserves invites and atomic app join; original password signs in',{skip:!APP},async()=>{
 const c=await connect();await freshSeason(c,4);
 const s=local();const api=createClient(s.API_URL,s.ANON_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
 const settings=await(await fetch(s.API_URL+'/auth/v1/settings',{headers:{apikey:s.ANON_KEY}})).json();
 assert.equal(settings.disable_signup,true);
 const code=await addCode(c), password='synthetic-policy-password-1';
 for(const withInvite of [false,true]) {
  const direct=await api.auth.signUp({email:`policy_direct_${withInvite}@xtal.local`,password,options:{data:{username:`policy_direct_${withInvite}`,...(withInvite?{invite_code:code}:{})}}});
  assert.ok(direct.error);assert.equal((await c.query('select count(*)::int n from auth.users')).rows[0].n,0);
  assert.equal((await c.query('select used_by from public.invite_codes where code=$1',[code])).rows[0].used_by,null);
 }
 const post=async(body:unknown)=>fetch(APP+'/api/xtal/join',{method:'POST',headers:{origin:APP,'content-type':'application/json'},body:JSON.stringify(body)});
 const invalid=await post({username:'policy_app',password:'x',code});assert.equal(invalid.status,400);
 assert.equal((await c.query('select used_by from public.invite_codes where code=$1',[code])).rows[0].used_by,null);
 const responses=await Promise.all(['policy_app','policy_other'].map(username=>post({username,password,code})));
 assert.equal(responses.filter(r=>r.status===200).length,1,'one invite creates exactly one account');
 const winner=await responses.find(r=>r.status===200)!.json();assert.equal(winner.signedIn,true);
 assert.equal((await c.query('select count(*)::int n from auth.users')).rows[0].n,1);
 assert.equal((await c.query('select count(*)::int n from public.profiles')).rows[0].n,1);
 const signIn=await fetch(APP+'/api/xtal/sign-in',{method:'POST',headers:{origin:APP,'content-type':'application/json'},body:JSON.stringify({username:winner.username,password})});
 assert.equal(signIn.status,200);
 assert.ok(signIn.headers.getSetCookie().some(v=>/HttpOnly/i.test(v)));
 assert.deepEqual(await invariants(c),[]);
});
