import test from 'node:test';
import assert from 'node:assert/strict';
import {slothRoute,forwardSloth} from '../src/sloth-gateway.js';

test('gateway permits human dashboard actions but never bot/webhook routes',()=>{
 assert.ok(slothRoute('/api/verification/decide','POST'));
 assert.equal(slothRoute('/api/tasks','PATCH'),false);assert.ok(slothRoute('/api/automod','PUT'));assert.equal(slothRoute('/api/automod/bot','POST'),false);
 for(const path of ['/api/verification/bot','/api/discord-log','/auth/bridge','/api/moderation/..','/api/settings/','/api/__proto__'])assert.equal(slothRoute(path,'POST'),false);
 assert.equal(slothRoute('/api/moderation','GET'),false);
});
test('gateway builds a fixed HTTPS request with service auth and forwards JSON only',async()=>{
 const input={pathname:'/api/verification/decide',search:'?x=1',method:'POST',secret:'test-only-key',userId:'123456789012345678',body:{decision:'approved'}};
 const fn=async(url:URL|RequestInfo,opts?:RequestInit)=>{
  assert.equal(String(url),'https://sloth-website-production.up.railway.app/api/verification/decide?x=1');
  assert.equal(opts?.redirect,'error');
  const headers=new Headers(opts?.headers);
  assert.equal(headers.get('Authorization'),'Bearer test-only-key');
  assert.equal(headers.get('X-Control-Panel-User'),input.userId);
  assert.equal(headers.get('Cookie'),null);
  assert.equal(opts?.body,JSON.stringify(input.body));
  return new Response(JSON.stringify({ok:true}),{status:200,headers:{'Content-Type':'application/json','Set-Cookie':'should-not-forward'}});
 };
 assert.deepEqual(await forwardSloth(input,fn as typeof fetch),{status:200,data:{ok:true}});
 await assert.rejects(forwardSloth({...input,pathname:'/api/discord-log'},fn as typeof fetch));
 await assert.rejects(forwardSloth(input,async()=>new Response('<html/>')));
});
