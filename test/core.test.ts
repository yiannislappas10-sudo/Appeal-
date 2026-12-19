import test from 'node:test';
import assert from 'node:assert/strict';
import {PermissionFlagsBits as P} from 'discord.js';
import {tally,canReview,channelName,parseIds,cleanName} from '../src/core.js';
import {overwrites,header,opener,card} from '../src/ui.js';
import {commands,commandAction} from '../src/commands.js';
import {serial,type Ticket,type Panel} from '../src/db.js';
const t={id:'1',guild_id:'guild',owner_id:'appellant',participants:['guest'],status:'open',claimed_by:null,locked:false,waiting:false,escalated:false,priority:'Normal',custom_name:null,answer:'test',panel_id:'1',channel_id:'channel',header_id:'header',close_reason:null,verdict:null,verdict_reason:null,created_at:new Date(),closed_at:null} satisfies Ticket;
const p={id:'1',guild_id:'guild',title:'Appeal',description:'Open a ticket',button_label:'Open',color:1,welcome:'Welcome',question:'Reason?',category_id:'category',staff_roles:['staff'],max_open:1,cooldown:300,require_claim:false,channel_id:null,message_id:null,active:true} satisfies Panel;
const perms=(ticket:Ticket)=>overwrites('guild','bot',ticket,p,['manager']);
const get=(ticket:Ticket,id:string)=>perms(ticket).find(o=>o.id===id);
test('default everyone denies view; explicit reviewer, owner and guest only',()=>{
 assert.ok(get(t,'guild').deny.includes(P.ViewChannel));
 for(const id of ['appellant','guest','staff','manager','bot'])assert.ok(get(t,id).allow.includes(P.ViewChannel));
 assert.equal(get(t,'stranger'),undefined);
});
test('lock prevents participant messages, not reviewer messages',()=>{
 const locked={...t,locked:true};assert.ok(get(locked,'appellant').deny.includes(P.SendMessages));assert.ok(get(locked,'guest').deny.includes(P.SendMessages));assert.ok(get(locked,'staff').allow.includes(P.SendMessages));
});
test('closed, closing and deleted cases deny participants and omit staff',()=>{
 for(const status of ['closed','closing','deleted']){const c={...t,status};assert.equal(get(c,'staff'),undefined);assert.ok(get(c,'appellant').deny.includes(P.ViewChannel));assert.ok(get(c,'guest').deny.includes(P.ViewChannel));assert.ok(get(c,'manager').allow.includes(P.ViewChannel));}
});
test('removed participant loses explicit access',()=>assert.equal(get({...t,participants:[]},'guest'),undefined));
test('role based privilege, appellant conflict',()=>{assert.equal(canReview(false,['staff'],['staff'],'staffer','appellant'),true);assert.equal(canReview(false,[],['staff'],'guest','appellant'),false);assert.equal(canReview(true,['staff'],['staff'],'appellant','appellant'),false);});
test('majority, quorum and abstentions',()=>{assert.equal(tally([{choice:'accept'}],2,51).recommendation,null);assert.equal(tally([{choice:'accept'},{choice:'abstain'}],2,51).recommendation,'accept');assert.equal(tally([{choice:'accept'},{choice:'deny'}],2,51).recommendation,null);assert.equal(tally([{choice:'accept'},{choice:'accept'},{choice:'deny'}],2,75).recommendation,null);});
test('abstentions alone never decide',()=>assert.equal(tally([{choice:'abstain'},{choice:'abstain'}],2,51).recommendation,null));
test('channel naming is deterministic and sanitized',()=>{assert.equal(channelName(t),'🟢・appeal-0001');assert.equal(channelName({...t,locked:true}),'🔒・appeal-0001');assert.equal(channelName({...t,status:'closed',locked:true}),'🔴・appeal-0001');assert.equal(channelName({...t,custom_name:'HELLO _ world'}),'🟢・hello-world-0001');});
test('IDs are validated and deduplicated',()=>{const id='123456789012345678';assert.deepEqual(parseIds(id+' <@&'+id+'>'),[id]);assert.throws(()=>parseIds('everyone'));assert.equal(cleanName('../../secret'),'_.._secret');});
test('Components V2 opener and header have container and no allowed mentions',()=>{for(const panel of [opener(p),header(t,p),card('x','y')]){assert.equal(panel.components[0].type,17);assert.deepEqual(panel.allowedMentions.parse,[]);}});
test('four grouped slash commands preserve every action and valid Discord subcommand options',()=>{
 assert.deepEqual(commands.map(c=>c.name),['ticket-manager','ticket','vote','archive']);
 const actions=commands.flatMap(c=>(c.options||[]).map(o=>commandAction(c.name,o.name)));
 assert.equal(new Set(actions).size,actions.length);
 for(const action of ['manage','respond','claim','unclaim','transfer','add','remove','close','force-close','reopen','lock','unlock','export','delete','rename','priority','note','escalate','ticket-info','ticket-history','move','opinion','opinions','vote-start','vote','vote-results','vote-end','recuse','verdict','archive-attachment'])assert.ok(actions.includes(action),action);
 for(const c of commands){assert.ok((c.options||[]).length<=25);assert.equal(new Set((c.options||[]).map(o=>o.name)).size,(c.options||[]).length);}
 assert.equal(commandAction('vote','cast'),'vote');assert.equal(commandAction('archive','delete'),'delete');assert.equal(commandAction('ticket','force-close'),'force-close');
 const force:any=commands.find(c=>c.name==='ticket')?.options?.find(o=>o.name==='force-close');assert.equal(force.options[0].name,'reason');assert.equal(force.options[0].required,true);assert.equal(force.options[1].name,'case');assert.equal(force.options[1].required,false);
});
test('same-ticket mutations are serialized even after error',async()=>{const order:number[]=[];const a=serial('x',async()=>{order.push(1);await new Promise(r=>setTimeout(r,5));order.push(2);throw Error('test');});const b=serial('x',async()=>order.push(3));await assert.rejects(a);await b;assert.deepEqual(order,[1,2,3]);});
test('delegated co-owner receives member-level ticket access except in their own appeal',()=>{
 const deputy='deputy';
 for(const status of ['open','closed']){const o=overwrites('guild','bot',{...t,status},p,['manager'],deputy).find(x=>x.id===deputy);assert.equal(o.type,1);assert.ok(o.allow.includes(P.ViewChannel));}
 const own=overwrites('guild','bot',{...t,owner_id:deputy,status:'closed'},p,['manager'],deputy).find(x=>x.id===deputy);assert.ok(own.deny.includes(P.ViewChannel));
 assert.equal(overwrites('guild','bot',t,p,['manager'],null).find(x=>x.id===deputy),undefined);
});
test('configured primary owner has explicit access to all case channels, including own test case',()=>{
 const o=overwrites('guild','bot',{...t,status:'closed',owner_id:'primary'},p,['manager'],null,'primary').find(x=>x.id==='primary');
 assert.equal(o.type,1);assert.ok(o.allow.includes(P.ViewChannel));
});

