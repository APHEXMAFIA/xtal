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
    <CashForm call={call} done={()=>void load(applied,offset)}/>
    <RestrictForm call={call} done={()=>void load(applied,offset)}/>
  </section>;
}

// Parse a decimal XT string (e.g. "100", "50.25", "-10.5") into exact integer atoms (1 XT = 100 atoms).
function parseXtAtoms(raw:string,allowNegative:boolean):number|null {
  const s=raw.trim();
  const re=allowNegative?/^-?\d{1,6}(?:\.\d{1,2})?$/:/^\d{1,6}(?:\.\d{1,2})?$/;
  if(!re.test(s))return null;
  const neg=s.startsWith('-');
  const [wholePart,fracPart='']=(neg?s.slice(1):s).split('.');
  const atoms=Number(wholePart)*100+Number(fracPart.padEnd(2,'0'));
  return neg?-atoms:atoms;
}

// Owner only (the database refuses anyone else): add, subtract, or set a player's cash in the current season.
function CashForm({call,done}:{call:(op:string,b?:Record<string,unknown>)=>Promise<{ok:boolean;status:number;data:any}>;done:()=>void}) {
  const [player,setPlayer]=useState(''),[mode,setMode]=useState<'add'|'set'>('add'),[amount,setAmount]=useState('100'),[note,setNote]=useState(''),[code,setCode]=useState('');
  const [busy,setBusy]=useState(false),[message,setMessage]=useState('');
  const name=player.trim().replace(/^@/,'').toLowerCase();
  const atoms=parseXtAtoms(amount,mode==='add');
  const validAmount=atoms!==null&&(mode==='set'?atoms>=0:atoms!==0)&&Math.abs(atoms)<=10_000_000;
  async function submit(event:React.FormEvent) {
    event.preventDefault();
    if(busy||!validAmount||atoms===null)return;
    if(!/^\d{6}$/.test(code)){setMessage('Enter the 6-digit code from your authenticator app.');return;}
    setBusy(true);setMessage('');
    const v=await call('reverify',{code});setCode('');
    if(!v.ok){setBusy(false);setMessage(v.status===400?"That code didn't work. Wait for the next one.":'Not changed. Sign in again if needed.');return;}
    const r=await call('cash',{player:name,mode,amountAtoms:atoms,note:note.trim()||null});
    setBusy(false);
    if(r.ok&&r.data?.result){
      const res=r.data.result as {player:string;old_cash:string;new_cash:string};
      setMessage(`${res.player}: ${formatUnits(BigInt(res.old_cash),2)} XT → ${formatUnits(BigInt(res.new_cash),2)} XT`);
      setNote('');done();
    } else {
      const err=r.data?.error?.code;
      setMessage(err==='NO_SUCH_PLAYER'?`No player called ${name}.`:err==='NEGATIVE_BALANCE'?"Balance can't go below 0 XT.":err==='NO_WALLET'?`${name} has no wallet in this season.`:r.status===409?'Enter your authenticator code first.':'Not changed. Check the fields and try again.');
    }
  }
  return <form className="staff-form" onSubmit={event=>void submit(event)} aria-labelledby="cash-title">
    <h3 id="cash-title">Change a player&apos;s cash</h3>
    <p className="staff-hint">Add, subtract, or set cash for the current season. Amounts are in XT (up to 2 decimal places). Logged in the owner audit log.</p>
    <label>Player<input value={player} maxLength={21} placeholder="username" autoComplete="off" required onChange={event=>setPlayer(event.target.value)}/></label>
    <label>Mode<select value={mode} onChange={event=>setMode(event.target.value as 'add'|'set')}><option value="add">Add / subtract XT</option><option value="set">Set exact XT</option></select></label>
    <label>{mode==='add'?'Amount to add (negative subtracts)':'New balance (XT)'}<input inputMode="decimal" value={amount} maxLength={12} placeholder="100" required onChange={event=>setAmount(event.target.value)}/></label>
    {mode==='add'&&<div className="staff-actions">
      {['10','50','100','500','-100'].map(preset=><button key={preset} type="button" className="text-button" onClick={()=>setAmount(preset)}>{Number(preset)>0?`+${preset}`:preset} XT</button>)}
    </div>}
    <label>Note (optional)<input value={note} maxLength={200} placeholder="reason" onChange={event=>setNote(event.target.value)}/></label>
    <label>Authenticator code<input inputMode="numeric" autoComplete="one-time-code" value={code} maxLength={6} onChange={event=>setCode(event.target.value.replace(/\D/g,''))}/></label>
    <div className="staff-actions"><button className="button" disabled={busy||!/^[a-z0-9_]{3,20}$/.test(name)||!validAmount}>{busy?'Saving…':mode==='add'?'Update cash':'Set cash'}</button></div>
    <p className="staff-status" role="status" aria-live="polite">{message}</p>
  </form>;
}

