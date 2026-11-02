import {after,test} from 'node:test';
import assert from 'node:assert/strict';
import {connect,closeAll,freshSeason,invariants} from './helpers.ts';
after(closeAll);
test('reset failure and retry preserve the configured safety expectation; resume remains invariant-checked',async()=>{
 const expectedHalt=process.env.XTAL_EXPECT_STICKY_HALT==='0'?'0':'1';
 const c=await connect();await freshSeason(c,4);
 await c.query(`update public.seasons set starts_at=now()-interval '2 hours',ends_at=now()-interval '1 second' where status='open'`);
 const definition=(await c.query(`select pg_get_functiondef('xtal_private.season_clock()'::regprocedure) d`)).rows[0].d;
 try {
  await c.query(`create or replace function xtal_private.season_clock() returns jsonb language plpgsql set search_path='' as $$begin raise exception 'SYNTHETIC_RESET_FAILURE';end$$`);
  const failed=(await c.query(`select xtal_private.run_job('season_clock') r`)).rows[0].r;
  assert.equal(failed.ok,false);assert.equal((await c.query(`select value::text v from public.config where key='TRADING_HALTED'`)).rows[0].v,expectedHalt);
 } finally {await c.query(definition);}
 const retry=(await c.query(`select xtal_private.run_job('season_clock') r`)).rows[0].r;
 assert.equal(retry.action,'reset');
 assert.equal((await c.query(`select value::text v from public.config where key='TRADING_HALTED'`)).rows[0].v,expectedHalt);
 assert.deepEqual(await invariants(c),[]);
 await c.query(`select xtal_private.admin_set_trading_halted(false)`);
 assert.equal((await c.query(`select value::text v from public.config where key='TRADING_HALTED'`)).rows[0].v,'0');
 assert.equal((await c.query(`select xtal_private.run_job('season_clock') r`)).rows[0].r.reason,'NOT_DUE');
});
