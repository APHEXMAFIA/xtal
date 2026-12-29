import { cookies } from 'next/headers';
import { createServerClient } from '@supabase/ssr';
import { createClient } from '@supabase/supabase-js';
import { env } from './env';
import { fail, ok, readJson } from './http';

export const operatorEnabled = () => process.env.XTAL_OPERATOR_ENABLED === 'true';
const operatorFetch: typeof fetch = (input, init) => fetch(input, {...init,
  signal: init?.signal ? AbortSignal.any([init.signal,AbortSignal.timeout(8_000)]) : AbortSignal.timeout(8_000),
});
// Separate cookie namespace preserves the ordinary player session. Tokens never
// enter React props, localStorage, response JSON, or browser-readable cookies.
export async function operatorClient() {
  const store = await cookies();
  return createServerClient(env.supabaseUrl(), env.supabasePublishableKey(), {
    cookieOptions: { name: 'xtal-operator-auth' },
    global: {fetch:operatorFetch},
    cookies: {
      getAll: () => store.getAll(),
      setAll: (list) => { for (const {name,value,options} of list) store.set(name,value,{
        ...options,httpOnly:true,secure:process.env.NODE_ENV==='production',sameSite:'strict',path:'/',
      }); },
    },
  });
}
// Exact origin (including scheme) compared against deployment configuration,
// never against attacker-controlled forwarded-host headers.
export function operatorOrigin(request: Request): boolean {
  const origin = process.env.XTAL_OPERATOR_ORIGIN;
  if (!origin) return false;
  try {
    const expected = new URL(origin);
    return expected.origin === origin && request.headers.get('origin') === origin &&
      (!request.headers.has('sec-fetch-site') || request.headers.get('sec-fetch-site') === 'same-origin');
  } catch { return false; }
}

export async function operatorRequest(request: Request, operation: string): Promise<Response> {
  if (!operatorEnabled()) return fail(404,'NOT_FOUND');
  if (!operatorOrigin(request)) return fail(403,'OPERATOR_DENIED');
  if (!OPERATIONS.has(operation)) return fail(404,'NOT_FOUND');
  try {
    const body=await readJson(request);
    if (!body) return fail(400,'INVALID_REQUEST');
    const client=await operatorClient();
    if (operation==='sign-out') {
      const {error}=await client.auth.signOut({scope:'local'});
      return error ? fail(503,'UNAVAILABLE') : ok({signedOut:true});
    }
    const staff=STAFF_CALLS[operation];
    if (staff) {
      const args=staff(body);
      if(!args) return fail(400,'INVALID_REQUEST');
      const identity=await client.auth.getUser();
      if(identity.error||!identity.data.user) return fail(403,'OPERATOR_DENIED');
      const result=await client.rpc(args[0],args[1]);
      if(result.error) return fail(503,'UNAVAILABLE');
      return staffResult(result.data);
    }
    if (operation==='inspect') {
      const search=body.search ?? '', offset=body.offset ?? 0;
      if(typeof search!=='string'||search.length>20||!Number.isInteger(offset)||Number(offset)<0||Number(offset)>1000) return fail(400,'INVALID_REQUEST');
      const identity=await client.auth.getUser();
      if(identity.error||!identity.data.user) return fail(403,'OPERATOR_DENIED');
      const result=await client.rpc('operator_inspect',{p_search:search,p_offset:offset});
      if(result.error) return fail(503,'UNAVAILABLE');
      if(!result.data || result.data.error) return fail(403,'OPERATOR_DENIED');
      return ok({snapshot:result.data});
    }
    const admin=createClient(env.supabaseUrl(),env.supabaseSecretKey(),{auth:{persistSession:false,autoRefreshToken:false},global:{fetch:operatorFetch}});
    const role=body.role==='moderator'?'moderator':'owner';
    const factorRpc=role==='moderator'?'server_moderator_factor':'server_operator_factor';
    const limiter=await admin.rpc('server_operator_attempt',{p_kind:operation==='sign-in'?'signin':'mfa'});
    if(limiter.error) return fail(503,'UNAVAILABLE');
    if(limiter.data!==true) return fail(429,'TRY_LATER');
    if(operation==='sign-in') {
      const password=body.password;
      const email=role==='moderator'?process.env.XTAL_MODERATOR_LOGIN:process.env.XTAL_OPERATOR_LOGIN;
      if(!email || typeof password!=='string'||password.length<16||Buffer.byteLength(password)>72) return fail(400,'INVALID_CREDENTIALS');
      const signed=await client.auth.signInWithPassword({email,password});
      if(signed.error||!signed.data.user) return fail(400,'INVALID_CREDENTIALS');
      const factor=await admin.rpc(factorRpc,{p_user_id:signed.data.user.id});
      if(factor.error||typeof factor.data!=='string') {
        await client.auth.signOut({scope:'local'});
        return fail(400,'INVALID_CREDENTIALS');
      }
      return ok({requiresMfa:true});
    }
    if(typeof body.code!=='string'||!/^\d{6}$/.test(body.code)) return fail(400,'VERIFICATION_FAILED');
    const identity=await client.auth.getUser();
    if(identity.error||!identity.data.user) return fail(403,'OPERATOR_DENIED');
    // reverify (asked again before market actions) finds the factor of whichever staff identity is signed in.
    let factor=await admin.rpc(operation==='reverify'?'server_operator_factor':factorRpc,{p_user_id:identity.data.user.id});
    if(operation==='reverify'&&(factor.error||typeof factor.data!=='string'))
      factor=await admin.rpc('server_moderator_factor',{p_user_id:identity.data.user.id});
    if(factor.error||typeof factor.data!=='string') return fail(403,'OPERATOR_DENIED');
    const challenge=await client.auth.mfa.challenge({factorId:factor.data});
    if(challenge.error) return fail(400,'VERIFICATION_FAILED');
    const verified=await client.auth.mfa.verify({factorId:factor.data,challengeId:challenge.data.id,code:body.code});
    if(verified.error) return fail(400,'VERIFICATION_FAILED');
    // No success until the database checks live session/factor/allowlist as well.
    const result=await client.rpc('staff_overview');
    if(result.error) return fail(503,'UNAVAILABLE');
    if(!result.data||result.data.error) return fail(403,'OPERATOR_DENIED');
    return ok({overview:result.data});
  } catch {
    // Provider errors can contain sensitive request details: never log them here.
    return fail(503,'UNAVAILABLE');
  }
}