test('missing-channel force close transcript is clearly partial and keeps original answer',async()=>{
 const {missingChannelTranscript}=await import('../src/archive.js');
 const text=missingChannelTranscript(t,'Channel deleted');
 assert.match(text,/PARTIAL ARCHIVE/);assert.match(text,/could not be recovered/);assert.match(text,/Original answer: test/);assert.match(text,/Closing reason: Channel deleted/);
});
test('multiple co-owners retain independent channel access',()=>{
 const ids=['a','b'];for(const status of ['open','closed']){const permissions=overwrites('guild','bot',{...t,status},p,['manager'],ids,'primary');for(const id of ids)assert.ok(permissions.find(x=>x.id===id).allow.includes(P.ViewChannel));}
 const revoked=overwrites('guild','bot',t,p,['manager'],['b'],'primary');assert.equal(revoked.find(x=>x.id==='a'),undefined);
});
test('voting hides opener and guests even if they have explicit management grants, and restores normal access',()=>{
 const hidden={...t,voting:true};const o=overwrites('guild','bot',hidden,p,['manager'],['guest'],'appellant');
 for(const id of ['appellant','guest']){const entry=o.find(x=>x.id===id);assert.ok(entry.deny.includes(P.ViewChannel));assert.equal(entry.allow,undefined);}
 for(const id of ['staff','manager','bot'])assert.ok(o.find(x=>x.id===id).allow.includes(P.ViewChannel));
 const restored={...hidden,voting:false};assert.ok(get(restored,'appellant').allow.includes(P.ViewChannel));assert.ok(get(restored,'guest').allow.includes(P.ViewChannel));
});
test('simple poll options have distinct labels, optional third choice and stable stop command',async()=>{
 const {pollOptions,displayedPollOptions}=await import('../src/core.js');
 assert.deepEqual(pollOptions({question:'Unban?',accept:'Unban',deny:'Keep banned'}),{question:'Unban?',options:{accept:'Unban',deny:'Keep banned'}});
 assert.throws(()=>pollOptions({accept:'Yes',deny:'yes'}),/different/);
 assert.equal(pollOptions({reduce:'Reduce'}).options.reduce,'Reduce');
 assert.equal(Object.keys(displayedPollOptions(null)).length,4);
 assert.equal(commandAction('vote','stop'),'vote-end');
});
test('poll duration accepts minutes, hours, and days and rejects invalid or unbounded values',async()=>{
 const {pollMinutes}=await import('../src/core.js');
 assert.equal(pollMinutes('30m'),30);
 assert.equal(pollMinutes('2h'),120);
 assert.equal(pollMinutes('1h 30m'),90);
 assert.equal(pollMinutes('1d'),1440);
 assert.equal(pollMinutes('7d'),10080);
 assert.equal(pollMinutes('15'),15);
 assert.equal(pollMinutes(null,1440),1440);
 for(const v of ['0m','-1h','8d','1.5h','1h 2h','abc','Infinity','',0,{},'9999999999999999999999m'])assert.throws(()=>pollMinutes(v));
 assert.equal(commandAction('vote','time'),'vote-time');
 const vote:any=commands.find(c=>c.name==='vote');assert.ok(vote.options.find((x:any)=>x.name==='start').options.some((x:any)=>x.name==='duration'));
 assert.ok(vote.options.find((x:any)=>x.name==='time').options[0].required);
});
test('appellant timeframe notice includes an exact localizable deadline and never discloses vote details',async()=>{
 const {appealTimingNotice}=await import('../src/core.js');const deadline=new Date('2026-12-19T13:00:00Z'),ts=Math.floor(deadline.getTime()/1000);
 const notice=appealTimingNotice('12',deadline);assert.match(notice.body,/appeal #0012/);assert.ok(notice.body.includes('<t:'+ts+':F>'));assert.ok(notice.body.includes('<t:'+ts+':R>'));assert.match(notice.body,/expect a response/);assert.doesNotMatch(notice.body,/vot(?:e|ing)|unban|voter/i);
 assert.match(appealTimingNotice('12',deadline,true).title,/updated/i);
});

test('ticket archives omit poll results and keep readable ticket conversation',async()=>{
 const {archiveComponentText,cleanTranscript}=await import('../src/archive.js');
 const response=card('Staff response','Please send evidence.').components;
 const poll=card('Vote #3','Unban: 2',[{type:1,components:[{type:2,custom_id:'poll:accept:1:3'}]}]).components;
 assert.equal(archiveComponentText(response),'## Staff response\nPlease send evidence.');
 assert.equal(archiveComponentText(poll),null);
 assert.equal(archiveComponentText(header(t,p).components),null);
 const old=['APPEAL #0001','Archive reason: Vote #3 ended. Unban: 2 | Keep ban: 0. Recommendation: Unban. This is a vote-end snapshot, not an automatic verdict.','Original answer: My explanation','','MESSAGES (visible history)','','[2026-12-19T13:00:00.000Z] Appellant (1): Hello','','[2026-12-19T13:01:00.000Z] Moonie (2): ','Components: '+JSON.stringify(response),'','[2026-12-19T13:02:00.000Z] Moonie (2): ','Components: '+JSON.stringify(poll)].join('\n');
 const cleaned=cleanTranscript(old);assert.match(cleaned,/My explanation/);assert.match(cleaned,/Hello/);assert.match(cleaned,/Please send evidence/);assert.doesNotMatch(cleaned,/Vote #3|Unban: 2|Recommendation:|Components:/);
 const newText='MESSAGES (conversation)\n\n[2026-12-19T13:00:00.000Z] Member (1): My own text\nComponents: '+JSON.stringify(poll);
 assert.equal(cleanTranscript(newText),newText);
});
