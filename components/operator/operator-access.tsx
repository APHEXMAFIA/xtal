'use client';
import { useEffect, useRef, useState } from 'react';
import { OperatorWorkspace, type OperatorPending, type OperatorSnapshot } from './operator-workspace';
import { formatAmount } from '@/lib/format';
import type { OperatorReview } from '@/lib/operator-actions';
const formatUnits=(value:bigint,scale:number)=>formatAmount({atoms:String(value),scale,unit:''});
const MESSAGES: Record<string, string> = {
  INVARIANTS_BLOCK: 'The action was refused because the accounting checks are not clear.',
  INSUFFICIENT_CASH: 'That player does not have enough cash for this transfer.',
  PLAYER_NOT_FOUND: 'No player with that username was found.',
  NO_OPEN_SEASON: 'There is no open season, so cash cannot be moved.',
  NO_WALLET: 'That player has no cash balance in the open season.',
  ALREADY_ACKNOWLEDGED: 'That alert is already acknowledged.',
  ALERT_NOT_FOUND: 'That alert was not found.',
  CODE_USED: 'A used invite cannot be revoked.',
  CODE_NOT_FOUND: 'That invite was not found.',
  ALREADY_REVOKED: 'That invite is already revoked.',
  BATCH_EXISTS: 'Choose a batch name that has not been used.',
  NOT_SUSPENDED: 'That player is not suspended.',
  ALREADY_SUSPENDED: 'That player is already suspended.',
  EXPIRED: 'That confirmation expired. Review the action again.',
  MISMATCH: 'The confirmation did not match the reviewed action.',
  NOT_FOUND: 'That confirmation was not found. Review the action again.',
  TRY_LATER: 'Too many pending confirmations. Wait and review again.',
  INVALID_REQUEST: 'The action was not accepted.',
  OPERATOR_DENIED: 'Access could not be verified. Sign in again if needed.',
};

type WirePlayer = {username:string;status:string;cash:string|null;net_worth:string|null;rank:string|null;return_bps:string|null;queue:string;
  holdings:{ticker:string;coins:string;value:string}[];trades:{receipt:string;ticker:string;side:string;time:string}[]};
type WireAlert = {id:string;kind:string;created_at:string;open:boolean;detail?:string|null};
type WireAnnouncement = {message?:unknown;style?:unknown;expires_at?:unknown};
type WireSnapshot = {observed_at:string;players:WirePlayer[];engine:string;trading:string;admission:string;jobs:string;invariants:string;backup:string;
  alerts?:WireAlert[];invites?:{unused:string;revoked:string;used:string};announcement?:WireAnnouncement|null};
