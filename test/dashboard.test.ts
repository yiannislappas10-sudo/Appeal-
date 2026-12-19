import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {startDashboard} from '../src/dashboard.js';
import {validatePanel,validateSettings,checkCommandRole,messageTemplate} from '../src/dashboard-rules.js';
const role='123456789012345678',cat='223456789012345678';
const p={title:'Appeal',description:'Describe',button_label:'Open',welcome:'Welcome',question:'Why?',color:0x142744,category_id:cat,staff_roles:[role],max_open:1,cooldown:300,require_claim:false,active:true,channel_prefix:'appeal',image_url:'https://example.org/a.png'};
const cfg={guild_id:cat,manager_roles:[role],archive_channel:null,archive_category:null,quorum:2,threshold:51,vote_hours:24};
test('panel editor validates all bounded fields and rejects dangerous image schemes',()=>{
 assert.equal(validatePanel(p).color,0x142744);assert.throws(()=>validatePanel({...p,image_url:'javascript:alert(1)'}));assert.throws(()=>validatePanel({...p,staff_roles:[]}));assert.throws(()=>validatePanel({...p,channel_prefix:'../open'}));assert.throws(()=>validatePanel({...p,max_open:999}));
});
test('settings enforce ranges, allowlisted commands and message fields',()=>{
 const data=validateSettings({...cfg,message_templates:{opened_title:'Welcome',arbitrary:'bad'},command_roles:{vote:[role],arbitrary:[role]}});assert.deepEqual(data.command_roles,{vote:[role]});assert.deepEqual(data.message_templates,{opened_title:'Welcome'});assert.throws(()=>validateSettings({...cfg,threshold:50}));
});
test('command role restrictions never grant non-manager implicit roles',()=>{
 const config={...cfg,command_roles:{vote:[role]}};assert.equal(checkCommandRole(config,'vote',[],false),false);assert.equal(checkCommandRole(config,'vote',[role],false),true);assert.equal(checkCommandRole(config,'vote',[],true),true);assert.equal(checkCommandRole(config,'respond',[],false),true);
});
test('custom message interpolation does not evaluate arbitrary expressions',()=>assert.equal(messageTemplate({...cfg,message_templates:{closed_title:'Case {case} {secret}'}},'closed_title',{case:'0001'}),'Case 0001 {secret}'));
test('website never exposes case, settings, archive or audit routes without a session',async()=>{
 process.env.PORT='0';process.env.DASHBOARD_URL='https://appeal.example';delete process.env.DISCORD_CLIENT_SECRET;
 const fake={isReady:()=>true,user:{id:role}} as any;
 const server=startDashboard(fake,{} as any);
 await once(server,'listening');const addr=server.address() as {port:number};const url='http://127.0.0.1:'+addr.port;
 try{
  const root=await fetch(url);assert.equal(root.status,200);assert.match(await root.text(),/Appeal &amp; Sloth Control Panel/);assert.match(root.headers.get('content-security-policy')||'',/frame-ancestors 'none'/);
  assert.equal((await fetch(url+'/sloth',{redirect:'manual'})).headers.get('location'),'/auth/login?return=sloth');
  assert.equal((await fetch(url+'/sloth/api/verification')).status,401);
  assert.equal((await fetch(url+'/sloth/api/verification/bot',{method:'POST',body:'{}'})).status,404);
  assert.equal((await fetch(url+'/sloth/app.js')).status,200);
  const me=await (await fetch(url+'/api/me')).json();assert.equal(me.authenticated,false);assert.equal(me.oauthReady,false);
  for(const path of ['/api/guilds','/api/guild/'+cat+'/overview','/api/guild/'+cat+'/case/1','/api/guild/'+cat+'/archive/1','/api/guild/'+cat+'/audit'])assert.equal((await fetch(url+path)).status,401);
  assert.equal((await fetch(url+'/api/guild/'+cat+'/settings',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})).status,401);
  const login=await fetch(url+'/auth/login',{redirect:'manual'});assert.equal(login.headers.get('location'),'/?auth=setup');
  const callback=await fetch(url+'/auth/callback?code=bad&state=bad',{redirect:'manual'});assert.equal(callback.headers.get('location'),'/?auth=failed');
  assert.equal((await fetch(url+'/health')).status,200);
 }finally{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));}
});
test('multi-type opener supports buttons and dropdown, separate questions, and extra templates',async()=>{
 const {opener}=await import('../src/ui.js');
 const b={mode:'both',routes:[{id:'ban',label:'Ban',style:1,category_id:cat,questions:[{label:'Why?',required:true,long:true},{label:'Evidence?',required:false,long:false}]},{id:'mute',label:'Mute',style:2,questions:[{label:'Explain',required:true,long:true}]}],extras:[{id:'rules',kind:'info',label:'Rules',value:'Be respectful',style:2},{id:'site',kind:'link',label:'Website',value:'https://example.org',style:2}]};
 const validated=validatePanel({...p,builder:b});
 const payload=opener({...p,...validated,id:'1',guild_id:cat,channel_id:null,message_id:null});
 const components=payload.components[0].components as any[];
 assert.ok(components.some(c=>c.type===12&&c.items[0].media.url===p.image_url));
 assert.ok(components.some(c=>c.components?.some((x:any)=>x.custom_id==='open:1:ban')));
 assert.ok(components.some(c=>c.components?.some((x:any)=>x.custom_id==='open-select:1'&&x.options.length===2)));
 assert.ok(components.some(c=>c.components?.some((x:any)=>x.url==='https://example.org')));
 assert.throws(()=>validatePanel({...p,builder:{...b,routes:[{...b.routes[0],questions:Array(6).fill(b.routes[0].questions[0])}]}}));
 assert.throws(()=>validatePanel({...p,builder:{...b,extras:[{...b.extras[1],value:'javascript:alert(1)'}]}}));
});
test('owner outranks delegated co-owner; delegation is scoped to the current guild configuration',async()=>{
 const {managementTier,canOverrideVerdict}=await import('../src/dashboard-rules.js');
 const owner='333333333333333333',deputy='1392062642453090344';
 assert.equal(managementTier(owner,owner,false,[],{...cfg,co_owner_id:deputy}),'owner');
 assert.equal(managementTier(deputy,owner,false,[],{...cfg,co_owner_id:deputy}),'co-owner');
 assert.equal(managementTier(deputy,owner,false,[],cfg),'reviewer');
 assert.equal(managementTier(deputy,owner,false,[],{...cfg,co_owner_id:null}),'reviewer');
 assert.equal(canOverrideVerdict(deputy,owner,owner),false);
 assert.equal(canOverrideVerdict(owner,owner,deputy),true);
 assert.equal(canOverrideVerdict(deputy,owner,null),true);
});
test('primary owner is scoped to an existing selected server and overrides lower tiers',async()=>{
 const {ownerGuild,managementTier,canOverrideVerdict,canManageCase}=await import('../src/dashboard-rules.js');
 const owner='1441030741998702592',other='333333333333333333';
 assert.equal(ownerGuild([{id:'first',ownerId:other}],owner),'first');
 assert.equal(ownerGuild([{id:'first',ownerId:other},{id:'second',ownerId:other}],owner),undefined);
 assert.equal(ownerGuild([{id:'first',ownerId:owner},{id:'second',ownerId:other}],owner),'first');
 assert.equal(ownerGuild([{id:'first',ownerId:owner}],owner,'second'),undefined);
 assert.equal(managementTier(owner,other,false,[],{...cfg,primary_owner_id:owner}),'owner');
 assert.equal(managementTier(owner,other,false,[],cfg),'reviewer');
 assert.equal(canOverrideVerdict(other,other,owner,owner),false);
 assert.equal(canOverrideVerdict(owner,other,other,owner),true);
 assert.equal(canManageCase('owner',false,owner,owner),true);
 assert.equal(canManageCase('co-owner',true,owner,owner),false);
});
test('multiple co-owners preserve existing access and owner precedence',async()=>{
 const {coOwnerIds,managementTier,canOverrideVerdict}=await import('../src/dashboard-rules.js');
 const owner='1441030741998702592',a='1392062642453090344',b='901910875584204850';
 const old={...cfg,co_owner_id:a};assert.deepEqual(coOwnerIds(old),[a]);
 const next={...old,co_owner_ids:[a,b],primary_owner_id:owner};
 for(const id of [a,b])assert.equal(managementTier(id,owner,false,[],next),'co-owner');
 assert.equal(managementTier(owner,owner,false,[],next),'owner');
 assert.equal(managementTier(a,owner,false,[],{...next,co_owner_ids:[b]}),'reviewer');
 assert.equal(canOverrideVerdict(b,owner,owner,owner),false);
});

