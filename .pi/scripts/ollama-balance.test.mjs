import test from 'node:test';
import assert from 'node:assert/strict';
import { assessBalance, checkBalance } from './ollama-balance.mjs';

const now = '2026-12-12T21:00:00Z';
const fixture = (s,w,c=2.5)=>({included:{session:{remaining_percent:s,resets_at:"2026-12-13T01:00:00Z"},weekly:{remaining_percent:w,resets_at:"2026-12-14T01:00:00Z"}},purchased:{balance_usd:c}});
test('Legacy remaining percentage converted to used; exact 80% is blocked', () => {
  for (const [s,w,expected] of [[100,100,true],[20,100,false],[100,20,false],[20.1,21,true],[0,0,false]]) assert.equal(assessBalance(fixture(s,w),now).allowOllama,expected);
  assert.equal(assessBalance(fixture(75,40),now).weeklyUsedPercent,60);
});
test('Unknown or invalid quota fails closed, optional metadata stays unknown', () => {
  for (const data of [null,{},fixture(-1,100),fixture(100,101),fixture("100",100),{included:{balance_usd:60}}]) assert.equal(assessBalance(data,now).status,'unknown');
  const data = fixture(100,100); delete data.purchased; delete data.included.session.resets_at;
  const r = assessBalance(data,now); assert.equal(r.purchasedCreditUsd,null); assert.equal(r.sessionResetsAt,null); assert.equal(r.autoReload,'NOT_AVAILABLE');
});
test('Authenticated read only, missing key makes no network request', async () => {
  let calls=0;
  const opts={key:'fake-test-key',now,request:async(url,init)=>{calls++;assert.equal(url,'https://ollama.com/api/balance');assert.equal(init.method,'GET');assert.equal(init.headers.Authorization,'Bearer fake-test-key');assert.equal(init.redirect,'error');return {ok:true,json:async()=>fixture(90,80)};}};
  assert.equal((await checkBalance(opts)).allowOllama,true);
  assert.equal((await checkBalance({...opts,key:''})).allowOllama,false);
  assert.equal(calls,1);
});
test('HTTP errors, invalid JSON and network failures never expose credentials', async () => {
  for(const status of [401,403,429,503]){
    const r=await checkBalance({key:'fake-test-key',now,request:async()=>({ok:false,status,headers:{get:()=> '60'}})});
    assert.equal(r.allowOllama,false);assert.equal(r.reason,'balance_http_'+status);
    if(status===429)assert.equal(r.retryAfterSeconds,60);
  }
  for(const request of [async()=>{throw Error('fake-test-key');},async()=>({ok:true,json:async()=>{throw Error('fake-test-key');}})]){
    const r=await checkBalance({key:'fake-test-key',now,request});assert.equal(r.allowOllama,false);assert.ok(!JSON.stringify(r).includes('fake-test-key'));
  }
});