// Owner only (the database refuses anyone else): suspend or restore a player. Suspended players can sign in but can't
// trade, are ranked last and get no cash next season; balances and holdings are untouched. Needs a fresh code.
function RestrictForm({call,done}:{call:(op:string,b?:Record<string,unknown>)=>Promise<{ok:boolean;status:number;data:any}>;done:()=>void}) {
  const [player,setPlayer]=useState(''),[action,setAction]=useState<'suspend'|'restore'>('suspend'),[note,setNote]=useState(''),[code,setCode]=useState('');
  const [busy,setBusy]=useState(false),[message,setMessage]=useState('');
  const name=player.trim().replace(/^@/,'').toLowerCase();
  async function submit(event:React.FormEvent) {
    event.preventDefault();
    if(busy)return;
    if(!/^\d{6}$/.test(code)){setMessage('Enter the 6-digit code from your authenticator app.');return;}
    setBusy(true);setMessage('');
    const v=await call('reverify',{code});setCode('');
    if(!v.ok){setBusy(false);setMessage(v.status===400?"That code didn't work. Wait for the next one.":'Not changed. Sign in again if needed.');return;}
    const r=await call('suspend',{player:name,suspended:action==='suspend',note:action==='suspend'?note.trim():null});
    setBusy(false);
    if(r.ok){setMessage(action==='suspend'?`${name} is suspended.`:`${name} can trade again.`);setPlayer('');setNote('');done();}
    else setMessage(r.status===400&&r.data?.error?.code==='NO_SUCH_PLAYER'?`No player called ${name}.`:r.status===409?'Enter your authenticator code first.':'Not changed. Check the fields and try again.');
  }
  return <form className="staff-form" onSubmit={event=>void submit(event)} aria-labelledby="restrict-title">
    <h3 id="restrict-title">Suspend or restore a player</h3>
    <p className="staff-hint">Suspended players can still sign in but can&apos;t trade, are ranked last and get no cash next season. Their balances and holdings stay as they are.</p>
    <label>Player<input value={player} maxLength={21} placeholder="username" autoComplete="off" required onChange={event=>setPlayer(event.target.value)}/></label>
    <label>Action<select value={action} onChange={event=>setAction(event.target.value as 'suspend'|'restore')}><option value="suspend">Suspend</option><option value="restore">Restore</option></select></label>
    {action==='suspend'&&<label>Reason (kept in the log)<input value={note} maxLength={200} required onChange={event=>setNote(event.target.value)}/></label>}
    <label>Authenticator code<input inputMode="numeric" autoComplete="one-time-code" value={code} maxLength={6} onChange={event=>setCode(event.target.value.replace(/\D/g,''))}/></label>
    <div className="staff-actions"><button className="button" disabled={busy||!/^[a-z0-9_]{3,20}$/.test(name)||(action==='suspend'&&!note.trim())}>{busy?'Saving…':action==='suspend'?'Suspend player':'Restore player'}</button></div>
    <p className="staff-status" role="status" aria-live="polite">{message}</p>
  </form>;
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
  return <main className="operator-shell operator-access"><section className="auth-card staff-signin">
    <p className="operator-eyebrow">XTAL · STAFF</p>
    <h1>{step==='password'?'Staff sign-in':'Enter your code'}</h1>
    <p>{step==='password'?'For the owner and the moderator. Players sign in on the main page.':`Enter the six-digit code from the ${role==='owner'?'owner':'moderator'} login's authenticator app.`}</p>
    <form onSubmit={event=>void submit(event)}>
      {step==='password'&&<fieldset className="staff-role"><legend>Sign in as</legend>
        <label><input type="radio" name="role" checked={role==='owner'} onChange={()=>setRole('owner')} disabled={pending}/> Owner</label>
        <label><input type="radio" name="role" checked={role==='moderator'} onChange={()=>setRole('moderator')} disabled={pending}/> Moderator</label></fieldset>}
      <label>{step==='password'?'Password':'Authenticator code'}<input key={step} autoFocus={step==='mfa'} type={step==='password'?'password':'text'} inputMode={step==='mfa'?'numeric':undefined} pattern={step==='mfa'?'[0-9]{6}':undefined} autoComplete={step==='password'?'current-password':'one-time-code'} value={secret} onChange={event=>setSecret(event.target.value)} minLength={step==='password'?16:6} maxLength={step==='password'?72:6} required disabled={pending}/></label>
      <p className="staff-message" role="status" aria-live="polite">{message}</p>
      <button className="button" disabled={pending}>{pending?'Checking…':step==='password'?'Continue':'Verify'}</button>
    </form>
    {step==='mfa'&&<button className="text-button staff-restart" disabled={pending} onClick={()=>{setStep('password');setSecret('');setMessage('');void post('sign-out',{}).catch(()=>{});}}>Use a different login</button>}
  </section></main>;
}
