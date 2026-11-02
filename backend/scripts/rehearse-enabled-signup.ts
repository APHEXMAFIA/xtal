// Explicit diagnostic fixture: requires this named disposable stack with public signup ON and confirmations ON.
// Run only for comparison, then restore its local config. Never runs against hosted Auth.
import {after,test} from 'node:test';
import assert from 'node:assert/strict';
import {createClient} from '@supabase/supabase-js';
import {writeFileSync} from 'node:fs';
import {connect,closeAll,freshSeason,addCode,local} from '../tests/helpers.ts';
after(closeAll);
test('production-like public signup still requires invite but bypasses app join path and strands unconfirmed identity',async()=>{
 const c=await connect();await freshSeason(c,4);await c.query(`update public.config set value=5000 where key='START_BALANCE'`);
 const s=local();assert.equal(s.API_URL,'http://127.0.0.1:58821');
 const api=createClient(s.API_URL,s.ANON_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
 const settings=await (await fetch(s.API_URL+'/auth/v1/settings',{headers:{apikey:s.ANON_KEY}})).json();
 assert.equal(settings.disable_signup,false);assert.equal(settings.mailer_autoconfirm,false);
 const denied=await api.auth.signUp({email:'audit_no_invite@xtal.local',password:'synthetic-audit-password-only',options:{data:{username:'audit_no_invite'}}});
 assert.ok(denied.error);assert.equal((await c.query(`select count(*)::int n from public.profiles`)).rows[0].n,0);
 const code=await addCode(c);
 const direct=await api.auth.signUp({email:'audit_provider@xtal.local',password:'synthetic-audit-password-only',options:{data:{username:'audit_provider',invite_code:code}}});
 assert.equal(direct.error,null);assert.ok(direct.data.user);assert.equal(direct.data.session,null);
 const record=(await c.query(`select u.email_confirmed_at is null as unconfirmed,p.user_id is not null as profile,w.cash::text as cash,i.used_by=u.id as invite_used from auth.users u join public.profiles p on p.user_id=u.id join public.wallets w on w.user_id=u.id join public.invite_codes i on i.used_by=u.id where u.id=$1`,[direct.data.user!.id])).rows[0];
 assert.deepEqual(record,{unconfirmed:true,profile:true,cash:'5000',invite_used:true});
 assert.equal((await c.query(`select count(*)::int n from xtal_private.join_attempts`)).rows[0].n,0);
 assert.ok((await api.auth.signInWithPassword({email:'audit_provider@xtal.local',password:'synthetic-audit-password-only'})).error);
 const origin='http://127.0.0.1:3482';
 const app=await fetch(origin+'/api/xtal/join',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({username:'audit_appjoin',password:'synthetic-audit-password-only',code:await addCode(c)})});
 assert.equal(app.status,200);assert.equal((await app.json()).signedIn,true);
 writeFileSync('/tmp/xtal-remediation-browser-evidence/public-signup-enabled.json',JSON.stringify({uninvitedDenied:true,directConsumesInvite:true,directUnconfirmed:true,directBypassesAppLimiter:true,normalAppJoinWorks:true,configuration:'isolated Auth signup enabled + email confirmations required, matching observed production'},null,2),{mode:0o600});
});
