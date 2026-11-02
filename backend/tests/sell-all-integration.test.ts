import {after,test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {evaluateTrade} from '../../lib/economy.ts';
import {connect,closeAll,wipe,addPlayer,asUser,trade,tradeError,invariants,afterOpening} from './helpers.ts';
after(closeAll);
test('all launch coins: exact small full exit preserves cooldown, partial minimum, fees, independent-session atomicity and conservation',async()=>{
 const c=await connect();await wipe(c);await afterOpening(c);
 await c.query(`update public.config set value=case key when 'START_BALANCE' then 5000 when 'POOL_SEED_CASH' then 150000 when 'SELL_COOLDOWN_SECONDS' then 1 else value end`);
 // Same prices/reserves as production staging. XTAL is a reserved name: use its approved staging script.
 await c.query(`insert into public.tickers(symbol,name,start_price,approved,approved_at) values ('XTAL','XTAL Coin',2400,true,now()),('ROGUE','Rogue Coin',400,true,now()),('APHEX','Aphex Coin',1500,true,now()),('LOSI','LOSI Coin',5200,true,now())`);
 await c.query(`select xtal_private.admin_start_first_season(now()+interval '7 days')`);
 const uid=await addPlayer(c,'exit_player'); const other=await connect();
 const pools=(await c.query(`select ticker_id::text id from public.pools order by ticker_id`)).rows;
 for(const {id} of pools) {
  const bought=await trade(c,uid,id,'buy',100n); const held=BigInt(bought.coins);
  assert.equal(await tradeError(c,uid,id,'sell',held),'SELL_COOLDOWN');
  await new Promise(r=>setTimeout(r,1100));
  assert.equal(await tradeError(c,uid,id,'sell',held-1n),'BELOW_MINIMUM');
  const pool=(await c.query(`select cash::text,coins::text from public.pools where ticker_id=$1`,[id])).rows[0];
  const preview=evaluateTrade('sell',held,BigInt(pool.cash),BigInt(pool.coins),null,held,{feeBps:100n,minTrade:100n,maxTradePctBps:500n,maxTradeFloor:5000n});
  assert.equal(preview.code,'OK');assert.equal(preview.net,97n);
  const request=randomUUID();
  const once=(connection:typeof c)=>asUser(connection,uid,async()=>(await connection.query(`select public.execute_trade_once($1,$2,'sell',$3,$4) r`,[request,id,held.toString(),(preview.net*98n/100n).toString()])).rows[0].r);
  const both=await Promise.all([once(c),once(other)]);
  assert.equal(both.filter(r=>r.replayed).length,1);assert.deepEqual(both[0].execution,both[1].execution);
  assert.equal(both[0].execution.coins,held.toString());assert.equal(both[0].execution.net_cash,preview.net.toString());
  assert.equal(both[0].execution.holding_coins,'0');
  assert.equal((await c.query(`select count(*)::int n from public.ledger where user_id=$1 and ticker_id=$2 and type='sell'`,[uid,id])).rows[0].n,1);
  assert.equal(await tradeError(c,uid,id,'sell',held),'INSUFFICIENT_HOLDINGS');
  assert.equal((await c.query(`select code from xtal_private.evaluate_trade('sell',1,$1,$2,null,1)`,[pool.cash,pool.coins])).rows[0].code,'ZERO_OUTPUT');
  assert.deepEqual(await invariants(c),[]);
 }
});

test('prepared reverse patch restores the old minimum, refuses a second rollback, and can recover the candidate evaluator',async()=>{
 const c=await connect();
 const original=(await c.query(`select pg_get_functiondef('xtal_private.evaluate_trade(text,bigint,bigint,bigint,bigint,bigint)'::regprocedure) d`)).rows[0].d;
 const rollback=readFileSync(new URL('../scripts/rollback-sell-all.sql',import.meta.url),'utf8');
 try {
  await c.query(rollback);
  assert.equal((await c.query(`select code from xtal_private.evaluate_trade('sell',19025,150099,28827128,null,19025)`)).rows[0].code,'BELOW_MINIMUM');
  await assert.rejects(c.query(rollback),/unexpected evaluate_trade/);await c.query('rollback');
 } finally {await c.query(original);}
 assert.equal((await c.query(`select code from xtal_private.evaluate_trade('sell',19025,150099,28827128,null,19025)`)).rows[0].code,'OK');
});
