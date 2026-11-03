'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { OperatorWorkspace, type OperatorSnapshot } from './operator-workspace';
import { StaffPanel, type Overview, type StaffRole } from './staff-panel';
import { formatAmount } from '@/lib/format';
const formatUnits=(value:bigint,scale:number)=>formatAmount({atoms:String(value),scale,unit:''});

type WirePlayer = {username:string;status:string;cash:string|null;net_worth:string|null;rank:string|null;return_bps:string|null;queue:string;
  holdings:{ticker:string;coins:string;value:string}[];trades:{receipt:string;ticker:string;side:string;time:string}[]};
type WireSnapshot = {observed_at:string;players:WirePlayer[];engine:string;trading:string;admission:string;jobs:string;invariants:string;backup:string};
function display(w:WireSnapshot):OperatorSnapshot {
  const cash=(value:string|null)=>value===null?null:`${formatUnits(BigInt(value),2)} XT`;
  return {observedAt:w.observed_at,engine:w.engine,trading:w.trading,admission:w.admission,jobs:w.jobs,invariants:w.invariants,backup:w.backup,
    players:w.players.map(p=>({username:p.username,status:p.status,cash:cash(p.cash),netWorth:cash(p.net_worth),rank:p.rank,
      seasonReturn:p.return_bps===null?null:`${formatUnits(BigInt(p.return_bps),2)}%`,queue:p.queue,
      holdings:p.holdings.map(h=>({ticker:h.ticker,quantity:formatUnits(BigInt(h.coins),6),value:cash(h.value)})),trades:p.trades}))};
}
async function post(operation:string, body:Record<string,unknown>) {
  const response=await fetch(`/api/operator/${operation}`,{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'content-type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(15_000)});
  return {ok:response.ok,status:response.status,data:await response.json().catch(()=>null)};
}

// Owner's Players tab: the existing read-only player inspection.
function PlayersTab({call}:{call:(op:string,b?:Record<string,unknown>)=>Promise<{ok:boolean;status:number;data:any}>}) {
  const [snapshot,setSnapshot]=useState<OperatorSnapshot|null>(null);
  const [offset,setOffset]=useState(0),[search,setSearch]=useState(''),[applied,setApplied]=useState(''),[pending,setPending]=useState(false);
  const load=useCallback(async(s:string,o:number)=>{setPending(true);const r=await call('inspect',{search:s,offset:o});setPending(false);if(r.ok)setSnapshot(display(r.data.snapshot));},[call]);
  const first=useRef(false);
  useEffect(()=>{if(!first.current){first.current=true;void load('',0);}},[load]);
  return <section className="operator-section" aria-label="Players">
    <div className="operator-access-bar"><form onSubmit={event=>{event.preventDefault();setOffset(0);setApplied(search);void load(search,0);}}><label>Find player <input type="search" value={search} maxLength={20} onChange={event=>setSearch(event.target.value)}/></label><button disabled={pending}>Search all players</button></form>
      <button disabled={pending} onClick={()=>void load(applied,offset)}>Refresh</button>
      <button disabled={pending||offset===0} onClick={()=>{const n=Math.max(0,offset-25);setOffset(n);void load(applied,n);}}>Previous players</button>
      <button disabled={pending||!snapshot||snapshot.players.length<25} onClick={()=>{const n=offset+25;setOffset(n);void load(applied,n);}}>Next players</button></div>
    {snapshot?<OperatorWorkspace snapshot={snapshot} embedded/>:<p className="operator-empty">Loading…</p>}
  </section>;
}

export function OperatorAccess() {
  const [step,setStep]=useState<'password'|'mfa'>('password');
  const [role,setRole]=useState<StaffRole>('owner');
  const [secret,setSecret]=useState('');
  const [overview,setOverview]=useState<Overview|null>(null);
  const [message,setMessage]=useState('');
  const [pending,setPending]=useState(false);
  const busy=useRef(false);
  const lastActivity=useRef(0);
  // After ten minutes without activity the panel locks locally; the database enforces its own limits regardless.
  useEffect(()=>{
    const timer=window.setInterval(()=>{if(lastActivity.current && Date.now()-lastActivity.current>=10*60_000){lastActivity.current=0;setOverview(null);setStep('mfa');setMessage('Locked after ten minutes without activity. Enter a new code.');}},1000);
    return()=>window.clearInterval(timer);
  },[]);
  const locked=useCallback(()=>{setOverview(null);setStep('password');setMessage('Signed out. Sign in again to continue.');},[]);
  const call=useCallback(async(operation:string,body:Record<string,unknown>={})=>{
    try{const r=await post(operation,body);if(r.ok)lastActivity.current=Date.now();else if(r.status===403)locked();return r;}
    catch{return {ok:false,status:503,data:null};}
  },[locked]);
  async function submit(event:React.FormEvent) {
    event.preventDefault();
    if(busy.current)return;
    busy.current=true;setPending(true);setMessage('');
    try {
      const r=await post(step==='password'?'sign-in':'verify',step==='password'?{password:secret,role}:{code:secret,role});
      if(!r.ok){setMessage(r.status===429?'Too many attempts. Wait five minutes.':'Access could not be verified. Sign in again if needed.');return;}
      lastActivity.current=Date.now();
      if(r.data.requiresMfa)setStep('mfa');
      if(r.data.overview)setOverview(r.data.overview as Overview);
    } catch {setMessage('Connection unavailable. Access has not been confirmed.');}
    finally {setSecret('');busy.current=false;setPending(false);}
  }
  if(overview)return <StaffPanel initial={overview} call={call} onLocked={locked} players={<PlayersTab call={call}/>}/>;
  return <main className="operator-shell operator-access"><p className="operator-eyebrow">XTAL · STAFF</p><h1>Operator access</h1><p>Separate staff sign-in. Player sign-in is unchanged.</p>
    {step==='password'&&<fieldset className="staff-role"><legend>Sign in as</legend>
      <label><input type="radio" name="role" checked={role==='owner'} onChange={()=>setRole('owner')}/> Owner</label>
      <label><input type="radio" name="role" checked={role==='moderator'} onChange={()=>setRole('moderator')}/> Moderator</label></fieldset>}
    <form onSubmit={event=>void submit(event)}>
      <label className="operator-search">{step==='password'?(role==='owner'?'Operator password':'Moderator password'):'Authenticator code'}<input key={step} type={step==='password'?'password':'text'} inputMode={step==='mfa'?'numeric':undefined} autoComplete={step==='password'?'current-password':'one-time-code'} value={secret} onChange={event=>setSecret(event.target.value)} minLength={step==='password'?16:6} maxLength={step==='password'?72:6} required disabled={pending}/></label>
      <button disabled={pending}>{pending?'Checking…':step==='password'?'Continue':'Verify'}</button>
    </form><p role="status" aria-live="polite">{message}</p><button disabled={pending} onClick={()=>{setStep('password');setSecret('');void post('sign-out',{}).catch(()=>{});}}>Start again</button>
  </main>;
}