function announcementOf(value: WireAnnouncement | null | undefined): OperatorSnapshot['announcement'] {
  if (!value || typeof value.message !== 'string' || value.message.length < 1 || value.message.length > 160) return null;
  if (value.style !== 'info' && value.style !== 'warning' && value.style !== 'success') return null;
  const expiresAt = value.expires_at == null ? null : typeof value.expires_at === 'string' && value.expires_at.length <= 40 ? value.expires_at : null;
  if (value.expires_at != null && expiresAt === null) return null;
  return { message: value.message, style: value.style, expiresAt };
}
function display(w:WireSnapshot):OperatorSnapshot {
  const cash=(value:string|null)=>value===null?null:`${formatUnits(BigInt(value),2)} XT`;
  return {observedAt:w.observed_at,engine:w.engine,trading:w.trading,admission:w.admission,jobs:w.jobs,invariants:w.invariants,backup:w.backup,
    alerts:(w.alerts??[]).map(alert=>({id:alert.id,kind:alert.kind,createdAt:alert.created_at,open:alert.open,detail:alert.detail||alert.kind})),
    invites:w.invites??{unused:'0',revoked:'0',used:'0'},
    announcement:announcementOf(w.announcement),
    players:w.players.map(p=>({username:p.username,status:p.status,cash:cash(p.cash),netWorth:cash(p.net_worth),rank:p.rank,
      seasonReturn:p.return_bps===null?null:`${formatUnits(BigInt(p.return_bps),2)}%`,queue:p.queue,
      holdings:p.holdings.map(h=>({ticker:h.ticker,quantity:formatUnits(BigInt(h.coins),6),value:cash(h.value)})),trades:p.trades}))};
}
export function OperatorAccess() {
  const [step,setStep]=useState<'password'|'mfa'>('password');
  const [secret,setSecret]=useState('');
  const [snapshot,setSnapshot]=useState<OperatorSnapshot|null>(null);
  const [message,setMessage]=useState('');
  const [pending,setPending]=useState(false);
  const [offset,setOffset]=useState(0);
  const [search,setSearch]=useState('');
  const [appliedSearch,setAppliedSearch]=useState('');
  const [review,setReview]=useState<OperatorPending|null>(null);
  const [notice,setNotice]=useState('');
  const [codes,setCodes]=useState<string[]>([]);
  const busy=useRef(false);
  const lastActivity=useRef(0);
  const generation=useRef(0);
  const applied=useRef('');
  const page=useRef(0);
  // Hide sensitive data on tab hiding and after local inactivity. The database
  // independently enforces its timeout. There is no background keep-alive poll.
  useEffect(()=>{
    const clear=()=>{generation.current++;setSnapshot(null);setSecret('');setReview(null);setCodes([]);setNotice('');};
    const hidden=()=>{if(document.hidden)clear();};
    const timer=window.setInterval(()=>{if(lastActivity.current && Date.now()-lastActivity.current>=10*60_000)clear();},1000);
    document.addEventListener('visibilitychange',hidden);
    return()=>{window.clearInterval(timer);document.removeEventListener('visibilitychange',hidden);};
  },[]);
  async function send(operation:string, body:Record<string,unknown>) {
    if(busy.current)return;
    busy.current=true;setPending(true);setMessage('');
    const requestGeneration=generation.current;
    try {
      const result=await fetch(`/api/operator/${operation}`,{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'content-type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(15_000)});
      const data=await result.json();
      if(document.hidden || requestGeneration!==generation.current)return;
      if(!result.ok){setSnapshot(null);setReview(null);setCodes([]);setMessage(result.status===429?'Too many attempts. Wait five minutes.':'Access could not be verified. Sign in again if needed.');return;}
      lastActivity.current=Date.now();
      if(data.snapshot)setSnapshot(display(data.snapshot));
      if(data.requiresMfa)setStep('mfa');
      if(data.signedOut){setSnapshot(null);setReview(null);setCodes([]);setStep('password');setOffset(0);}
    } catch {setSnapshot(null);setReview(null);setCodes([]);setMessage('Connection unavailable. Access has not been confirmed.');}
    finally {setSecret('');busy.current=false;setPending(false);}
  }
  async function refresh() {
    const result=await fetch('/api/operator/inspect',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'content-type':'application/json'},body:JSON.stringify({search:applied.current,offset:page.current}),signal:AbortSignal.timeout(15_000)});
    const data=await result.json();
    if(result.ok && data.snapshot)setSnapshot(display(data.snapshot));
  }
  async function act(operation:'prepare'|'commit', body:Record<string,unknown>) {
    if(busy.current)return;
    busy.current=true;setPending(true);setNotice('');
    const requestGeneration=generation.current;
    try {
      const result=await fetch(`/api/operator/${operation}`,{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'content-type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(15_000)});
      const data=await result.json();
      if(document.hidden || requestGeneration!==generation.current)return;
      if(!result.ok){
        const code=data?.error?.code;
        const checks=Array.isArray(data?.error?.checks)&&data.error.checks.length?` Checks: ${data.error.checks.join(', ')}.`:'';
        setNotice(`${MESSAGES[code]??'The action was not completed.'}${checks}`);
        if(result.status===403){setSnapshot(null);setReview(null);setCodes([]);}
        return;
      }
      lastActivity.current=Date.now();
      if(data.prepared){
        if(typeof data.prepared.operationId!=='string' || typeof data.prepared.action!=='string' || typeof data.prepared.reason!=='string' || typeof data.prepared.expiresAt!=='string' || !plainPayload(data.prepared.payload)){
          setNotice('The review could not be shown. Nothing was changed.');
          return;
        }
        setReview({operationId:data.prepared.operationId,action:data.prepared.action,reason:data.prepared.reason,payload:data.prepared.payload,preview:data.prepared.preview??{},expiresAt:data.prepared.expiresAt});
        setNotice('Review the details, then type CONFIRM. Nothing has changed yet.');
        return;
      }
      if(data.committed){
        setReview(null);
        const issued=Array.isArray(data.committed.codes)?data.committed.codes:[];
        setCodes(issued);
        setNotice(data.committed.replayed?'This confirmation was already applied.':'The action was recorded.');
        await refresh();
      }
    } catch {setNotice('Connection unavailable. The action has not been confirmed.');}
    finally {busy.current=false;setPending(false);}
  }
  function startReview(request: OperatorReview) {
    void act('prepare',{action:request.action,payload:request.payload,reason:request.reason});
  }
  function confirm(item: OperatorPending) {
    void act('commit',{operationId:item.operationId,action:item.action,payload:item.payload,reason:item.reason});
  }
  if(snapshot)return <><div className="operator-access-bar"><form onSubmit={event=>{event.preventDefault();setOffset(0);page.current=0;setAppliedSearch(search);applied.current=search;void send('inspect',{search,offset:0});}}><label>Find player <input type="search" value={search} maxLength={20} onChange={event=>setSearch(event.target.value)}/></label><button disabled={pending}>Search all players</button></form><button disabled={pending} onClick={()=>void send('inspect',{search:appliedSearch,offset})}>Refresh</button><button disabled={pending||offset===0} onClick={()=>{const n=Math.max(0,offset-25);setOffset(n);page.current=n;void send('inspect',{search:appliedSearch,offset:n});}}>Previous players</button><button disabled={pending||snapshot.players.length<25} onClick={()=>{const n=offset+25;setOffset(n);page.current=n;void send('inspect',{search:appliedSearch,offset:n});}}>Next players</button><button disabled={pending} onClick={()=>void send('sign-out',{})}>Sign out</button></div><OperatorWorkspace snapshot={snapshot} pending={review} notice={notice} codes={codes} busy={pending} onReview={startReview} onConfirm={confirm} onDismiss={()=>{setReview(null);setNotice('Confirmation cancelled. Nothing was changed.');}}/></>;
  return <main className="operator-shell operator-access"><p className="operator-eyebrow">XTAL · OPERATOR</p><h1>Operator access</h1><p>Separate access for the provisioned operator. Player sign-in is unchanged.</p>
    <form onSubmit={event=>{event.preventDefault();void send(step==='password'?'sign-in':'verify',step==='password'?{password:secret}:{code:secret});}}>
      <label className="operator-search">{step==='password'?'Operator password':'Authenticator code'}<input key={step} type={step==='password'?'password':'text'} inputMode={step==='mfa'?'numeric':undefined} autoComplete={step==='password'?'current-password':'one-time-code'} value={secret} onChange={event=>setSecret(event.target.value)} minLength={step==='password'?16:6} maxLength={step==='password'?72:6} required disabled={pending}/></label>
      <button disabled={pending}>{pending?'Checking…':step==='password'?'Continue':'Verify'}</button>
    </form><p role="status" aria-live="polite">{message}</p><button disabled={pending} onClick={()=>{setStep('password');setSecret('');void send('sign-out',{});}}>Start again</button>
  </main>;
}

function plainPayload(value: unknown): value is Record<string, string | number> {
  if(!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return Object.values(value).every((item) => typeof item === 'string' || typeof item === 'number');
}
