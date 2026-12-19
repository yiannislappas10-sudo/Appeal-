import test from 'node:test';
import assert from 'node:assert/strict';
import {winningUnban,executeSlothUnban,APPEAL_GUILD} from '../src/auto-unban.js';
test('only an explicit winning unban with quorum triggers the automation',()=>{
 const opts={accept:'Unban',deny:'Keep ban'};
 const votes=[{choice:'accept'},{choice:'accept'}];
 assert.equal(winningUnban(opts,votes,2,51),true);
 assert.equal(winningUnban(opts,votes,3,51),false);
 assert.equal(winningUnban(opts,[{choice:'accept'},{choice:'deny'}],2,51),false);
 assert.equal(winningUnban({accept:'Accept appeal'},votes,2,51),false);
 assert.equal(winningUnban({accept:'Unban after 7 days'},votes,2,51),false);
});
test('unban requests are service-signed and accept only a Discord invite',async()=>{
 const i={sourceGuildId:APPEAL_GUILD,caseId:'1',roundId:'2',userId:'111111111111111111'};
 const result=await executeSlothUnban(i,'test-secret',async(url,init)=>{
  assert.match(String(url),/sloth-website-production/);assert.match((init!.headers as any)['X-Appeal-Signature'],/^[a-f0-9]{64}$/);assert.equal(JSON.parse(String(init!.body)).userId,i.userId);
  return new Response(JSON.stringify({status:'ready',invite:'https://discord.gg/oneuse'}),{status:200});
 });
 assert.equal(result.invite,'https://discord.gg/oneuse');
 await assert.rejects(executeSlothUnban(i,'test-secret',async()=>new Response(JSON.stringify({status:'ready',invite:'https://evil.example'}),{status:200})));
});
