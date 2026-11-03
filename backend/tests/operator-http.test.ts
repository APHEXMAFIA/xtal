// Isolated real Auth + actual Next routes + Chrome. Never runs against a hosted target.
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { spawn, type ChildProcess } from 'node:child_process';
import { createClient } from '@supabase/supabase-js';
import { chromium, type Browser } from '@playwright/test';
import { connect, closeAll, local, freshSeason, addCode, admit } from './helpers.js';
const origin='http://127.0.0.1:3472';
let c:Awaited<ReturnType<typeof connect>>, server:ChildProcess, browser:Browser;
let operator:string, factor:string, secret:string;
const password=randomBytes(24).toString('base64');
const email=`${randomUUID()}@example.invalid`;
function totp(encoded:string) {
  const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';let bits='';
  for(const x of encoded.replace(/=/g,''))bits+=alphabet.indexOf(x.toUpperCase()).toString(2).padStart(5,'0');
  const bytes=Buffer.from(bits.match(/.{8}/g)!.map(x=>parseInt(x,2)));
  const counter=Buffer.alloc(8);counter.writeBigUInt64BE(BigInt(Math.floor(Date.now()/30_000)));
  const digest=createHmac('sha1',bytes).update(counter).digest(), offset=digest[19]&15;
  return String((digest.readUInt32BE(offset)&0x7fffffff)%1_000_000).padStart(6,'0');
}
before(async()=>{
  c=await connect();
  await c.query(`delete from xtal_private.operator_sessions; update xtal_private.operator_identity set user_id=null,factor_id=null,enabled=false; delete from xtal_private.operator_attempts`);
  await freshSeason(c,2);
  const s=local(), admin=createClient(s.API_URL,s.SERVICE_ROLE_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
  const invited=await admin.auth.admin.createUser({email:'http_fixture@xtal.local',password,email_confirm:true,user_metadata:{username:'http_fixture',invite_code:await addCode(c)}});
  assert.equal(invited.error,null);await admit(c,invited.data.user!.id);
  const token=randomBytes(32).toString('hex');
  await c.query(`update xtal_private.operator_identity set bootstrap_digest=encode(extensions.digest($1,'sha256'),'hex'),bootstrap_expires_at=now()+interval '5 minutes'`,[token]);
  const created=await admin.auth.admin.createUser({email,password,email_confirm:true,user_metadata:{xtal_operator_bootstrap:token}});
  assert.equal(created.error,null);operator=created.data.user!.id;
  const auth=createClient(s.API_URL,s.ANON_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
  assert.equal((await auth.auth.signInWithPassword({email,password})).error,null);
  const enrolled=await auth.auth.mfa.enroll({factorType:'totp',friendlyName:'synthetic'});
  assert.equal(enrolled.error,null);factor=enrolled.data!.id;secret=enrolled.data!.totp.secret;
  const challenge=await auth.auth.mfa.challenge({factorId:factor});assert.equal(challenge.error,null);
  assert.equal((await auth.auth.mfa.verify({factorId:factor,challengeId:challenge.data!.id,code:totp(secret)})).error,null);
  await c.query(`update xtal_private.operator_identity set factor_id=$1,enabled=true`,[factor]);
  assert.ok(Array.isArray((await auth.rpc('operator_inspect')).data.players));
  // A real unexpired AAL2 JWT stops working immediately after its session is revoked.
  const old=(await auth.auth.getSession()).data.session!;
  await auth.auth.signOut({scope:'local'});
  const copied=createClient(s.API_URL,s.ANON_KEY,{global:{headers:{Authorization:`Bearer ${old.access_token}`}},auth:{persistSession:false}});
  assert.equal((await copied.rpc('operator_inspect')).data.error,'OPERATOR_DENIED');
  server=spawn(process.execPath,['node_modules/next/dist/bin/next','start','-p','3472','--hostname','127.0.0.1'],{
    cwd:new URL('../..',import.meta.url).pathname,
    env:{...process.env,NEXT_PUBLIC_SUPABASE_URL:s.API_URL,NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:s.ANON_KEY,SUPABASE_SECRET_KEY:s.SERVICE_ROLE_KEY,
      JOIN_IP_HMAC_SECRET:'synthetic-operator-browser-test',XTAL_OPERATOR_ENABLED:'true',XTAL_OPERATOR_ORIGIN:origin,XTAL_OPERATOR_LOGIN:email},stdio:'ignore'});
  let ready=false;
  for(let i=0;i<100;i++){try{if((await fetch(origin+'/operator')).status===200){ready=true;break;}}catch{}await new Promise(r=>setTimeout(r,100));}
  assert.ok(ready,'isolated Next server starts');
  browser=await chromium.launch({channel:'chrome',headless:true});
  // Supabase prevents a TOTP replay within its step: use the next genuine code.
  await new Promise(r=>setTimeout(r,30_100-Date.now()%30_000));
});
after(async()=>{
  await browser?.close();server?.kill('SIGTERM');
  if(c)await c.query(`delete from xtal_private.operator_sessions; update xtal_private.operator_identity set user_id=null,factor_id=null,enabled=false,bootstrap_digest=null,bootstrap_expires_at=null;`);
  await closeAll();
});
test('real password + TOTP + private cookies + read-only panel + revocation',async()=>{
  const context=await browser.newContext({viewport:{width:390,height:844}}),page=await context.newPage();
  const html=await page.goto(origin+'/operator');assert.match(html!.headers()['cache-control'],/no-store/);
  assert.equal((await page.request.post(origin+'/api/xtal/sign-in',{headers:{origin},data:{username:'http_fixture',password}})).status(),200);
  const playerCookies=(await context.cookies()).filter(x=>x.name.startsWith('sb-'));
  assert.ok(playerCookies.length>0);
  assert.equal((await page.request.get(origin+'/api/xtal/snapshot')).status(),200);
  assert.equal((await page.request.post(origin+'/api/operator/inspect',{headers:{origin},data:{}})).status(),403);
  assert.equal((await page.request.post(origin+'/api/operator/sign-in',{headers:{origin:'https://untrusted.invalid'},data:{password}})).status(),403);
  await page.getByLabel('Operator password',{exact:true}).fill(password);
  await page.getByRole('button',{name:'Continue',exact:true}).click();
  await page.getByLabel('Authenticator code',{exact:true}).waitFor();
  assert.equal((await page.request.post(origin+'/api/operator/inspect',{headers:{origin},data:{}})).status(),403);
  await page.getByLabel('Authenticator code',{exact:true}).fill(totp(secret));
  await page.getByRole('button',{name:'Verify',exact:true}).click();
  await page.getByRole('heading',{name:'Operations',exact:true}).waitFor();
  await page.getByRole('button',{name:'Players',exact:true}).click();
  await page.getByRole('button',{name:'http_fixture',exact:true}).click();
  await page.getByRole('heading',{name:'http_fixture',exact:true}).waitFor();
  const cookies=await context.cookies();
  for(const playerCookie of playerCookies)assert.equal(cookies.find(x=>x.name===playerCookie.name)?.value,playerCookie.value);
  assert.equal((await page.request.get(origin+'/api/xtal/snapshot')).status(),200);assert.ok(cookies.some(x=>x.name.startsWith('xtal-operator-auth')));
  assert.ok(cookies.filter(x=>x.name.startsWith('xtal-operator-auth')).every(x=>x.httpOnly && x.sameSite==='Strict'));
  for(const width of [390,768,1440]){
    await page.setViewportSize({width,height:900});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  }
  const result=await page.request.post(origin+'/api/operator/inspect',{headers:{origin},data:{}});
  assert.equal(result.status(),200);assert.match(result.headers()['cache-control'],/no-store/);
  await c.query(`update xtal_private.operator_identity set enabled=false`);
  await page.getByRole('button',{name:'Refresh',exact:true}).click();
  await page.getByRole('heading',{name:'Operator access',exact:true}).waitFor();
  assert.equal(await page.getByText('http_fixture',{exact:true}).count(),0);
  await context.close();
});
test('default-disabled production build rejects operator UI/API and forged flags',async()=>{
  await new Promise<void>(resolve=>{server.once('exit',()=>resolve());server.kill('SIGTERM');});
  server=spawn(process.execPath,['node_modules/next/dist/bin/next','start','-p','3472','--hostname','127.0.0.1'],{
    // Same database settings as above: without them the site-pause boundary answers first and hides the 404.
    cwd:new URL('../..',import.meta.url).pathname,env:{...process.env,NEXT_PUBLIC_SUPABASE_URL:local().API_URL,NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY:local().ANON_KEY,
      SUPABASE_SECRET_KEY:local().SERVICE_ROLE_KEY,XTAL_OPERATOR_ENABLED:'false'},stdio:'ignore'});
  let response:Response|undefined;
  for(let i=0;i<100;i++){try{response=await fetch(origin+'/operator?preview=1&operator=true',{headers:{'x-admin':'true',cookie:'operator=true;aal=2'}});break;}catch{}await new Promise(r=>setTimeout(r,100));}
  assert.equal(response?.status,404);assert.match(response!.headers.get('cache-control')!,/no-store/);
  const api=await fetch(origin+'/api/operator/inspect',{method:'POST',headers:{origin,'content-type':'application/json','x-admin':'true'},body:'{}'});
  assert.equal(api.status,404);assert.match(api.headers.get('cache-control')!,/no-store/);
});
