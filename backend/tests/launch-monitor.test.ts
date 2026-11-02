import {test,after} from 'node:test';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {connect,closeAll,freshSeason} from './helpers.ts';
after(closeAll);
test('launch monitor runs read-only and never invokes reset, cleanup, admission or scheduler repair',async()=>{
 const c=await connect();await freshSeason(c,4);
 const source=readFileSync(new URL('../scripts/launch-monitor.sql',import.meta.url),'utf8');
 const before=(await c.query(`select count(*)::int n from public.ledger`)).rows[0].n;
 await c.query(source);
 assert.equal((await c.query(`select count(*)::int n from public.ledger`)).rows[0].n,before);
 assert.match(source,/begin read only/);
});
