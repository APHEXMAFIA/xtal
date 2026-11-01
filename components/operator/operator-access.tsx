'use client';
import { useEffect, useRef, useState } from 'react';
import { OperatorWorkspace, type OperatorSnapshot } from './operator-workspace';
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
export function OperatorAccess() {
  const [step,setStep]=useState<'password'|'mfa'>('password');
  const [secret,setSecret]=useState('');
  const [snapshot,setSnapshot]=useState<OperatorSnapshot|null>(null);
  const [message,setMessage]=useState('');
  const [pending,setPending]=useState(false);
  const [offset,setOffset]=useState(0);
  const [search,setSearch]=useState('');
  const [appliedSearch,setAppliedSearch]=useState('');
  const busy=useRef(false);
  const lastActivity=useRef(0);
  const generation=useRef(0);
  // Hide sensitive data on tab hiding and after local inactivity. The database
  // independently enforces its timeout. There is no background keep-alive poll.
  useEffect(()=>{
    const clear=()=>{generation.current++;setSnapshot(null);setSecret('');};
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
      if(!result.ok){setSnapshot(null);setMessage(result.status===429?'Too many attempts. Wait five minutes.':'Access could not be verified. Sign in again if needed.');return;}
      lastActivity.current=Date.now();
      if(data.snapshot)setSnapshot(display(data.snapshot));
      if(data.requiresMfa)setStep('mfa');
      if(data.signedOut){setSnapshot(null);setStep('password');setOffset(0);}
    } catch {setSnapshot(null);setMessage('Connection unavailable. Access has not been confirmed.');}
    finally {setSecret('');busy.current=false;setPending(false);}
  }
  if(snapshot)return <><div className="operator-access-bar"><form onSubmit={event=>{event.preventDefault();setOffset(0);setAppliedSearch(search);void send('inspect',{search,offset:0});}}><label>Find player <input type="search" value={search} maxLength={20} onChange={event=>setSearch(event.target.value)}/></label><button disabled={pending}>Search all players</button></form><button disabled={pending} onClick={()=>void send('inspect',{search:appliedSearch,offset})}>Refresh</button><button disabled={pending||offset===0} onClick={()=>{const n=Math.max(0,offset-25);setOffset(n);void send('inspect',{search:appliedSearch,offset:n});}}>Previous players</button><button disabled={pending||snapshot.players.length<25} onClick={()=>{const n=offset+25;setOffset(n);void send('inspect',{search:appliedSearch,offset:n});}}>Next players</button><button disabled={pending} onClick={()=>void send('sign-out',{})}>Sign out</button></div><OperatorWorkspace snapshot={snapshot}/></>;
  return <main className="operator-shell operator-access"><p className="operator-eyebrow">XTAL · OPERATOR</p><h1>Operator access</h1><p>Separate access for the provisioned operator. Player sign-in is unchanged.</p>
    <form onSubmit={event=>{event.preventDefault();void send(step==='password'?'sign-in':'verify',step==='password'?{password:secret}:{code:secret});}}>
      <label className="operator-search">{step==='password'?'Operator password':'Authenticator code'}<input key={step} type={step==='password'?'password':'text'} inputMode={step==='mfa'?'numeric':undefined} autoComplete={step==='password'?'current-password':'one-time-code'} value={secret} onChange={event=>setSecret(event.target.value)} minLength={step==='password'?16:6} maxLength={step==='password'?72:6} required disabled={pending}/></label>
      <button disabled={pending}>{pending?'Checking…':step==='password'?'Continue':'Verify'}</button>
    </form><p role="status" aria-live="polite">{message}</p><button disabled={pending} onClick={()=>{setStep('password');setSecret('');void send('sign-out',{});}}>Start again</button>
  </main>;
}
