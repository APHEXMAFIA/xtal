// Corrected-policy rehearsal: this named disposable stack only; public signup OFF, confirmations ON.
// No hosted operations. Tests the paired setting and trigger correction through real Auth/API paths.
import {after,test} from 'node:test';
import assert from 'node:assert/strict';
import {createClient} from '@supabase/supabase-js';
import {mkdirSync,chmodSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {connect,closeAll,freshSeason,addCode,local} from '../tests/helpers.ts';
after(closeAll);
test('paired correction rejects direct provider signup and provisions application joins atomically',async()=>{
 const c=await connect();await freshSeason(c,4);await c.query(`update public.config set value=5000 where key='START_BALANCE'`);
 const s=local();assert.equal(s.API_URL,'http://127.0.0.1:58821');
 const api=createClient(s.API_URL,s.ANON_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
 const settings=await (await fetch(s.API_URL+'/auth/v1/settings',{headers:{apikey:s.ANON_KEY}})).json();
 assert.equal(settings.disable_signup,true);assert.equal(settings.mailer_autoconfirm,false);
 const denied=await api.auth.signUp({email:'audit_no_invite@xtal.local',password:'synthetic-audit-password-only',options:{data:{username:'audit_no_invite'}}});
 assert.ok(denied.error);assert.equal((await c.query(`select count(*)::int n from public.profiles`)).rows[0].n,0);
 const code=await addCode(c);
 const direct=await api.auth.signUp({email:'audit_provider@xtal.local',password:'synthetic-audit-password-only',options:{data:{username:'audit_provider',invite_code:code,email_confirmed_at:new Date().toISOString(),email_confirm:true}}});
 assert.ok(direct.error,'provider signup is disabled, including with spoofed metadata');
 assert.equal((await c.query(`select count(*)::int n from auth.users`)).rows[0].n,0);
 assert.equal((await c.query(`select used_by from public.invite_codes where code=$1`,[code])).rows[0].used_by,null);
 assert.equal((await c.query(`select count(*)::int n from public.profiles`)).rows[0].n,0);
 const origin='http://127.0.0.1:3482';
 const app=await fetch(origin+'/api/xtal/join',{method:'POST',headers:{origin,'content-type':'application/json'},body:JSON.stringify({username:'audit_appjoin',password:'synthetic-audit-password-only',code:await addCode(c)})});
 assert.equal(app.status,200);assert.equal((await app.json()).signedIn,true);
 const evidenceDir=join(tmpdir(),'xtal-remediation-browser-evidence');
 mkdirSync(evidenceDir,{recursive:true,mode:0o700});chmodSync(evidenceDir,0o700);
 writeFileSync(join(evidenceDir,'corrected-signup-policy.json'),JSON.stringify({uninvitedDenied:true,directConsumesInvite:false,directUnconfirmed:false,directBypassesAppLimiter:false,normalAppJoinWorks:true,configuration:'isolated corrected candidate: provider signup disabled + email confirmations required; NOT production setting'},null,2),{mode:0o600});
});
