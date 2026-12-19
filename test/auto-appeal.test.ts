import test from 'node:test';
import assert from 'node:assert/strict';
import {automationConfig,eligibleAutoVote,deadlineDecision,slothUnban,moonieBotDM} from '../src/auto-appeal.js';
const sourceGuild='111111111111111111',targetGuild='222222222222222222',human='333333333333333333';
const env={APPEAL_AUTO_SOURCE_GUILD_ID:sourceGuild,APPEAL_AUTO_TARGET_GUILD_ID:targetGuild,APPEAL_UNBAN_SECRET:'secret',MOONIE_USER_ID:human};
test('automation requires explicit source, target and Moonie configuration',()=>{
 assert.equal(automationConfig({}),null);
 assert.equal(automationConfig({...env,APPEAL_AUTO_TARGET_GUILD_ID:''}),null);
 assert.equal(automationConfig({...env,MOONIE_BOT_TOKEN:'token'}),null);
 assert.ok(automationConfig(env));
});
test('only manager-started binary unban polls can enforce',()=>{
 const options={accept:'Unban',deny:'Keep ban'};
 assert.equal(eligibleAutoVote(options,true,false),true);
 assert.equal(eligibleAutoVote(options,false,false),false);
 assert.equal(eligibleAutoVote({...options,reduce:'Reduce'},true,false),false);
 assert.equal(eligibleAutoVote(options,true,true),false);
});
test('quorum, threshold and ties are respected',()=>{
 assert.equal(deadlineDecision([{choice:'accept'}],2,51),null);
 assert.equal(deadlineDecision([{choice:'accept'},{choice:'deny'}],2,51),null);
 assert.equal(deadlineDecision([{choice:'accept'},{choice:'accept'}],2,51),'accept');
 assert.equal(deadlineDecision([{choice:'deny'},{choice:'deny'}],2,51),'deny');
});
test('Sloth must confirm before caller can proceed',async()=>{
 const config=automationConfig(env)!;
 let called=false;
 await slothUnban(config,human,'1','2',async(url,init)=>{called=true;assert.match(String(url),/api\/internal\/appeal-unban$/);assert.equal(JSON.parse(String(init?.body)).targetGuild,targetGuild);return new Response('{"ok":true}',{status:200});});
 assert.ok(called);
 await assert.rejects(slothUnban(config,human,'1','2',async()=>new Response('{"ok":false}',{status:502})));
});
test('Moonie uses bot credentials and opens a DM before sending',async()=>{
 const requests:string[]=[];
 await moonieBotDM('token',human,'invite',async(url,init)=>{
  requests.push(String(url));assert.equal((init?.headers as Record<string,string>).Authorization,'Bot token');
  return new Response(JSON.stringify({id:targetGuild}),{status:200});
 });
 assert.equal(requests.length,2);
 assert.match(requests[0],/users\/@me\/channels$/);
 assert.match(requests[1],/channels\/222222222222222222\/messages$/);
});