// Staff panels (docs/STAFF_PANELS.md). Each call is checked again by the database (role, AAL2, live session,
// pinned factor, idle and absolute limits; market actions also need a code entered in the last five minutes).
const OPERATIONS=new Set(['sign-in','verify','reverify','inspect','sign-out','overview','banner','banner-clear','notify',
  'trades','market','glide','glide-stop','trading','suspend','cash']);
type Body=Record<string,unknown>;
const text=(v:unknown,max:number)=>typeof v==='string'&&v.trim().length>0&&v.length<=max?v:null;
const whole=(v:unknown,lo:number,hi:number)=>Number.isInteger(v)&&Number(v)>=lo&&Number(v)<=hi?Number(v):null;
const STAFF_CALLS:Record<string,(b:Body)=>[string,Record<string,unknown>]|null>={
  overview:()=>['staff_overview',{}],
  'banner-clear':()=>['staff_clear_banner',{}],
  market:()=>['staff_market',{}],
  banner:(b)=>{const message=text(b.message,200),hours=b.hours===null||b.hours===undefined?null:whole(b.hours,1,168);
    if(!message||!['info','warning','success'].includes(String(b.style))||(b.hours!=null&&hours===null))return null;
    return ['staff_set_banner',{p_message:message,p_style:b.style,p_hours:hours}];},
  notify:(b)=>{const title=text(b.title,80),body=text(b.body,280);
    const username=b.username===null||b.username===undefined||b.username===''?null:typeof b.username==='string'&&/^[a-z0-9_]{3,20}$/.test(b.username)?b.username:undefined;
    if(!title||!body||username===undefined)return null;
    return ['staff_notify',{p_title:title,p_body:body,p_recipient:username}];},
  trades:(b)=>{const limit=b.limit===undefined?50:whole(b.limit,1,100);return limit===null?null:['staff_trades',{p_limit:limit}];},
  glide:(b)=>{const symbol=typeof b.symbol==='string'&&/^[A-Z0-9]{2,8}$/.test(b.symbol)?b.symbol:null;
    const price=typeof b.targetPrice==='string'&&/^[1-9]\d{0,6}$/.test(b.targetPrice)?Number(b.targetPrice):null;
    const glide=whole(b.glideHours,1,168),hold=whole(b.holdHours,0,168);
    const announce=b.announce===null||b.announce===undefined||b.announce===''?null:text(b.announce,200);
    if(!symbol||!price||price>1000000||glide===null||hold===null||(b.announce&&!announce))return null;
    return ['staff_glide',{p_symbol:symbol,p_target_price:price,p_glide_hours:glide,p_hold_hours:hold,p_announce:announce}];},
  'glide-stop':(b)=>typeof b.symbol==='string'&&/^[A-Z0-9]{2,8}$/.test(b.symbol)?['staff_glide_stop',{p_symbol:b.symbol}]:null,
  trading:(b)=>typeof b.paused==='boolean'?['staff_trading',{p_paused:b.paused}]:null,
  suspend:(b)=>{const note=b.suspended===true?text(b.note,200):null;
    if(typeof b.player!=='string'||!/^[a-z0-9_]{3,20}$/.test(b.player)||typeof b.suspended!=='boolean'||(b.suspended&&!note))return null;
    return ['staff_suspend',{p_player:b.player,p_suspended:b.suspended,p_note:note}];},
  cash:(b)=>{const mode=b.mode==='add'||b.mode==='set'?b.mode:null;
    const note=b.note===null||b.note===undefined||b.note===''?null:text(b.note,200);
    const amountAtoms=mode==='add'?whole(b.amountAtoms,-10000000,10000000):mode==='set'?whole(b.amountAtoms,0,10000000):null;
    if(typeof b.player!=='string'||!/^[a-z0-9_]{3,20}$/.test(b.player)||!mode||amountAtoms===null||(mode==='add'&&amountAtoms===0)||(b.note&&!note))return null;
    return ['staff_set_cash',{p_player:b.player,p_mode:mode,p_amount_atoms:amountAtoms,p_note:note}];},
};
function staffResult(data:unknown):Response {
  const d=data as Record<string,unknown>|null;
  if(!d) return fail(503,'UNAVAILABLE');
  if(d.error==='DENIED') return fail(403,'OPERATOR_DENIED');
  if(d.error==='CODE_REQUIRED') return fail(409,'CODE_REQUIRED');
  if(typeof d.error==='string') return fail(400,d.error);
  return ok({result:d});
}