test('workflow configuration validates delays and filters decision templates',()=>{
 const v=validateSettings({...cfg,decision_templates:{accept:'Welcome back',deny:'Not eligible',other:'ignore'},workflow:{inactivity:true,warn_hours:12,close_hours:24,reminder_minutes:15}});
 assert.deepEqual(v.decision_templates,{accept:'Welcome back',deny:'Not eligible'});
 assert.deepEqual(v.workflow,{inactivity:true,warn_hours:12,close_hours:24,reminder_minutes:15});
 assert.throws(()=>validateSettings({...cfg,workflow:{warn_hours:24,close_hours:12}}));
 assert.equal(validateSettings(cfg).workflow.inactivity,false);
});
test('optional ban section divider creates separate menu bars and preserves image and all routes',async()=>{
 const {opener}=await import('../src/ui.js'),{groupRoutes}=await import('../src/panel-builder.js');
 const routes=[{id:'one',label:'Discord ban',punishment_type:'ban',style:1,questions:[{label:'Why?',required:true,long:true}]},{id:'two',label:'Timeout',punishment_type:'timeout',style:2,questions:[{label:'Why?',required:true,long:true}]},{id:'three',label:'In-game ban',punishment_type:'game-ban',style:3,questions:[{label:'Why?',required:true,long:true}]}];
 const validated=validatePanel({...p,builder:{mode:'both',split_bans:true,routes,extras:[]}});
 assert.equal(validated.builder?.split_bans,true);
 assert.deepEqual(groupRoutes(validated.builder!).map(g=>g.routes.map(r=>r.id)),[['one','three'],['two']]);
 const components=opener({...p,...validated,id:'1',guild_id:cat,channel_id:null,message_id:null}).components[0].components as any[];
 assert.ok(components.some(c=>c.type===12&&c.items[0].media.url===p.image_url));
 assert.ok(components.some(c=>c.type===10&&c.content==='**Ban appeals**'));
 assert.ok(components.some(c=>c.type===10&&c.content==='**Other punishments**'));
 assert.ok(components.filter(c=>c.type===14).length>=3);
 assert.deepEqual(components.flatMap(c=>c.components||[]).filter(c=>c.type===3).map(c=>[c.custom_id,c.options.map((o:any)=>o.value)]),[['open-select:1:ban',['one','three']],['open-select:1:other',['two']]]);
 assert.equal(groupRoutes({...validated.builder!,split_bans:false}).length,1);
 assert.equal(groupRoutes({...validated.builder!,routes:[validated.builder!.routes[0]]}).length,1);
 assert.throws(()=>validatePanel({...p,builder:{mode:'both',split_bans:'yes',routes,extras:[]}}));
});
