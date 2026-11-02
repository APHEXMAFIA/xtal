import { cookies } from 'next/headers';
import { createServerClient } from '@supabase/ssr';
import { createClient } from '@supabase/supabase-js';
import { env } from './env';
import { fail, ok, readJson } from './http';
import { parseCommit, parsePrepare, plainChecks, sanitizeCodes, sanitizePreview } from '../operator-actions';

const ACTION_ERRORS = new Set([
  'INVARIANTS_BLOCK','INSUFFICIENT_CASH','PLAYER_NOT_FOUND','NO_OPEN_SEASON','NO_WALLET',
  'ALREADY_ACKNOWLEDGED','ALERT_NOT_FOUND','CODE_USED','CODE_NOT_FOUND','ALREADY_REVOKED',
  'BATCH_EXISTS','NOT_SUSPENDED','ALREADY_SUSPENDED','EXPIRED','MISMATCH','NOT_FOUND','TRY_LATER',
]);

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
  if (!['sign-in','verify','inspect','sign-out','prepare','commit'].includes(operation)) return fail(404,'NOT_FOUND');
  try {
    const body=await readJson(request);
    if (!body) return fail(400,'INVALID_REQUEST');
    if (operation === 'prepare' || operation === 'commit') {
      const parsed = operation === 'prepare' ? parsePrepare(body) : parseCommit(body);
      if (!parsed) return fail(400,'INVALID_REQUEST');
      const client=await operatorClient();
      const identity=await client.auth.getUser();
      if(identity.error||!identity.data.user) return fail(403,'OPERATOR_DENIED');
      const result = operation === 'prepare'
        ? await client.rpc('operator_prepare',{p_action:parsed.action,p_payload:parsed.payload,p_reason:parsed.reason})
        : await client.rpc('operator_commit',{p_operation_id:'operationId' in parsed ? parsed.operationId : '',p_action:parsed.action,p_payload:parsed.payload,p_reason:parsed.reason});
      if(result.error) return fail(503,'UNAVAILABLE');
      const data = result.data;
      if(!data || typeof data !== 'object' || Array.isArray(data)) return fail(503,'UNAVAILABLE');
      const record = data as Record<string, unknown>;
      if(typeof record.error === 'string') {
        if(record.error === 'OPERATOR_DENIED') return fail(403,'OPERATOR_DENIED');
        if(record.error === 'INVALID_REQUEST') return fail(400,'INVALID_REQUEST');
        if(!ACTION_ERRORS.has(record.error)) return fail(400,'INVALID_REQUEST');
        return Response.json({v:1,error:{code:record.error,checks:plainChecks(record.checks)}},{status:409,headers:{'cache-control':'no-store'}});
      }
      if(operation === 'prepare') {
        if(typeof record.operation_id !== 'string' || typeof record.action !== 'string' || typeof record.expires_at !== 'string') return fail(503,'UNAVAILABLE');
        return ok({prepared:{operationId:record.operation_id,action:record.action,payload:record.payload,reason:record.reason,preview:sanitizePreview(record.preview),expiresAt:record.expires_at}});
      }
      const committed = {...record};
      delete committed.codes;
      return ok({committed:{...sanitizePreview(committed),codes:sanitizeCodes(record.codes),replayed:record.replayed===true}});
    }
    const client=await operatorClient();
    if (operation==='sign-out') {
      const {error}=await client.auth.signOut({scope:'local'});
      return error ? fail(503,'UNAVAILABLE') : ok({signedOut:true});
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
    const limiter=await admin.rpc('server_operator_attempt',{p_kind:operation==='sign-in'?'signin':'mfa'});
    if(limiter.error) return fail(503,'UNAVAILABLE');
    if(limiter.data!==true) return fail(429,'TRY_LATER');
    if(operation==='sign-in') {
      const password=body.password;
      const email=process.env.XTAL_OPERATOR_LOGIN;
      if(!email || typeof password!=='string'||password.length<16||Buffer.byteLength(password)>72) return fail(400,'INVALID_CREDENTIALS');
      const signed=await client.auth.signInWithPassword({email,password});
      if(signed.error||!signed.data.user) return fail(400,'INVALID_CREDENTIALS');
      const factor=await admin.rpc('server_operator_factor',{p_user_id:signed.data.user.id});
      if(factor.error||typeof factor.data!=='string') {
        await client.auth.signOut({scope:'local'});
        return fail(400,'INVALID_CREDENTIALS');
      }
      return ok({requiresMfa:true});
    }
    if(typeof body.code!=='string'||!/^\d{6}$/.test(body.code)) return fail(400,'VERIFICATION_FAILED');
    const identity=await client.auth.getUser();
    if(identity.error||!identity.data.user) return fail(403,'OPERATOR_DENIED');
    const factor=await admin.rpc('server_operator_factor',{p_user_id:identity.data.user.id});
    if(factor.error||typeof factor.data!=='string') return fail(403,'OPERATOR_DENIED');
    const challenge=await client.auth.mfa.challenge({factorId:factor.data});
    if(challenge.error) return fail(400,'VERIFICATION_FAILED');
    const verified=await client.auth.mfa.verify({factorId:factor.data,challengeId:challenge.data.id,code:body.code});
    if(verified.error) return fail(400,'VERIFICATION_FAILED');
    // No success until the database checks live session/factor/allowlist as well.
    const result=await client.rpc('operator_inspect',{p_search:'',p_offset:0});
    if(result.error) return fail(503,'UNAVAILABLE');
    if(!result.data||result.data.error) return fail(403,'OPERATOR_DENIED');
    return ok({snapshot:result.data});
  } catch {
    // Provider errors can contain sensitive request details: never log them here.
    return fail(503,'UNAVAILABLE');
  }
}
