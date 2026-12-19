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
import {winningAction,votePreset} from '../src/auto-unban.js';
import {validateBuilder} from '../src/panel-builder.js';
test('typed routes accept only their own winning preset, with explicit manual opt-out',()=>{
 const votes=[{choice:'accept'},{choice:'accept'}];
 for(const type of ['ban','mute','timeout','jail','kick'] as const){
  const options=votePreset(type)!;
  assert.equal(winningAction(type,options,votes,2,51),type);
  assert.equal(winningAction(type,options,votes,3,51),null);
  assert.equal(winningAction(type,options,[{choice:'accept'},{choice:'deny'}],2,51),null);
 }
 assert.equal(winningAction('jail',{accept:'Unban',deny:'Keep ban'},votes,2,51),null);
 assert.equal(winningAction('manual',{accept:'Unban',deny:'Keep ban'},votes,2,51),null);
 const route={id:'a',label:'Jail appeal',style:1,questions:[{label:'Why?',required:true,long:true}],punishment_type:'jail'};
 assert.equal(validateBuilder({mode:'both',routes:[route],extras:[]})?.routes[0].punishment_type,'jail');
 assert.throws(()=>validateBuilder({mode:'buttons',routes:[{...route,punishment_type:'admin'}],extras:[]}));
});
test('non-invite action accepts signed resolution without invite',async()=>{
 const input={sourceGuildId:APPEAL_GUILD,caseId:'1',roundId:'2',userId:'111111111111111111',action:'jail' as const};
 const r=await executeSlothUnban(input,'test',async(_url,init)=>{
  assert.equal(JSON.parse(String(init?.body)).action,'jail');
  return new Response(JSON.stringify({status:'ready'}),{status:200});
 });
 assert.equal(r.status,'ready');
});
import {autoAppealQuorum,configuredAction} from '../src/auto-unban.js';
test('one authorized affirmative vote suffices for automatic appeals, ties and manual votes stay manual',()=>{
 for(const type of ['ban','mute','timeout','jail','kick'] as const){
  const options=votePreset(type)!;
  const quorum=autoAppealQuorum(type,options,2,APPEAL_GUILD);
  assert.equal(quorum,1);
  assert.equal(winningAction(type,options,[{choice:'accept'}],quorum,51),type);
  assert.equal(winningAction(type,options,[{choice:'accept'},{choice:'deny'}],quorum,51),null);
  assert.equal(winningAction(type,options,[],quorum,51),null);
 }
 assert.equal(autoAppealQuorum('manual',{accept:'Yes',deny:'No'},2,APPEAL_GUILD),2);
 assert.equal(autoAppealQuorum('ban',votePreset('ban')!,2,'another-guild'),2);
 assert.equal(configuredAction(null,{accept:'Unban',deny:'Keep ban'}),'ban');
});
import {gameBanType} from '../src/auto-unban.js';
test('in-game ban routes are separate from Discord bans, and never reach Sloth',async()=>{
 const options=votePreset('game-ban')!;
 assert.equal(gameBanType('ban','🎮 In-Game Ban Appeal'),'game-ban');
 assert.equal(gameBanType(null,'Ingame Ban Appeal'),'game-ban');
 assert.equal(gameBanType('ban','Discord ban'),'ban');
 assert.equal(gameBanType('ban','Discord Ban / In-game Ban'),'ban');
 assert.equal(gameBanType('mute','In-game ban'),'mute');
 assert.equal(winningAction('game-ban',options,[{choice:'accept'}],1,51),'game-ban');
 assert.equal(winningAction('game-ban',options,[{choice:'deny'}],1,51),null);
 assert.equal(autoAppealQuorum('game-ban',options,2,APPEAL_GUILD),1);
 const r={id:'a',label:'In-game ban',style:1,questions:[{label:'Why?',required:true,long:true}],punishment_type:'game-ban'};
 assert.equal(validateBuilder({mode:'buttons',routes:[r],extras:[]})?.routes[0].punishment_type,'game-ban');
 let called=false;
 await assert.rejects(executeSlothUnban({sourceGuildId:APPEAL_GUILD,caseId:'1',roundId:'2',userId:'111111111111111111',action:'game-ban' as never},'test',async()=>{called=true;return new Response('{}');}),/must never be sent to Sloth/);
 assert.equal(called,false);
});
