import {test} from 'node:test';
import assert from 'node:assert/strict';
import {operatorEnabled,operatorOrigin,operatorRequest} from '../lib/server/operator';

test('operator disabled by default and flags cannot activate it',async()=>{
  const prior=process.env.XTAL_OPERATOR_ENABLED;
  try {
    delete process.env.XTAL_OPERATOR_ENABLED;
    assert.equal(operatorEnabled(),false);
    const response=await operatorRequest(new Request('https://xtal.invalid/api/operator/inspect?operator=true',{method:'POST',headers:{'x-admin':'true'}}),'inspect');
    assert.equal(response.status,404);assert.match(response.headers.get('cache-control')!,/no-store/);
    process.env.XTAL_OPERATOR_ENABLED='1';assert.equal(operatorEnabled(),false);
    process.env.XTAL_OPERATOR_ENABLED='true';assert.equal(operatorEnabled(),true);
  } finally { if(prior===undefined)delete process.env.XTAL_OPERATOR_ENABLED;else process.env.XTAL_OPERATOR_ENABLED=prior; }
});
test('operator CSRF compares the full configured origin, not forwarded headers',()=>{
  const prior=process.env.XTAL_OPERATOR_ORIGIN;
  try {
    process.env.XTAL_OPERATOR_ORIGIN='https://xtal.invalid';
    const request=(origin?:string,site?:string)=>new Request('https://xtal.invalid/api/operator/inspect',{method:'POST',headers:{...(origin?{origin}:{}),...(site?{'sec-fetch-site':site}:{}),'x-forwarded-host':'attacker.invalid'}});
    assert.equal(operatorOrigin(request('https://xtal.invalid','same-origin')),true);
    for(const origin of [undefined,'http://xtal.invalid','https://attacker.invalid','https://xtal.invalid.attacker.invalid','null']) assert.equal(operatorOrigin(request(origin)),false);
    assert.equal(operatorOrigin(request('https://xtal.invalid','cross-site')),false);
    process.env.XTAL_OPERATOR_ORIGIN='https://xtal.invalid/';assert.equal(operatorOrigin(request('https://xtal.invalid')),false);
  } finally {if(prior===undefined)delete process.env.XTAL_OPERATOR_ORIGIN;else process.env.XTAL_OPERATOR_ORIGIN=prior;}
});
