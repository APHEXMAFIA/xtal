import { PGlite } from '../parity/node_modules/@electric-sql/pglite/dist/index.js';
import { pgcrypto } from '../parity/node_modules/@electric-sql/pglite/dist/contrib/pgcrypto.js';
import fs from 'node:fs';
export const LIVE = {tiers:[[40,20,60],[32,60,150],[20,150,250],[8,250,400]],ah_tiers:[[75,10,40],[25,40,120]],band_bps:6500,band_up_bps:13000,edge_pull:0.35,events_max:8,events_min:5,p_jump_bps:1500,event_kinds:[[30,18,35,2500,4000,0],[20,18,35,2500,4000,100],[50,30,90,1500,3000,50]],swing_boost:1,swing_sigma:0.55,max_jump_bps:400,poll_peak_ms:5000,step_seconds:15,ah_p_jump_bps:1250,ah_start_hour:22,ah_end_hour:7,poll_quiet_ms:15000,swing_gain_up:1.5,swing_gain_down:3.5,tempo_enabled:true,tempo_weights:[25,50,25],ah_every_steps:8,busy_p_jump_bps:6000,calm_p_jump_bps:700,events_per_coin:2,poll_normal_ms:15000,poll_after_hours_ms:45000,swing_block_minutes:240,swing_new_round_pct:50,swing_catchup_cap_bps:500,event_max_total_bps:5000,events_enabled:true,swings_enabled:true,moods_enabled:true};
const PROD={FEE_BPS:100,MIN_TRADE:100,SCHOOL_DAYS:31,START_BALANCE:5000,POOL_SEED_CASH:150000,PRICE_BAND_BPS:2500,TRADING_HALTED:0,MAX_TRADE_PCT_BPS:500,COMEBACK_FLOOR_CASH:1000,SCHOOL_HOURS_ENABLED:0,SELL_COOLDOWN_SECONDS:120,TRADE_MIN_INTERVAL_MS:2000,PRICE_BAND_PAUSE_SECONDS:180,PRICE_BAND_WINDOW_SECONDS:300};
const lit=v=> (typeof v==='object') ? `'${JSON.stringify(v)}'::jsonb` : String(v);
export const setSql=o=>'update xtal_private.engine_config set '+Object.entries(o).map(([k,v])=>`${k}=${lit(v)}`).join(', ')+' where true;';
export async function setup(){
  const db = new PGlite({ extensions: { pgcrypto }, loadDataDir: new Blob([fs.readFileSync(new URL('../parity/local.dump',import.meta.url))]) });
  const q=async s=>(await db.query(s)).rows;
  for(const [k,v] of Object.entries(PROD)) await db.exec(`update public.config set value=${v} where key='${k}'`);
  await db.exec(setSql(LIVE));
  const tick=[['AAA',2400],['BBB',400],['CCC',1500],['DDD',5200]];
  for(const [s,p] of tick) await db.exec(`insert into public.tickers(symbol,name,start_price,approved,approved_at) values('${s}','${s} coin',${p},true,now())`);
  await db.exec(`select xtal_private.open_season('2026-12-28 02:00+00','2027-01-04 02:00+00')`);
  const season=(await q(`select id from public.seasons where status='open'`))[0].id;
  const ids=(await q(`select ticker_id from public.pools order by ticker_id`)).map(r=>Number(r.ticker_id));
  const U='00000000-0000-0000-0000-000000000001';
  await db.exec(`alter table auth.users disable trigger all;
   insert into auth.users(id) values('${U}'); insert into public.profiles(user_id,username,display_name) values('${U}','simkid','simkid');
   select xtal_private.grant_wallet('${U}',${season});`);
  const s0=Math.floor(Date.parse('2026-12-28T02:05:00Z')/15000);
  await db.exec(`select xtal_private.engine_apply(${season},${s0-1000},0::smallint,'engine',array[${ids}]::bigint[],array[27875,-387,-53697,26209]::bigint[])`);
  for(const [i,amt,fee,coins] of [[0,1500,15,62500000-62009378],[2,3300,33,100000000-96931060]]){
    await db.exec(`update public.pools set cash=cash+${amt-fee}, coins=coins-${coins} where ticker_id=${ids[i]};
     update public.wallets set cash=cash-${amt} where user_id='${U}';
     insert into public.holdings(user_id,ticker_id,coins) values('${U}',${ids[i]},${coins});
     insert into public.ledger(season_id,user_id,ticker_id,type,cash_delta,coin_delta,fee,pool_cash_delta,pool_coin_delta,created_at)
       values(${season},'${U}',${ids[i]},'buy',${-amt},${coins},${fee},${amt-fee},${-coins},'2026-12-28 02:01+00');`);
  }
  const pools=await q(`select ticker_id,cash,coins,rot_net,rot_limit,rot_up_limit from public.pools order by ticker_id`);
  const inv=(await q('select xtal_private.check_invariants() v'))[0].v;
  if(inv.length) throw new Error('seed invariants '+JSON.stringify(inv));
  await db.exec(`create temp table samp(s bigint, t bigint, cash bigint, rot bigint, ah boolean);
  create function pg_temp.run(p_season bigint, p_from bigint, p_to bigint, p_ids bigint[]) returns void language plpgsql as $$
  declare s bigint; v_ah boolean; c xtal_private.engine_config%rowtype; v_secret bytea;
  begin
    select * into c from xtal_private.engine_config;
    select secret into v_secret from xtal_private.engine_secret where season_id=p_season;
    for s in p_from..p_to loop
      v_ah := xtal_private.engine_after_hours(s,c.step_seconds,c.ah_start_hour,c.ah_end_hour);
      if not (v_ah and s % c.ah_every_steps <> 0) then perform xtal_private.engine_step(p_season,s,v_ah,v_secret,p_ids); end if;
      insert into samp select s, ticker_id, cash, rot_net, v_ah from public.pools;
    end loop;
  end $$;`);
  return {db,q,season,ids,pools,s0};
}
export const secretSql=(season,n)=>`update xtal_private.engine_secret set secret=sha256(convert_to('sim-secret-${n}','UTF8')) where season_id=${season}`;
