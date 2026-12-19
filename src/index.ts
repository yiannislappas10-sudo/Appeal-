import {APPEAL_GUILD,winningAction,configuredAction,autoAppealQuorum,gameBanType,votePreset,executeSlothUnban,type AutoAction} from './auto-unban.js';
import {savePanelImage} from './panel-image.js';
import {createHash} from 'node:crypto';
import {getBuilder,groupRoutes} from './panel-builder.js';
import {Client,GatewayIntentBits,PermissionFlagsBits as P,ChannelType,MessageFlags,ButtonStyle,ModalBuilder,TextInputBuilder,TextInputStyle,ActionRowBuilder, type GuildMember,type Guild,type TextChannel} from 'discord.js';
import {init,pool,config,panelById,ticketById,query,one,audit,patch,serial,type Panel,type Ticket,type Config} from './db.js';
import {card,row,button,select,header,opener,overwrites,v2,privateV2} from './ui.js';
import {channelName,escapeText,parseIds,canReview,ticketNumber,tally,label,choices,pollOptions,pollMinutes,appealTimingNotice,displayedPollOptions,type PollOptions,type Choice} from './core.js';
import {commands,commandAction} from './commands.js';
import {startDashboard,type DashboardContext} from './dashboard.js';
import {messageTemplate,validatePanel,validateSettings,checkCommandRole,managementTier,canOverrideVerdict,snowflake,ownerGuild,canManageCase,coOwnerIds} from './dashboard-rules.js';
import {collectTranscript,collectMissingChannelTranscript,latestTranscript,managementRecord,archivedAttachment,cleanTranscript} from './archive.js';

const token=process.env.DISCORD_TOKEN;
if(!token||!process.env.DATABASE_URL){console.error('Set DISCORD_TOKEN and DATABASE_URL in Railway variables.');process.exit(1);}
const client=new Client({intents:[GatewayIntentBits.Guilds,GatewayIntentBits.GuildMessages,GatewayIntentBits.MessageContent]});
const noMentions={parse:[]};
function withFiles(payload:ReturnType<typeof card>,files:any[]){
 for(const f of files)payload.components[0].components.push({type:13,file:{url:'attachment://'+f.name}} as any);
 return {...payload,files};
}
const botId=()=>client.user!.id;
const err=(s:string):never=>{throw Error(s);};
const idOnly=(s:string)=>{if(!/^\d{1,20}$/.test(s))err('Enter a valid case/panel ID.');return s;};
const reply=async(i:any,title:string,body:string,controls:any[]=[],files:any[]=[])=>{
 const payload=withFiles(card(title,body,controls),files);
 if(i.deferred||i.replied)return i.editReply({...payload,flags:v2});
 return i.reply({...payload,flags:privateV2});
};
const defer=async(i:any)=>{if(!i.deferred&&!i.replied)await i.deferReply({flags:MessageFlags.Ephemeral});};
function modal(i:any,customId:string,title:string,fields:{id:string;label:string;value?:string;long?:boolean;max?:number;optional?:boolean}[]){
 const m=new ModalBuilder().setCustomId(customId).setTitle(title.slice(0,45));
 for(const f of fields){
  const input=new TextInputBuilder().setCustomId(f.id).setLabel(f.label.slice(0,45)).setStyle(f.long?TextInputStyle.Paragraph:TextInputStyle.Short).setMaxLength(f.max??1000).setRequired(!f.optional);
  if(f.value)input.setValue(f.value.slice(0,f.max??1000));
  m.addComponents(new ActionRowBuilder<TextInputBuilder>().addComponents(input));
 }
 return i.showModal(m);
}
const formVersion=(p:Panel)=>createHash('sha256').update(JSON.stringify(getBuilder(p))).digest('hex').slice(0,12);
const val=(i:any,k:string)=>i.fields.getTextInputValue(k).trim();
const s=(i:any,k:string)=>i.options.getString(k) as string|null;
const actor=(i:any)=>i.user.id as string;
async function context(i:any){
 if(!i.inGuild())err('This command works only in a server.');
 const g:Guild=i.guild??await client.guilds.fetch(i.guildId);
 const member=await g.members.fetch({user:actor(i),force:true});
 const cfg=await config(g.id);
 const tier=managementTier(member.id,g.ownerId,member.permissions.has(P.Administrator),[...member.roles.cache.keys()],cfg);const manager=tier!=='reviewer';
 return {g,member,cfg,manager,tier};
}
type Ctx=Awaited<ReturnType<typeof context>>;
const canForceClose=(c:Ctx)=>c.manager&&c.member.id===primaryOwnerId;
const forceCloseOnly=(c:Ctx)=>{if(!canForceClose(c))err('Only the primary owner can force close a ticket.');};
const managerOnly=(c:Ctx)=>{if(!c.manager)err('Management permission is required.');};
const reviewer=(c:Ctx,t:Ticket,p:Panel)=>!(t.voting&&(t.owner_id===c.member.id||t.participants.includes(c.member.id)))&&canManageCase(c.tier,canReview(c.manager,[...c.member.roles.cache.keys()],p.staff_roles,c.member.id,t.owner_id),c.member.id,t.owner_id);
const reviewerOnly=(c:Ctx,t:Ticket,p:Panel)=>{if(!reviewer(c,t,p)||(!c.manager&&t.status!=='open'))err('You are not an authorized reviewer for this case.');};
const openOnly=(t:Ticket)=>{if(t.status!=='open')err('This ticket is not open.');};
async function getPanel(guild:string,id:string){return await panelById(guild,idOnly(id))??err('Panel not found.');}
async function resolveTicket(i:any,c:Ctx,id?:string){
 const t=id?await ticketById(c.g.id,idOnly(id)):await one<Ticket>('SELECT * FROM tickets WHERE guild_id=$1 AND channel_id=$2',[c.g.id,i.channelId]);
 if(!t)err('Ticket not found. Use this inside a ticket or supply a case ID.');
 if(t!.voting&&(t!.owner_id===c.member.id||t!.participants.includes(c.member.id)))err('This case is currently hidden during voting.');
 const p=await getPanel(c.g.id,t!.panel_id);return {t:t!,p:{...p,category_id:t!.route_category||p.category_id}};
}
async function getChannel(g:Guild,t:Ticket,force=false):Promise<TextChannel>{
 if(!t.channel_id)err('Ticket channel is unavailable.');
 const ch=await g.channels.fetch(t.channel_id!,{force});
 if(ch?.type!==ChannelType.GuildText)err('Ticket channel is unavailable.');
 return ch as TextChannel;
}
async function category(g:Guild,id:string){const ch=await g.channels.fetch(id);if(ch?.type!==ChannelType.GuildCategory)err('Select a category ID from this server.');return id;}
async function textChannel(g:Guild,id:string){const ch=await g.channels.fetch(id);if(ch?.type!==ChannelType.GuildText)err('Select a text channel ID from this server.');return ch as TextChannel;}
async function roles(g:Guild,value:string,required=true){
 const ids=parseIds(value);
 if(required&&!ids.length)err('At least one staff role is required.');
 for(const id of ids){const r=await g.roles.fetch(id);if(!r||id===g.id)err('Staff roles must exist and cannot be @everyone.');}
 return ids;
}
async function validateCoOwner(c:Ctx,raw:unknown){if(raw===null||raw===undefined||raw==='')return null;const id=snowflake(raw);if(id===c.g.ownerId||id===c.cfg.primary_owner_id)err('The owner already has full authority.');const m=await c.g.members.fetch({user:id,force:true}).catch(()=>null);if(!m||m.user.bot)err('Co-owner must be a human member of this server.');return id;}
async function validateCoOwners(c:Ctx,raw:unknown){if(!Array.isArray(raw)||raw.length>15)err('Select up to 15 co-owners.');const ids=[...new Set((raw as unknown[]).map(snowflake))];for(const id of ids)if(!coOwnerIds(c.cfg).includes(id))await validateCoOwner(c,id);return ids;}
async function sync(c:Ctx,t:Ticket,p:Panel,rename=true){
 const ch=await getChannel(c.g,t);
 await ch.permissionOverwrites.set(overwrites(c.g.id,botId(),t,p,c.cfg.manager_roles,coOwnerIds(c.cfg),c.cfg.primary_owner_id),'Appeal access update');
 if(rename&&ch.name!==channelName(t))try{await ch.setName(channelName(t));}catch(e){console.warn('Channel name update failed',t.id);}
 if(t.header_id)try{await ch.messages.edit(t.header_id,{...header(t,p),flags:v2} as any);}catch{console.warn('Header update failed',t.id);}
 return ch;
}
async function setTicket(c:Ctx,t:Ticket,p:Panel,fields:Record<string,unknown>,action:string,detail='',syncUI=true){
 const next={...t,...fields} as Ticket;
 if(syncUI)await sync(c,next,p);
 const updated=await patch<Ticket>('tickets','id',t.id,fields);
 await audit(t.id,c.member.id,action,detail);
 return updated;
}
async function privateArchiveChannel(c:Ctx,id:string){
 const ch=await c.g.channels.fetch(id,{force:true});if(ch?.type!==ChannelType.GuildText)throw Error('Select a text channel ID from this server.');
 if(!ch.permissionOverwrites.cache.get(c.g.id)?.deny.has(P.ViewChannel)||ch.permissionsFor(c.g.roles.everyone)?.has(P.ViewChannel))err('Archive channel must deny View Channel to @everyone.');
 for(const o of ch.permissionOverwrites.cache.values()){
  if(!o.allow.has(P.ViewChannel))continue;
  if(o.id===botId()||c.cfg.manager_roles.includes(o.id))continue;
  if(o.type===1){const member=await c.g.members.fetch(o.id).catch(()=>null);if(member&&managementTier(member.id,c.g.ownerId,member.permissions.has(P.Administrator),[...member.roles.cache.keys()],c.cfg)!=='reviewer')continue;}
  err('Archive channel grants access to a non-management user or role.');
 }
 return ch;
}
async function register(){
 if(process.env.DISCORD_GUILD_ID)await (await client.guilds.fetch(process.env.DISCORD_GUILD_ID)).commands.set(commands);
 else await client.application!.commands.set(commands);
}
async function managerMenu(i:any,c:Ctx){
 managerOnly(c);
 return reply(i,'Ticket Manager','Create and publish ticket panels, manage access and configure private archives.',[
 row(button('manager:create','Create Ticket Opener',ButtonStyle.Primary),button('manager:list','Manage Ticket Openers')),
 row(button('manager:access','Permissions & Archives'),button('manager:voting','Voting Settings'))]);
}
async function panelList(i:any,c:Ctx){
 const panels=(await query('SELECT * FROM panels WHERE guild_id=$1 ORDER BY id DESC LIMIT 25',[c.g.id])).rows as Panel[];
 return reply(i,'Ticket Openers',panels.length?'Select a panel to edit or publish.':'No panels yet.',panels.length?[select('manager:pick','Select ticket opener',panels.map(p=>({label:p.title.slice(0,90)+' #'+p.id,value:p.id,description:p.active?'Enabled':'Disabled'}))),row(button('manager:create','Create Another'))]:[row(button('manager:create','Create Ticket Opener',ButtonStyle.Primary))]);
}
async function panelMenu(i:any,p:Panel){
 return reply(i,'Manage opener #'+p.id,escapeText(p.title)+'\n'+escapeText(p.description)+'\n\n**Category:** <#'+p.category_id+'>\n**Staff:** '+p.staff_roles.map(r=>'<@&'+r+'>').join(', ')+'\n**Published:** '+(p.channel_id?'<#'+p.channel_id+'>':'Not yet')+'\n**Enabled:** '+p.active,[
 row(button('panel:publish:'+p.id,'Publish',ButtonStyle.Primary),button('panel:preview:'+p.id,'Preview'),button('panel:edit:'+p.id,'Edit')),
 row(button('panel:style:'+p.id,'Appearance'),button('panel:rules:'+p.id,'Rules & Access'),button('panel:duplicate:'+p.id,'Duplicate')),
 row(button('panel:toggle:'+p.id,p.active?'Disable':'Enable',ButtonStyle.Secondary),button('manager:list','Back'))]);
}
async function managerAction(i:any,c:Ctx,action:string){
 managerOnly(c);
 if(action==='home')return managerMenu(i,c);
 if(action==='list')return panelList(i,c);
 if(action==='pick')return panelMenu(i,await getPanel(c.g.id,i.values[0]));
 if(action==='create')return modal(i,'form:create','Create Ticket Opener',[{id:'title',label:'Panel title',max:100},{id:'desc',label:'Panel description',long:true,max:1500},{id:'category',label:'Destination category ID',max:25},{id:'staff',label:'Staff role IDs (space separated)',max:400},{id:'question',label:'Opening question',max:200}]);
 if(action==='access')return modal(i,'form:access','Permissions and archives',[{id:'roles',label:'Management role IDs',value:c.cfg.manager_roles.join(' '),optional:true,max:400},{id:'channel',label:'Private archive channel ID (optional)',value:c.cfg.archive_channel||'',optional:true,max:25},{id:'category',label:'Archive category ID (optional)',value:c.cfg.archive_category||'',optional:true,max:25},...(c.tier==='owner'?[{id:'co_owner',label:'Co-owner IDs (space separated)',value:coOwnerIds(c.cfg).join(' '),optional:true,max:400}]:[])]);
 if(action==='voting')return modal(i,'form:voting','Voting settings',[{id:'quorum',label:'Minimum participation',value:String(c.cfg.quorum),max:4},{id:'threshold',label:'Majority percentage (51-100)',value:String(c.cfg.threshold),max:3},{id:'hours',label:'Vote duration in hours (1-168)',value:String(c.cfg.vote_hours),max:3}]);
}
async function panelAction(i:any,c:Ctx,action:string,id:string){
 managerOnly(c);const p=await getPanel(c.g.id,id);
 switch(action){
 case 'publish':return modal(i,'form:publish:'+id,'Publish ticket opener',[{id:'channel',label:'Text channel ID',value:p.channel_id||'',max:25}]);
 case 'preview':return i.reply({...opener(p),flags:privateV2}); // opening is rejected unless posted panel
 case 'edit':return modal(i,'form:edit:'+id,'Edit ticket opener',[{id:'title',label:'Title',value:p.title,max:100},{id:'desc',label:'Description',value:p.description,long:true,max:1500},{id:'welcome',label:'Welcome message',value:p.welcome,long:true,max:500},{id:'question',label:'Opening question',value:p.question,max:200}]);
 case 'style':return modal(i,'form:style:'+id,'Panel appearance',[{id:'label',label:'Button label',value:p.button_label,max:80},{id:'color',label:'Hex accent color',value:p.color.toString(16).padStart(6,'0'),max:7}]);
 case 'rules':return modal(i,'form:rules:'+id,'Panel rules',[{id:'category',label:'Destination category ID',value:p.category_id,max:25},{id:'staff',label:'Staff role IDs',value:p.staff_roles.join(' '),max:400},{id:'max',label:'Maximum open tickets (1-10)',value:String(p.max_open),max:2},{id:'cooldown',label:'Opening cooldown (seconds)',value:String(p.cooldown),max:6},{id:'claim',label:'Require claim? yes/no',value:p.require_claim?'yes':'no',max:3}]);
 case 'duplicate':{
 const clone=(await one<Panel>('INSERT INTO panels(guild_id,title,description,button_label,color,welcome,question,category_id,staff_roles,max_open,cooldown,require_claim,image_url,channel_prefix,builder) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *',[p.guild_id,p.title.slice(0,90)+' Copy',p.description,p.button_label,p.color,p.welcome,p.question,p.category_id,p.staff_roles,p.max_open,p.cooldown,p.require_claim,p.image_url,p.channel_prefix||'appeal',p.builder]))!;
 return panelMenu(i,clone);}
 case 'toggle':{const updated=await patch<Panel>('panels','id',p.id,{active:!p.active});await updatePublished(c,updated);return panelMenu(i,updated);}
 }
}
async function updatePublished(c:Ctx,p:Panel){
 if(!p.message_id||!p.channel_id)return;
 const ch=await c.g.channels.fetch(p.channel_id).catch(()=>null);
 if(ch?.type===ChannelType.GuildText)await ch.messages.edit(p.message_id,{...(p.active?opener(p):card(p.title,'This opener is disabled.')),flags:v2} as any).catch(()=>{});
}
function int(s:string,min:number,max:number){const n=Number(s);if(!/^\d+$/.test(s)||!Number.isInteger(n)||n<min||n>max)err('Expected an integer between '+min+' and '+max+'.');return n;}
async function forms(i:any,c:Ctx,action:string,id?:string,routeId?:string,version?:string){
 if(action==='open')return openTicket(i,c,id!,routeId,version);
 managerOnly(c);await defer(i);
 if(action==='create'){
 const cat=await category(c.g,val(i,'category'));const staff=await roles(c.g,val(i,'staff'));
 const p=(await one<Panel>('INSERT INTO panels(guild_id,title,description,category_id,staff_roles,question) VALUES($1,$2,$3,$4,$5,$6) RETURNING *',[c.g.id,val(i,'title'),val(i,'desc'),cat,staff,val(i,'question')]))!;
 return panelMenu(i,p);}
 if(action==='access'){
 const manager_roles=await roles(c.g,val(i,'roles'),false);
 if(JSON.stringify([...manager_roles].sort())!==JSON.stringify([...c.cfg.manager_roles].sort())&&c.tier!=='owner'&&c.tier!=='co-owner'&&!c.member.permissions.has(P.Administrator))err('Only the owner, co-owner or administrator can change management roles.');
 const archive_channel=val(i,'channel')||null,archive_category=val(i,'category')||null;
 const co_owner_ids=c.tier==='owner'&&i.fields.fields.has('co_owner')?await validateCoOwners(c,parseIds(val(i,'co_owner'))):coOwnerIds(c.cfg);
 const next={...c,cfg:{...c.cfg,manager_roles,archive_channel,archive_category,co_owner_ids}};
 if(archive_channel)await privateArchiveChannel(next,archive_channel);
 if(archive_category)await category(c.g,archive_category);
 const ownerChanged=JSON.stringify([...co_owner_ids].sort())!==JSON.stringify([...coOwnerIds(c.cfg)].sort());
 const changed=ownerChanged||JSON.stringify([...manager_roles].sort())!==JSON.stringify([...c.cfg.manager_roles].sort());
 const synced:{t:Ticket;p:Panel}[]=[];
 try{if(changed){const tickets=(await query("SELECT * FROM tickets WHERE guild_id=$1 AND status IN ('open','closed') AND channel_id IS NOT NULL",[c.g.id])).rows as Ticket[];
 for(const t of tickets){const p=await getPanel(c.g.id,t.panel_id);try{await serial('ticket:'+t.id,()=>sync(next,t,p,false));synced.push({t,p});}catch(e){if(Number((e as any)?.code)!==10003)throw e;}}}
 await patch<Config>('guild_settings','guild_id',c.g.id,{manager_roles,archive_channel,archive_category,co_owner_ids,co_owner_id:null});}catch(e){for(const {t,p} of synced)await sync(c,t,p,false).catch(()=>{});throw e;}if(ownerChanged)await guildAudit(c,'Changed co-owners',co_owner_ids.join(' ')||'Removed');return reply(i,'Settings saved','Management and archive permissions updated.');
 }
 if(action==='voting'){
 await patch<Config>('guild_settings','guild_id',c.g.id,{quorum:int(val(i,'quorum'),1,1000),threshold:int(val(i,'threshold'),51,100),vote_hours:int(val(i,'hours'),1,168)});
 return reply(i,'Voting settings saved','New rounds will use these settings.');
 }
 const p=await getPanel(c.g.id,id!);let fields:Record<string,unknown>={};
 if(action==='publish'){
 const ch=await textChannel(c.g,val(i,'channel'));
 if(!p.active)err('Enable the panel first.');
 const message=await ch.send({...opener(p),flags:v2} as any);
 const updated=await patch<Panel>('panels','id',p.id,{channel_id:ch.id,message_id:message.id});
 if(p.channel_id&&p.message_id){const old=await c.g.channels.fetch(p.channel_id).catch(()=>null);if(old?.type===ChannelType.GuildText)await old.messages.edit(p.message_id,{...card(p.title,'This opener has been replaced.'),flags:v2} as any).catch(()=>{});}
 return panelMenu(i,updated);
 }
 if(action==='edit')fields={title:val(i,'title'),description:val(i,'desc'),welcome:val(i,'welcome'),question:val(i,'question')};
 else if(action==='style'){const hex=val(i,'color').replace(/^#/,'');if(!/^[a-fA-F0-9]{6}$/.test(hex))err('Use a six-digit hex color.');fields={button_label:val(i,'label'),color:parseInt(hex,16)};}
 else if(action==='rules'){
 const flag=val(i,'claim').toLowerCase();if(!['yes','no'].includes(flag))err('Require claim must be yes or no.');
 fields={category_id:await category(c.g,val(i,'category')),staff_roles:await roles(c.g,val(i,'staff')),max_open:int(val(i,'max'),1,10),cooldown:int(val(i,'cooldown'),0,86400),require_claim:flag==='yes'};
 const affected=(await query("SELECT * FROM tickets WHERE panel_id=$1 AND status='open'",[p.id])).rows as Ticket[];
 for(const t of affected)await sync(c,t,{...p,...fields} as Panel,false);
 }else err('Unknown configuration action.');
 const updated=await patch<Panel>('panels','id',p.id,fields);await updatePublished(c,updated);return panelMenu(i,updated);
}
async function openTicket(i:any,c:Ctx,id:string,routeId?:string,version?:string){
 await defer(i);
 return serial('open:'+c.g.id+':'+c.member.id,async()=>{
 const p=await getPanel(c.g.id,id);if(!p.active||!p.message_id||p.channel_id!==i.channelId||i.message?.id!==p.message_id)err('This ticket opener is unavailable.');
 if(routeId&&version!==formVersion(p))err('The opener changed. Please open the form again.');
 const route=getBuilder(p).routes.find(r=>r.id===(routeId||'default'));if(!route) return err('Ticket type changed. Open the form again.');
 const answers=routeId?route.questions.map((q,n)=>q.label+': '+val(i,'q'+n)).join('\n\n'):val(i,'answer');
 const count=(await one<{count:string}>("SELECT count(*) FROM tickets WHERE panel_id=$1 AND owner_id=$2 AND status IN ('pending','open','closing')",[p.id,c.member.id]))!;
 if(Number(count.count)>=p.max_open)err('You already reached the open ticket limit.');
 const last=await one<{created_at:Date}>('SELECT created_at FROM tickets WHERE panel_id=$1 AND owner_id=$2 ORDER BY created_at DESC LIMIT 1',[p.id,c.member.id]);
 if(last&&Date.now()-last.created_at.getTime()<p.cooldown*1000)err('Please wait for the ticket opening cooldown.');
 const t=(await one<Ticket>("INSERT INTO tickets(guild_id,panel_id,owner_id,answer,custom_name,route_label,route_category,punishment_type) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *",[c.g.id,p.id,c.member.id,answers,p.channel_prefix||'appeal',routeId?route.label:null,route.category_id,gameBanType(gameBanType(route.punishment_type,route.label),getBuilder(p).routes.length===1&&!/discord|server/i.test(route.label)?p.title:null)??null]))!;
 let ch:TextChannel|undefined;try{
 ch=await c.g.channels.create({name:channelName(t),type:ChannelType.GuildText,parent:route.category_id||p.category_id,permissionOverwrites:overwrites(c.g.id,botId(),t,p,c.cfg.manager_roles,coOwnerIds(c.cfg),c.cfg.primary_owner_id),topic:'Appeal #'+ticketNumber(t.id)+' | '+t.owner_id});
 const current={...t,status:'open',channel_id:ch.id};
 const message=await ch.send({...header(current,p),flags:v2} as any);
 await patch<Ticket>('tickets','id',t.id,{channel_id:ch.id,header_id:message.id,status:'open'});await audit(t.id,c.member.id,'Opened');
 return reply(i,messageTemplate(c.cfg,'opened_title',{case:ticketNumber(t.id)}),'Your private appeal ticket: <#'+ch.id+'>');
 }catch(e){if(ch)await ch.delete('Failed ticket initialization').catch(()=>{});await query("UPDATE tickets SET status='failed' WHERE id=$1",[t.id]);throw e;}
 });
}
async function closeCase(i:any,c:Ctx,t:Ticket,p:Panel,reason:string,force=false,notify=true){
 openOnly(t);reviewerOnly(c,t,p);if(force)forceCloseOnly(c);
 const active=await one('SELECT 1 FROM rounds WHERE ticket_id=$1 AND status=\'open\' AND deadline>now()',[t.id]);
 if(active&&!force)err('Stop the active vote before closing, or use Force Close.');
 const poll=await currentRound(t);if(poll&&!force&&notify){if(await one("SELECT 1 FROM rounds WHERE id=$1 AND auto_unban_state IN ('pending','unbanned')",[poll.id]))err('Automatic appeal resolution is processing. The bot will close this ticket.');if(await queueAutoUnban(t,poll)){await requestVoteArchive(poll);await stopPoll(c,t,p,poll);err('Automatic appeal resolution is processing. The bot will close this ticket.');}}if(poll&&(poll.status==='open'||t.voting)){await stopPoll(c,t,p,poll,false);t={...t,voting:false};}
 // Only treat a genuinely deleted channel as missing; permission errors must not leave a live channel exposed.
 let ch:TextChannel|null=null;
 if(t.channel_id){try{ch=await getChannel(c.g,t,force);}catch(e){if(!force||Number((e as any)?.code)!==10003)throw e;}}
 if(!ch&&!force)err('Ticket channel is unavailable. Use Force Close to preserve the available case records.');
 if(!ch){
  await collectMissingChannelTranscript(t,reason);await queueFinalArchive(t.id);
  await patch<Ticket>('tickets','id',t.id,{status:'closed',locked:true,channel_id:null,header_id:null,close_reason:reason,closed_at:new Date()});
  await query("UPDATE rounds SET status='ended',ended_at=now() WHERE ticket_id=$1 AND status='open'",[t.id]);
  await audit(t.id,c.member.id,'Force closed (missing channel)',reason);
  if(notify)await client.users.send(t.owner_id,{...card(messageTemplate(c.cfg,'closed_title',{case:ticketNumber(t.id)}),escapeText(reason),[],0xb34444),flags:v2} as any).catch(()=>{});
  return reply(i,'Ticket force closed','The deleted Discord channel could not be recovered. Available case details and earlier archives were saved; this new TXT is a partial archive.');
 }
 // Freeze participant and reviewer access before collecting the archive.
 const closing={...t,status:'closing',locked:true};
 try{
 await sync(c,closing,p,false);
 await patch<Ticket>('tickets','id',t.id,{status:'closing'});
 await collectTranscript(t,ch,reason);await queueFinalArchive(t.id);
 const closed={...t,status:'closed',locked:true,close_reason:reason,closed_at:new Date()};
 if(c.cfg.archive_category){try{await ch.setParent(c.cfg.archive_category,{lockPermissions:false});}catch(e){if(!force&&notify)throw e;await audit(t.id,c.member.id,'Archive category move skipped','Channel already hidden; category move failed.');}}
 await sync(c,closed,p);
 await patch<Ticket>('tickets','id',t.id,{status:'closed',locked:true,close_reason:reason,closed_at:closed.closed_at});
 await query("UPDATE rounds SET status='ended',ended_at=now() WHERE ticket_id=$1 AND status='open'",[t.id]);
 await audit(t.id,c.member.id,force?'Force closed':'Closed',reason);
 // The final transcript upload is retried by the durable archive sweep.
 if(notify)await client.users.send(t.owner_id,{...card(messageTemplate(c.cfg,'closed_title',{case:ticketNumber(t.id)}),escapeText(reason),[],0xb34444),flags:v2} as any).catch(()=>{});
 return reply(i,force?'Ticket force closed':'Ticket closed','The ticket is hidden. Conversation TXT saved and queued for the configured archive channel.');
 }catch(e){const current=await ticketById(c.g.id,t.id);if(current?.status==='closing'||current?.status==='open'){await ch.setParent(p.category_id,{lockPermissions:false}).catch(()=>{});await sync(c,t,p).catch(()=>{});await patch<Ticket>('tickets','id',t.id,{status:'open'}).catch(()=>{});}throw e;}
}
async function reopenCase(i:any,c:Ctx,t:Ticket,p:Panel){
 managerOnly(c);if(!['closed','deleted'].includes(t.status))err('Only closed or deleted tickets can be reopened.');
 const previousActor=t.verdict_by||(t.verdict?(await one<{actor:string}>("SELECT actor FROM audit WHERE ticket_id=$1 AND action='Verdict' ORDER BY id DESC LIMIT 1",[t.id]))?.actor:null);
 if(!canOverrideVerdict(c.member.id,c.g.ownerId,previousActor,c.cfg.primary_owner_id))err('Only the owner can reopen a ticket with an owner verdict.');
 const previousRound=await currentRound(t);if(previousRound&&(previousRound.message_id||t.voting))await stopPoll(c,t,p,previousRound,false);
 const next={...t,status:'open',locked:false,waiting:false,waiting_since:null,inactivity_warned_at:null,voting:false,closed_at:null,close_reason:null,verdict:null,verdict_reason:null,verdict_by:null};
 let ch=t.channel_id?await c.g.channels.fetch(t.channel_id).catch(()=>null):null;
 if(ch?.type!==ChannelType.GuildText){
  const created=await c.g.channels.create({name:channelName(next),type:ChannelType.GuildText,parent:p.category_id,permissionOverwrites:overwrites(c.g.id,botId(),next,p,c.cfg.manager_roles,coOwnerIds(c.cfg),c.cfg.primary_owner_id),topic:'Reopened appeal #'+ticketNumber(t.id)});
  try{const msg=await created.send({...header(next,p),flags:v2} as any);await patch<Ticket>('tickets','id',t.id,{channel_id:created.id,header_id:msg.id,status:'open',locked:false,waiting:false,waiting_since:null,inactivity_warned_at:null,voting:false,closed_at:null,close_reason:null,verdict:null,verdict_reason:null,verdict_by:null});ch=created;}catch(e){await created.delete().catch(()=>{});throw e;}
 }else{
 await ch.setParent(p.category_id,{lockPermissions:false});await sync(c,next,p);
 try{await patch<Ticket>('tickets','id',t.id,{status:'open',locked:false,waiting:false,waiting_since:null,inactivity_warned_at:null,voting:false,closed_at:null,close_reason:null,verdict:null,verdict_reason:null,verdict_by:null});}catch(e){await sync(c,t,p).catch(()=>{});throw e;}
 }
 await audit(t.id,c.member.id,'Reopened',t.verdict?'Previous verdict: '+t.verdict+'; reason: '+(t.verdict_reason||'None'):'No previous verdict');
 await client.users.send(t.owner_id,{...card('Appeal reopened','Your appeal #'+ticketNumber(t.id)+' is open again in <#'+ch.id+'>.'),flags:v2} as any).catch(()=>{});
 return reply(i,'Ticket reopened','Case #'+ticketNumber(t.id)+' is open in <#'+ch.id+'>. Earlier archives remain saved.');
}
type Round={auto_action?:AutoAction|null;id:string;status:string;deadline:Date;quorum:number;threshold:number;started_by:string;question:string|null;options:PollOptions|null;message_id:string|null;started_at:Date};
async function currentRound(t:Ticket){return one<Round>('SELECT * FROM rounds WHERE ticket_id=$1 ORDER BY id DESC LIMIT 1',[t.id]);}
const pollLabel=(r:Round,k:string)=>displayedPollOptions(r.options)[k as Choice]||label(k);
async function pollPayload(t:Ticket,r:Round){
 const votes=(await query('SELECT choice FROM votes WHERE round_id=$1',[r.id])).rows as {choice:string}[],result=tally(votes,r.quorum,r.threshold),options=Object.entries(displayedPollOptions(r.options));
 return card('Vote #'+r.id,escapeText(r.question||'Should this appeal be accepted?')+'\n\n'+options.map(([k,v])=>'**'+escapeText(v)+'** — '+result.counts[k as Choice]).join('\n')+'\n\n'+result.total+' vote'+(result.total===1?'':'s')+' · Minimum '+r.quorum+' · Ends <t:'+Math.floor(r.deadline.getTime()/1000)+':R>',[row(...options.map(([k,v])=>button('poll:'+k+':'+t.id+':'+r.id,v,k==='accept'?ButtonStyle.Success:k==='deny'?ButtonStyle.Danger:ButtonStyle.Secondary))),row(button('poll:time:'+t.id+':'+r.id,'Edit time'),button('poll:stop:'+t.id+':'+r.id,'Stop vote'))]);
}
async function refreshPoll(c:Ctx,t:Ticket,r:Round){if(!r.message_id)return false;try{const ch=await getChannel(c.g,t);await ch.messages.edit(r.message_id,{...await pollPayload(t,r),flags:v2} as any);return true;}catch{console.warn('Poll refresh failed',r.id);return false;}}
async function removePoll(c:Ctx,t:Ticket,r:Round){
 if(!r.question&&!r.message_id)return;
 let ch:TextChannel;try{ch=await getChannel(c.g,t,true);}catch(e){if(Number((e as any)?.code)===10003||!t.channel_id)return;throw e;}
 if(r.message_id){try{await ch.messages.delete(r.message_id);}catch(e){if(Number((e as any)?.code)!==10008)throw e;}return;}
 // Recover a poll sent before a crash prevented saving its message ID.
 let before:string|undefined;for(let page=0;page<20;page++){const batch=await ch.messages.fetch({limit:100,before});if(!batch.size)return;for(const m of batch.values()){if(m.author.id===botId()&&JSON.stringify(m.components).includes('poll:stop:'+t.id+':'+r.id))await m.delete();}if(batch.size<100||batch.last()!.createdTimestamp<r.started_at.getTime()-5000)return;before=batch.last()!.id;}
 err('Could not confirm removal of the old poll. Ticket access remains restricted.');
}
async function stopPoll(c:Ctx,t:Ticket,p:Panel,r:Round,restore=true){
 await removePoll(c,t,r);
 await query("UPDATE rounds SET status='ended',ended_at=COALESCE(ended_at,now()) WHERE id=$1",[r.id]);
 if(t.voting&&restore&&t.status==='open'){await sync(c,{...t,voting:false},p);await patch<Ticket>('tickets','id',t.id,{voting:false,...(t.waiting?{waiting_since:new Date(),inactivity_warned_at:null}:{})});}
 else if(t.voting&&!restore){await patch<Ticket>('tickets','id',t.id,{voting:false});}
 await query('UPDATE rounds SET message_id=NULL WHERE id=$1',[r.id]);
}
async function voteResults(i:any,c:Ctx,t:Ticket){
 const r=await currentRound(t);if(!r)err('No vote has been started.');
 const votes=(await query('SELECT actor,choice,reason,at FROM votes WHERE round_id=$1 ORDER BY at',[r!.id])).rows as {actor:string;choice:string;reason:string;at:Date}[];
 const result=tally(votes,r!.quorum,r!.threshold),status=r!.status==='open'&&r!.deadline.getTime()>Date.now()?'Open':'Stopped';
 const body=[escapeText(r!.question||'Appeal vote'),status+(status==='Open'?' · Ends <t:'+Math.floor(r!.deadline.getTime()/1000)+':R>':''),...Object.entries(displayedPollOptions(r!.options)).map(([k,v])=>'**'+escapeText(v)+'** — '+result.counts[k as Choice])].join('\n');
 const files=c.manager?[{attachment:Buffer.from(votes.map(v=>v.actor+' | '+pollLabel(r!,v.choice)+' | '+v.at.toISOString()+'\n'+v.reason).join('\n\n')||'No votes'),name:'vote-'+r!.id+'-voters.txt'}]:[];
 return reply(i,'Vote #'+r!.id,body+(c.manager?'\n**Voters:** '+(votes.slice(0,35).map(v=>'<@'+v.actor+'> — '+escapeText(pollLabel(r!,v.choice))).join(', ')||'None'):''),[],files);
}
async function notifyAppealTiming(t:Ticket,r:Round,updated=false){
 const notice=appealTimingNotice(t.id,r.deadline,updated);
 try{await client.users.send(t.owner_id,{...card(notice.title,notice.body),flags:v2} as any);return true;}
 catch{await audit(t.id,botId(),'Appellant DM not delivered',updated?'Updated response timeframe':'Initial response timeframe').catch(()=>{});return false;}
}
async function notifyReviewEnded(t:Ticket){
 try{await client.users.send(t.owner_id,{...card('Appeal review window finished','Your appeal #'+ticketNumber(t.id)+' is accessible again. Please check your ticket for the staff response. Your final decision will be communicated by the review team.'),flags:v2} as any);return true;}
 catch{await audit(t.id,botId(),'Appellant DM not delivered','Review window finished').catch(()=>{});return false;}
}
async function startPoll(i:any,c:Ctx,t:Ticket,p:Panel){
 if(t.owner_id===c.member.id||t.participants.includes(c.member.id)||!c.manager&&t.claimed_by!==c.member.id)err('The assigned reviewer or management must start the vote.');
 const prev=await currentRound(t);if(prev?.status==='open'&&prev.deadline.getTime()>Date.now())err('A vote is already open.');
 if(prev&&(prev.status==='open'||t.voting)){const auto=await queueAutoUnban(t,prev);if(prev.deadline.getTime()<=Date.now())await requestVoteArchive(prev);await stopPoll(c,t,p,prev);if(auto)err('This completed vote approved an automatic resolution. Wait for the result.');t=(await ticketById(c.g.id,t.id))!;}
 if(prev&&await one("SELECT 1 FROM rounds WHERE id=$1 AND auto_unban_state IN ('pending','unbanned')",[prev.id]))err('Automatic resolution is being processed. Wait for completion or issue a management verdict.');
 const preset=votePreset(gameBanType(t.punishment_type,t.route_label)),defaults=preset||(!t.punishment_type?{accept:'Unban',deny:'Keep ban'}:undefined);const form=pollOptions({question:s(i,'question'),accept:s(i,'accept')||defaults?.accept,deny:s(i,'deny')||defaults?.deny,reduce:s(i,'reduce')});if(preset&&(form.options.accept!==preset.accept||form.options.deny!==preset.deny))err('Use the configured vote options: '+preset.accept+' / '+preset.deny+'.');const minutes=pollMinutes(s(i,'duration'),c.cfg.vote_hours*60);
 for(const id of [t.owner_id,...t.participants]){let m:GuildMember|null=null;try{m=await c.g.members.fetch({user:id,force:true});}catch(e){if(Number((e as any)?.code)!==10007)throw e;}
 if(m?.permissions.has(P.Administrator)||id===c.g.ownerId)err('Discord administrators cannot be hidden from this ticket. Remove administrator access or the added guest before starting a confidential poll.');}
 const r=(await one<Round>("INSERT INTO rounds(ticket_id,started_by,deadline,quorum,threshold,question,options) VALUES($1,$2,now()+($3::int * interval '1 minute'),$4,$5,$6,$7) RETURNING *",[t.id,c.member.id,minutes,autoAppealQuorum(gameBanType(t.punishment_type,t.route_label),form.options,c.cfg.quorum,t.guild_id),c.cfg.threshold,form.question,form.options]))!;
 const hidden={...t,voting:true};await patch<Ticket>('tickets','id',t.id,{voting:true});
 try{await sync(c,hidden,p);const ch=await getChannel(c.g,hidden,true);for(const id of [t.owner_id,...t.participants]){let m:GuildMember|null=null;try{m=await c.g.members.fetch({user:id,force:true});}catch(e){if(Number((e as any)?.code)!==10007)throw e;}if(m&&ch.permissionsFor(m)?.has(P.ViewChannel))err('Cannot hide this channel from a participant. Poll was not published.');}const msg=await ch.send({...await pollPayload(t,r),flags:v2} as any);r.message_id=msg.id;await query('UPDATE rounds SET message_id=$2 WHERE id=$1',[r.id,msg.id]);}
 catch(e){await stopPoll(c,hidden,p,r).catch(()=>console.warn('Poll rollback needs retry',r.id));throw e;}
 await audit(t.id,c.member.id,'Started voting','Vote #'+r.id+' · '+minutes+' minutes');
 const delivered=await notifyAppealTiming(t,r);
 return reply(i,'Vote #'+r.id,'Poll posted. Ends <t:'+Math.floor(r.deadline.getTime()/1000)+':R>. The appellant and added participants cannot view this channel until voting stops.'+(delivered?' The appellant was notified of the expected response timeframe.':' The appellant could not receive the timeframe DM; please notify them separately.'));
}
async function manageTicket(i:any,c:Ctx,t:Ticket,p:Panel){
 reviewerOnly(c,t,p);
 return reply(i,'Manage appeal #'+ticketNumber(t.id),'Ticket actions. Access-changing actions require management or an authorized reviewer.',[
 row(button('ticket:claim:'+t.id,t.claimed_by?'Unclaim':'Claim'),button('ticket:lock:'+t.id,t.locked?'Unlock':'Lock'),button('ticket:add:'+t.id,'Add Member'),button('ticket:remove:'+t.id,'Remove Member')),
 row(button('ticket:respond:'+t.id,'Respond'),button('ticket:rename:'+t.id,'Rename'),...(canForceClose(c)?[button('ticket:force-close:'+t.id,'Force Close',ButtonStyle.Danger)]:[])),
 row(button('ticket:vote-start:'+t.id,'Start Vote'),button('ticket:vote-end:'+t.id,'Stop Vote'),button('ticket:vote-results:'+t.id,'Vote Results'),button('ticket:export:'+t.id,'Export',ButtonStyle.Secondary,!c.manager)),
 row(button('ticket:reopen:'+t.id,'Reopen',ButtonStyle.Secondary,!c.manager),button('ticket:delete:'+t.id,'Delete',ButtonStyle.Danger,!c.manager))]);
}
async function ticketButton(i:any,c:Ctx,action:string,id:string){
 const {t,p}=await resolveTicket(i,c,id);reviewerOnly(c,t,p);
 if(action==='manage')return manageTicket(i,c,t,p);
 if(action==='vote-start'){const prev=await currentRound(t),preset=votePreset(gameBanType(t.punishment_type,t.route_label));return modal(i,'pollform:start:'+id,'Start vote',[{id:'question',label:'Poll question',value:prev?.question||'Should this appeal be accepted?',max:200},{id:'accept',label:'Option 1 (accept)',value:preset?.accept||prev?.options?.accept||(t.punishment_type==='manual'?'Accept appeal':'Unban'),max:60},{id:'deny',label:'Option 2 (deny)',value:preset?.deny||prev?.options?.deny||(t.punishment_type==='manual'?'Deny appeal':'Keep ban'),max:60},{id:'reduce',label:'Option 3 (optional)',value:prev?.options?.reduce||'',optional:true,max:60},{id:'duration',label:'Duration (e.g. 30m, 2h, 1d)',value:c.cfg.vote_hours+'h',max:60}]);}
 if(['add','remove','respond','rename','close','force-close','delete'].includes(action)){
 if(action==='delete')managerOnly(c);if(action==='force-close')forceCloseOnly(c);
 const f=action==='close'||action==='force-close'?{id:'value',label:'Closing reason',long:true,max:1000}:action==='delete'?{id:'value',label:'Type DELETE to confirm',max:6}:action==='respond'?{id:'value',label:'Response',long:true,max:3500}:action==='rename'?{id:'value',label:'New name',max:65}:{id:'value',label:'Discord user ID',max:25};
 return modal(i,'ticketform:'+action+':'+id,'Appeal '+action,[f]);
 }
 await defer(i);return ticketCommand(i,c,t,p,action==='claim'&&t.claimed_by?'unclaim':action==='lock'&&t.locked?'unlock':action);
}
async function addRemove(c:Ctx,t:Ticket,p:Panel,id:string,add:boolean){
 openOnly(t);if(t.voting)err('Stop voting before changing participant access.');if(id===t.owner_id||id===botId())err('Cannot change access for the appellant or bot.');
 const m=await c.g.members.fetch(id).catch(()=>null);if(add&&!m)err('That user is not in this server.');
 if(!add&&m&&(managementTier(m.id,c.g.ownerId,m.permissions.has(P.Administrator),[...m.roles.cache.keys()],c.cfg)!=='reviewer'||p.staff_roles.some(r=>m.roles.cache.has(r))))err('This member has role-based access. Remove their staff/management role to revoke that access.');
 if(add&&t.participants.includes(id))err('Member already has access.');
 if(!add&&!t.participants.includes(id))err('Member is not an explicitly added participant.');
 const participants=add?[...t.participants,id]:t.participants.filter(x=>x!==id);
 if(participants.length>50)err('Ticket participant limit reached.');
 await setTicket(c,t,p,{participants},add?'Added member':'Removed member',id);
}
async function exportCase(i:any,c:Ctx,t:Ticket){
 managerOnly(c);
 const body=await latestTranscript(t.id);if(!body)err('No archive yet. A TXT transcript is saved when voting ends or the ticket closes.');
 const snapshots=(await query('SELECT body,created_at FROM transcripts WHERE ticket_id=$1 ORDER BY id',[t.id])).rows;
 const complete=snapshots.map((x,n)=>'===== ARCHIVE '+(n+1)+' · '+x.created_at.toISOString()+' =====\n'+cleanTranscript(x.body)).join('\n\n');
 const files=[{attachment:Buffer.from(complete),name:'appeal-'+ticketNumber(t.id)+'.txt'}];
 return reply(i,'Private archive','Ticket conversation TXT.',[],files);
}
async function deleteCase(i:any,c:Ctx,t:Ticket){
 managerOnly(c);if(t.status!=='closed')err('Close and archive the ticket before deleting its channel.');
 if(!await latestTranscript(t.id))err('No saved transcript; deletion refused.');
 const ch=await getChannel(c.g,t).catch(()=>null);
 if(ch)await ch.delete('Archived appeal #'+ticketNumber(t.id));
 await patch<Ticket>('tickets','id',t.id,{status:'deleted',channel_id:null,header_id:null});await audit(t.id,c.member.id,'Deleted channel','Archived data retained');
 return reply(i,'Channel deleted','All saved case records, votes and transcripts were retained.');
}
async function ticketCommand(i:any,c:Ctx,t:Ticket,p:Panel,cmd:string,value?:string){
 reviewerOnly(c,t,p);
 if(t.owner_id===c.member.id&&['vote','opinion','verdict'].includes(cmd))err('You cannot vote, submit a reviewer opinion or issue a verdict on your own appeal.');
 if(!checkCommandRole(c.cfg,cmd,[...c.member.roles.cache.keys()],c.manager))err('Your role is not allowed to use this action.');
 if(['reopen','export','delete','verdict'].includes(cmd))managerOnly(c);if(cmd==='force-close')forceCloseOnly(c);
 if(cmd==='manage')return manageTicket(i,c,t,p);
 if(cmd==='reopen')return reopenCase(i,c,t,p);
 if(cmd==='export')return exportCase(i,c,t);
 if(cmd==='delete'){if(value===undefined)return modal(i,'ticketform:delete:'+t.id,'Confirm ticket deletion',[{id:'value',label:'Type DELETE to confirm',max:6}]);if(value!=='DELETE')err('Deletion cancelled: confirmation did not match.');return deleteCase(i,c,t);}
 if(cmd==='ticket-info')return reply(i,'Appeal #'+ticketNumber(t.id),'**Appellant:** <@'+t.owner_id+'>\n**Status:** '+t.status+'\n**Claimed by:** '+(t.claimed_by?'<@'+t.claimed_by+'>':'Unclaimed')+'\n**Priority:** '+t.priority+'\n**Additional members:** '+(t.participants.map(x=>'<@'+x+'>').join(', ')||'None')+'\n**Verdict:** '+(t.verdict?label(t.verdict):'Pending'));
 if(cmd==='vote-results')return voteResults(i,c,t);
 if(cmd==='opinions'){
  const opinions=(await query('SELECT body,actor FROM opinions WHERE ticket_id=$1 AND NOT EXISTS(SELECT 1 FROM recusals WHERE recusals.ticket_id=opinions.ticket_id AND recusals.actor=opinions.actor) ORDER BY at',[t.id])).rows;
  const text=opinions.map((o,n)=>(c.manager?o.actor:'Reviewer '+(n+1))+': '+o.body).join('\n\n')||'No opinions submitted.';
  return reply(i,'Reviewer opinions',text.length>3500?'Opinions are attached as a private TXT file.':text,[],text.length>3500?[{attachment:Buffer.from(text),name:'opinions.txt'}]:[]);
 }
 openOnly(t);
 switch(cmd){
 case 'claim':
 if(t.claimed_by)err('Already claimed. Use /ticket unclaim or /ticket transfer.');
 await setTicket(c,t,p,{claimed_by:c.member.id},'Claimed');break;
 case 'unclaim':
 if(!t.claimed_by)err('No one has claimed this ticket.');
 if(t.claimed_by!==c.member.id&&!c.manager)err('Only the assigned reviewer or management can release this claim.');
 await setTicket(c,t,p,{claimed_by:null},'Unclaimed');break;
 case 'transfer':{
 if(t.claimed_by!==c.member.id&&!c.manager)err('Only the assigned reviewer or management can transfer the ticket.');
 const m=await c.g.members.fetch(i.options.getUser('member',true).id);
 const otherManager=managementTier(m.id,c.g.ownerId,m.permissions.has(P.Administrator),[...m.roles.cache.keys()],c.cfg)!=='reviewer';
 if(!canReview(otherManager,[...m.roles.cache.keys()],p.staff_roles,m.id,t.owner_id))err('Select an authorized reviewer.');
 await setTicket(c,t,p,{claimed_by:m.id},'Transferred',m.id);break;}
 case 'add':case 'remove':{
 const id=value?parseIds(value)[0]:i.options.getUser('member',true).id;if(!id)err('User ID required.');await addRemove(c,t,p,id,cmd==='add');break;}
 case 'lock':case 'unlock':
 await setTicket(c,t,p,{locked:cmd==='lock',...(cmd==='unlock'&&t.waiting?{waiting_since:new Date(),inactivity_warned_at:null}:{})},cmd==='lock'?'Locked':'Unlocked');break;
 case 'respond':{
 if(t.voting)err('Stop voting before responding to the appellant.');
 if(p.require_claim&&t.claimed_by!==c.member.id&&!c.manager)err('Claim the ticket before responding.');
 const message=value??s(i,'message')!;
 await (await getChannel(c.g,t)).send({...card(messageTemplate(c.cfg,'response_title',{reviewer:escapeText(c.member.displayName),case:ticketNumber(t.id)}),escapeText(message)),flags:v2} as any);
 await setTicket(c,t,p,{waiting:true,waiting_since:new Date(),inactivity_warned_at:null},'Responded',message);break;}
 case 'rename':await setTicket(c,t,p,{custom_name:value??s(i,'name')},'Renamed',value??s(i,'name')!);break;
 case 'priority':await setTicket(c,t,p,{priority:s(i,'level')},'Priority',s(i,'level')!);break;
 case 'escalate':await setTicket(c,t,p,{escalated:true},'Escalated',s(i,'reason')!);break;
 case 'move':{
 const cat=await category(c.g,i.options.getChannel('category',true).id);
 await (await getChannel(c.g,t)).setParent(cat,{lockPermissions:false});await sync(c,t,p,false);await audit(t.id,c.member.id,'Moved',cat);break;}
 case 'note':await query('INSERT INTO notes(ticket_id,actor,body) VALUES($1,$2,$3)',[t.id,c.member.id,s(i,'message')]);await audit(t.id,c.member.id,'Added confidential note');break;
 case 'opinion':
 if(await one('SELECT 1 FROM recusals WHERE ticket_id=$1 AND actor=$2',[t.id,c.member.id]))err('You recused yourself from this case.');
 await query('INSERT INTO opinions(ticket_id,actor,body) VALUES($1,$2,$3) ON CONFLICT(ticket_id,actor) DO UPDATE SET body=EXCLUDED.body,at=now()',[t.id,c.member.id,s(i,'message')]);await audit(t.id,c.member.id,'Submitted opinion',s(i,'message')!);break;
 case 'vote-start':return startPoll(i,c,t,p);
 case 'vote':{
 const r=await currentRound(t);if(!r||r.status!=='open'||r.deadline.getTime()<=Date.now())err('Voting is not open.');
 if(await one('SELECT 1 FROM recusals WHERE ticket_id=$1 AND actor=$2',[t.id,c.member.id]))err('You recused yourself from this case.');
 const choice=s(i,'choice')!,reason=s(i,'reason')||'';if(!Object.hasOwn(displayedPollOptions(r!.options),choice)||reason.length>2000)err('Choose one of the current poll options.');
 const old=await one<{choice:string;reason:string}>('SELECT choice,reason FROM votes WHERE round_id=$1 AND actor=$2',[r!.id,c.member.id]);
 await query('INSERT INTO votes(round_id,actor,choice,reason) VALUES($1,$2,$3,$4) ON CONFLICT(round_id,actor) DO UPDATE SET choice=EXCLUDED.choice,reason=EXCLUDED.reason,at=now()',[r!.id,c.member.id,choice,reason]);
 await audit(t.id,c.member.id,old?'Vote changed':'Vote cast',JSON.stringify({round:r!.id,previous:old??null,choice,reason}));
 await refreshPoll(c,t,r!);return reply(i,'Vote recorded','You voted for '+escapeText(pollLabel(r!,choice))+'.');}
 case 'vote-time':{
 const r=await currentRound(t);if(!r||r.status!=='open'||r.deadline.getTime()<=Date.now())err('Voting is not open.');
 if(!c.manager&&r!.started_by!==c.member.id)err('Only management or the person who started the vote can change its time.');
 const expected=s(i,'round_id');if(expected&&expected!==r!.id)err('This poll changed. Open the current poll and try again.');
 const minutes=pollMinutes(s(i,'duration'));
 const updated=await one<Round>("UPDATE rounds SET deadline=now()+($2::int * interval '1 minute') WHERE id=$1 AND status='open' AND deadline>now() RETURNING *",[r!.id,minutes]);if(!updated)err('Voting has ended.');
 await audit(t.id,c.member.id,'Changed vote duration',JSON.stringify({round:r!.id,previous:r!.deadline,new:updated!.deadline}));
 const synced=await refreshPoll(c,t,updated!);const delivered=await notifyAppealTiming(t,updated!,true);return reply(i,'Vote time updated','Vote #'+r!.id+' now ends <t:'+Math.floor(updated!.deadline.getTime()/1000)+':R>.'+(synced?'':' The new deadline is saved, but the poll message could not be refreshed.')+(delivered?' The appellant was notified.':' The appellant could not receive the updated timeframe DM.'));
 }
 case 'vote-end':{
 const r=await currentRound(t);if(!r||(r.status!=='open'&&!t.voting))err('No open vote.');
 if(!c.manager&&r!.started_by!==c.member.id)err('Only management or the person who started the vote can stop it.');
 const auto=await queueAutoUnban(t,r!);await requestVoteArchive(r!);await stopPoll(c,t,p,r!);await audit(t.id,c.member.id,'Stopped voting','Vote #'+r!.id);if(auto)return reply(i,'Vote completed','Automatic appeal resolution is processing. The ticket will close and be archived.');const delivered=await notifyReviewEnded(t);return reply(i,'Vote stopped','The poll was removed. Participant access was restored. The private TXT archive will be saved and uploaded to the configured archive channel. Start another vote anytime.'+(delivered?'':' The appellant could not receive the review-completed DM.'));}
 case 'recuse':{
 await query('INSERT INTO recusals(ticket_id,actor,reason) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[t.id,c.member.id,s(i,'reason')]);
 const r=await currentRound(t);if(r?.status==='open'&&r.deadline.getTime()>Date.now()){await query('DELETE FROM votes WHERE round_id=$1 AND actor=$2',[r.id,c.member.id]);await refreshPoll(c,t,r);}
 await audit(t.id,c.member.id,'Recused',s(i,'reason')!);break;}
 case 'verdict':{
 if(t.voting)err('Stop voting before issuing a verdict.');
 const r=await currentRound(t);if(r?.status==='open'&&r.deadline.getTime()>Date.now())err('End voting before issuing a verdict.');
 const choice=s(i,'choice')!,reason=s(i,'reason')!;
 const previous=t.verdict;
 const previousActor=t.verdict_by||(previous?(await one<{actor:string}>("SELECT actor FROM audit WHERE ticket_id=$1 AND action='Verdict' ORDER BY id DESC LIMIT 1",[t.id]))?.actor:null);
 if(!canOverrideVerdict(c.member.id,c.g.ownerId,previousActor,c.cfg.primary_owner_id))err('The server owner has issued the final verdict. Only the owner can change it.');
 let recommendation=null;
 if(r){const votes=(await query('SELECT choice FROM votes WHERE round_id=$1',[r.id])).rows;recommendation=tally(votes,r.quorum,r.threshold).recommendation;}
 await setTicket(c,t,p,{verdict:choice,verdict_reason:reason,verdict_by:c.member.id},'Verdict',JSON.stringify({choice,reason,previous,recommendation,override:recommendation!==choice}));
 const message={...card(messageTemplate(c.cfg,'verdict_title',{verdict:label(choice),case:ticketNumber(t.id)}),escapeText(reason),[],choice==='deny'?0xb34444:0x30975b),flags:v2};
 await (await getChannel(c.g,t)).send(message as any);
 await client.users.send(t.owner_id,message as any).catch(()=>{});break;}
 case 'close':case 'force-close':return closeCase(i,c,t,p,value??s(i,'reason')!,cmd==='force-close');
 default:err('Unknown action.');
 }
 return reply(i,'Action completed','Case #'+ticketNumber(t.id)+' — '+cmd+' saved.');
}
async function history(i:any,c:Ctx){
 managerOnly(c);
 const id=s(i,'case'),member=i.options.getUser('member');
 if(!id&&!member)err('Provide a case ID or member.');
 const results=(await query('SELECT * FROM tickets WHERE guild_id=$1 AND ($2::bigint IS NULL OR id=$2::bigint) AND ($3::text IS NULL OR owner_id=$3) AND (NOT voting OR (owner_id<>$4 AND NOT ($4=ANY(participants)))) ORDER BY id DESC LIMIT 25',[c.g.id,id?idOnly(id):null,member?.id??null,c.member.id])).rows as Ticket[];
 const body=results.map(t=>'**#'+ticketNumber(t.id)+'** — '+t.status+' | <@'+t.owner_id+'> | '+(t.verdict?label(t.verdict):'No verdict')+' | <t:'+Math.floor(t.created_at.getTime()/1000)+':d>').join('\n')||'No cases found.';
 return reply(i,'Case history',body+'\n\nUse /archive export case:<ID> for saved transcripts.');
}
client.on('interactionCreate',async(i:any)=>{
 if(!i.isChatInputCommand()&&!i.isButton()&&!i.isStringSelectMenu()&&!i.isModalSubmit())return;
 try{
  // Modal-opening interactions cannot be deferred. All other slow work is acknowledged early.
  const cmd=i.isChatInputCommand()?commandAction(i.commandName,i.options.getSubcommand(false)):'';
  if(i.isChatInputCommand()&&cmd!=='delete'||i.isModalSubmit())await defer(i);
  if((i.isButton()&&i.customId.startsWith('open:'))||(i.isStringSelectMenu()&&i.customId.startsWith('open-select:'))||(i.isButton()&&i.customId.startsWith('panel-info:'))){
   const c=await context(i);const [ns,id,rid]=i.customId.split(':');const p=await getPanel(c.g.id,id);
   if(!p.active||p.message_id!==i.message.id||p.channel_id!==i.channelId)err('This panel is not currently published.');
   const b=getBuilder(p);
   if(ns==='panel-info'){const x=b.extras.find(x=>x.id===rid&&x.kind==='info');if(!x)return err('Button unavailable.');return reply(i,x.label,x.value);}
   const route=(i.isStringSelectMenu()&&rid?groupRoutes(b).find(g=>g.key===rid)?.routes||[]:b.routes).find(r=>r.id===(i.isStringSelectMenu()?i.values[0]:rid||'default'));if(!route)return err('Ticket type unavailable.');
   return await modal(i,'form:open:'+p.id+':'+route.id+':'+formVersion(p),route.label,route.questions.map((q,n)=>({id:'q'+n,label:q.label,long:q.long,optional:!q.required,max:500})));
  }
  const c=await context(i);
  if(i.isButton()||i.isStringSelectMenu()){
   const [ns,action,id]=i.customId.split(':');
   if(ns==='poll'&&action==='time'){const {t,p}=await resolveTicket(i,c,id);reviewerOnly(c,t,p);const r=await currentRound(t);if(!r||r.id!==i.customId.split(':')[3]||r.message_id!==i.message.id||t.channel_id!==i.channelId||r.status!=='open'||r.deadline.getTime()<=Date.now())err('This poll is no longer active.');if(!c.manager&&r!.started_by!==c.member.id)err('Only management or the person who started the vote can change its time.');return modal(i,'polltime:edit:'+id+':'+r!.id,'Edit remaining time',[{id:'duration',label:'New time from now (e.g. 30m, 2h)',value:Math.max(1,Math.ceil((r!.deadline.getTime()-Date.now())/60000))+'m',max:60}]);}
   if(ns==='poll'){await defer(i);return await serial('config:'+c.g.id,()=>serial('ticket:'+id,async()=>{const fresh=await context(i),{t,p}=await resolveTicket(i,fresh,id),r=await currentRound(t);if(!r||r.id!==i.customId.split(':')[3]||r.message_id!==i.message.id||t.channel_id!==i.channelId)err('This poll is no longer active.');return ticketCommand({deferred:i.deferred,replied:i.replied,editReply:(v:any)=>i.editReply(v),reply:(v:any)=>i.reply(v),options:{getString:(k:string)=>k==='choice'?action:null}},fresh,t,p,action==='stop'?'vote-end':'vote');}));}
   if(ns==='manager')return await managerAction(i,c,action);
   if(ns==='panel')return await panelAction(i,c,action,id);
   if(ns==='ticket')return await serial('config:'+c.g.id,()=>serial('ticket:'+id,async()=>ticketButton(i,await context(i),action,id)));
   err('Unrecognized control.');
  }
  if(i.isModalSubmit()){
   const [ns,action,id,routeId,version]=i.customId.split(':');
   if(ns==='polltime')return await serial('config:'+c.g.id,()=>serial('ticket:'+id,async()=>{const fresh=await context(i),{t,p}=await resolveTicket(i,fresh,id);return ticketCommand({deferred:i.deferred,replied:i.replied,editReply:(v:any)=>i.editReply(v),reply:(v:any)=>i.reply(v),options:{getString:(k:string)=>k==='round_id'?routeId:val(i,'duration')}},fresh,t,p,'vote-time');}));
   if(ns==='pollform')return await serial('config:'+c.g.id,()=>serial('ticket:'+id,async()=>{const fresh=await context(i),{t,p}=await resolveTicket(i,fresh,id);return ticketCommand({deferred:i.deferred,replied:i.replied,editReply:(v:any)=>i.editReply(v),reply:(v:any)=>i.reply(v),options:{getString:(k:string)=>val(i,k)}},fresh,t,p,'vote-start');}));
   if(ns==='form')return await serial('config:'+c.g.id,async()=>forms(i,await context(i),action,id,routeId,version));
   if(ns==='ticketform')return await serial('config:'+c.g.id,()=>serial('ticket:'+id,async()=>{const fresh=await context(i);const {t,p}=await resolveTicket(i,fresh,id);return ticketCommand(i,fresh,t,p,action,val(i,'value'));}));
   err('Unrecognized form.');
  }
  if(cmd==='ticket-manager')return await managerMenu(i,c);
  if(cmd==='ticket-history')return await history(i,c);
  if(cmd==='archive-attachment'){
   managerOnly(c);const t=await ticketById(c.g.id,idOnly(s(i,'case')!));if(!t)err('Case not found.');
   if(t!.voting&&(t!.owner_id===c.member.id||t!.participants.includes(c.member.id)))err('This case is currently hidden during voting.');
   const file=await archivedAttachment(t!.id,s(i,'attachment')!);return await reply(i,'Private attachment','Archived attachment.',[],[file]);
  }
  const caseId=['export','reopen','delete','force-close'].includes(cmd)?s(i,'case')??undefined:undefined;
  const found=await resolveTicket(i,c,caseId);
  return await serial('config:'+c.g.id,()=>serial('ticket:'+found.t.id,async()=>{
   const current=await context(i);const fresh=await resolveTicket(i,current,found.t.id);
   return ticketCommand(i,current,fresh.t,fresh.p,cmd);
  }));
 }catch(e){
  const message=e instanceof Error?e.message:'Unexpected error';
  // Discord and SQL errors can expose implementation details; only expected user-facing errors are shown.
  const safe=e instanceof Error && !('code' in e) && !/SELECT|INSERT|UPDATE|DELETE FROM|ECONN|ENOSPC|fetch failed/i.test(message)?message:'The operation failed. Please check the bot permissions and Railway logs.';
  console.error('Interaction failed',i.commandName??i.customId,e instanceof Error?e.name:'Error',('code' in Object(e))?(e as any).code:'');
  try{await reply(i,'Action unavailable',escapeText(safe));}catch{console.error('Unable to deliver interaction response');}
 }
});
client.on('messageCreate',async m=>{
 if(!m.guildId||m.author.bot)return;
 try{
 const t=await one<Ticket>("SELECT * FROM tickets WHERE guild_id=$1 AND channel_id=$2 AND owner_id=$3 AND status='open' AND waiting=true",[m.guildId,m.channelId,m.author.id]);
 if(!t)return;
 await serial('ticket:'+t.id,async()=>{const latest=await ticketById(m.guildId!,t.id);if(!latest||!latest.waiting||latest.status!=='open')return;
 const updated=await patch<Ticket>('tickets','id',t.id,{waiting:false,waiting_since:null,inactivity_warned_at:null});
 const p=await getPanel(m.guildId!,t.panel_id);const ch=await getChannel(m.guild!,updated);
 await ch.setName(channelName(updated)).catch(()=>{});if(updated.header_id)await ch.messages.edit(updated.header_id,{...header(updated,p),flags:v2} as any).catch(()=>{});
 });
 }catch{console.warn('Failed to update ticket response state');}
});

const primaryOwnerId=process.env.APPEAL_PRIMARY_OWNER_ID||'1441030741998702592';
async function bindPrimaryOwner(){
 const existing=await one<{guild_id:string}>('SELECT guild_id FROM guild_settings WHERE primary_owner_id=$1',[primaryOwnerId]);
 const id=existing?.guild_id||ownerGuild([...client.guilds.cache.values()],primaryOwnerId,process.env.APPEAL_OWNER_GUILD_ID||process.env.DISCORD_GUILD_ID);
 if(!id){console.warn('Appeal primary owner not bound: specify APPEAL_OWNER_GUILD_ID.');return;}
 const g=client.guilds.cache.get(id);if(!g)return;
 const m=await g.members.fetch({user:primaryOwnerId,force:true}).catch(()=>null);
 if(!m||m.user.bot){console.warn('Appeal primary owner not bound: configured user is not a member.');return;}
 await serial('config:'+g.id,async()=>{
  const cfg=await config(g.id);
  if(cfg.primary_owner_id&&cfg.primary_owner_id!==primaryOwnerId){console.warn('Appeal primary owner already set; no replacement performed.');return;}
  if(!cfg.primary_owner_id){await patch<Config>('guild_settings','guild_id',g.id,{primary_owner_id:primaryOwnerId});await query('INSERT INTO guild_audit(guild_id,actor,action,detail) VALUES($1,$2,$3,$4)',[g.id,primaryOwnerId,'Primary owner configured','Deployment-scoped owner assignment']);}
  const current={...cfg,primary_owner_id:primaryOwnerId};const c:Ctx={g,member:m,cfg:current,manager:true,tier:'owner'};
  if(g.id==='1578770984046166078'&&primaryOwnerId==='1441030741998702592'){
   let granted=coOwnerIds(current);
   for(const target of ['1392062642453090344','901910875584204850']){
    const done=await one('SELECT 1 FROM guild_audit WHERE guild_id=$1 AND action=$2 AND detail=$3 LIMIT 1',[g.id,'Requested co-owner provisioned',target]);
    if(done)continue;
    const member=await g.members.fetch({user:target,force:true}).catch(()=>null);
    if(!member||member.user.bot||target===g.ownerId||target===primaryOwnerId){console.warn('Requested co-owner not granted: '+target+' is not an eligible guild member.');continue;}
    granted=[...new Set([...granted,target])];
    await patch<Config>('guild_settings','guild_id',g.id,{co_owner_ids:granted,co_owner_id:null});
    await guildAudit(c,'Requested co-owner provisioned',target);
    console.log('Requested co-owner granted: '+target);
   }
   c.cfg={...current,co_owner_ids:granted,co_owner_id:null};
   console.log('Appeal co-owner count: '+granted.length);
  }
  const tickets=(await query("SELECT * FROM tickets WHERE guild_id=$1 AND status IN ('open','closed') AND channel_id IS NOT NULL",[g.id])).rows as Ticket[];
  let failed=0;for(const t of tickets){try{await serial('ticket:'+t.id,async()=>sync(c,t,await getPanel(g.id,t.panel_id),false));}catch(e){failed++;console.warn('Owner ticket permission sync failed',t.id,(e as any)?.code??'unavailable');}}
  console.log('Appeal primary owner bound to guild '+g.id+'; synced '+(tickets.length-failed)+' ticket channels; '+failed+' failed.');
 });
}
let sweepingVotes=false;
async function requestVoteArchive(r:Round){
 if(r.question&&r.message_id)await query('UPDATE rounds SET archive_requested_at=COALESCE(archive_requested_at,now()) WHERE id=$1',[r.id]);
}
async function queueAutoUnban(t:Ticket,r:Round){
 if(t.guild_id!==APPEAL_GUILD||t.verdict||r.deadline.getTime()>Date.now()||r.status!=='open'||!r.message_id)return false;
 const votes=(await query('SELECT choice FROM votes WHERE round_id=$1',[r.id])).rows as {choice:string}[];
 const action=winningAction(gameBanType(t.punishment_type,t.route_label),r.options,votes,autoAppealQuorum(gameBanType(t.punishment_type,t.route_label),r.options,r.quorum,t.guild_id),r.threshold);if(!action)return false;
 await query("UPDATE rounds SET auto_unban_state=COALESCE(auto_unban_state,'pending'),auto_action=COALESCE(auto_action,$2),quorum=1 WHERE id=$1",[r.id,action]);
 return true;
}
async function sweepVotes(){if(sweepingVotes)return;sweepingVotes=true;try{
 const rows=(await query("SELECT t.id,t.guild_id FROM tickets t JOIN LATERAL (SELECT status,deadline,message_id,question FROM rounds WHERE ticket_id=t.id ORDER BY id DESC LIMIT 1) r ON true WHERE t.status='open' AND (r.status='open' AND (r.deadline<=now() OR (r.question IS NOT NULL AND r.message_id IS NULL)) OR (t.voting AND r.status<>'open')) LIMIT 100")).rows;
 for(const x of rows)try{await serial('config:'+x.guild_id,()=>serial('ticket:'+x.id,async()=>{const g=client.guilds.cache.get(x.guild_id);if(!g)return;const t=await ticketById(x.guild_id,x.id);if(!t||t.status!=='open')return;const r=await currentRound(t);if(!r||!(r.status==='open'&&(r.deadline.getTime()<=Date.now()||(r.question&&!r.message_id))||t.voting&&r.status!=='open'))return;const member=await g.members.fetchMe(),cfg=await config(g.id),c:Ctx={g,member,cfg,manager:true,tier:'owner'},p=await getPanel(g.id,t.panel_id);const auto=await queueAutoUnban(t,r);if(r.deadline.getTime()<=Date.now())await requestVoteArchive(r);await stopPoll(c,t,p,r);await audit(t.id,botId(),'Vote automatically stopped','Vote #'+r.id);if(!auto&&r.message_id&&r.deadline.getTime()<=Date.now())await notifyReviewEnded(t);}));}catch(e){console.warn('Vote recovery failed',x.id);}
 }finally{sweepingVotes=false;}}
async function migrateGameBanTickets(){
 const rows=(await query("SELECT t.id,t.punishment_type,t.route_label,p.title,p.builder FROM tickets t JOIN panels p ON p.id=t.panel_id WHERE t.guild_id=$1 AND t.status='open' AND (t.punishment_type IS NULL OR t.punishment_type IN ('ban','manual'))",[APPEAL_GUILD])).rows;
 for(const t of rows){
  const type=gameBanType(gameBanType(t.punishment_type,t.route_label),(!t.builder||t.builder.routes?.length===1)&&!/discord|server/i.test(t.route_label||'')?t.title:null);
  if(type==='game-ban')await query("UPDATE tickets SET punishment_type='game-ban' WHERE id=$1",[t.id]);
 }
}
async function recoverCompletedVotes(){
 const rows=(await query("SELECT t.id,t.guild_id,r.id AS round_id FROM tickets t JOIN LATERAL (SELECT * FROM rounds WHERE ticket_id=t.id ORDER BY id DESC LIMIT 1) r ON true WHERE t.guild_id=$1 AND t.status='open' AND t.verdict IS NULL AND NOT t.voting AND r.status='ended' AND r.ended_at>=r.deadline AND r.archive_requested_at IS NOT NULL AND r.auto_unban_state IS NULL AND r.deadline>now()-interval '1 day' LIMIT 50",[APPEAL_GUILD])).rows;
 for(const x of rows)await serial('config:'+x.guild_id,()=>serial('ticket:'+x.id,async()=>{
  const t=await ticketById(x.guild_id,x.id);if(!t||t.status!=='open'||t.verdict||t.voting)return;
  const r=await one<Round&{auto_unban_state:string|null;archive_requested_at:Date|null;ended_at:Date|null}>('SELECT * FROM rounds WHERE ticket_id=$1 ORDER BY id DESC LIMIT 1',[t.id]);
  if(!r||r.id!==x.round_id||r.status!=='ended'||r.auto_unban_state||!r.archive_requested_at||!r.ended_at||r.ended_at<r.deadline)return;
  const votes=(await query('SELECT choice FROM votes WHERE round_id=$1',[r.id])).rows as {choice:string}[];
  const action=winningAction(gameBanType(t.punishment_type,t.route_label),r.options,votes,1,r.threshold);if(!action)return;
  await query("UPDATE rounds SET auto_unban_state='pending',auto_action=$2,quorum=1 WHERE id=$1 AND auto_unban_state IS NULL",[r.id,action]);await audit(t.id,botId(),'Recovered completed automatic appeal','Round #'+r.id);
 }));
}
let sweepingAutoUnban=false;
async function sweepAutoUnbans(){
 if(sweepingAutoUnban)return;sweepingAutoUnban=true;
 try{
 await recoverCompletedVotes();
 const rows=(await query("SELECT r.id round_id,t.id,t.guild_id FROM rounds r JOIN tickets t ON t.id=r.ticket_id WHERE r.status='ended' AND (r.auto_unban_state IN ('pending','unbanned') OR (r.auto_unban_state='delivered' AND t.status='open')) AND (r.auto_unban_attempted_at IS NULL OR r.auto_unban_attempted_at<now()-interval '1 minute') ORDER BY r.id LIMIT 30")).rows;
 for(const x of rows)try{await serial('config:'+x.guild_id,()=>serial('ticket:'+x.id,async()=>{
  const t=await ticketById(x.guild_id,x.id),g=client.guilds.cache.get(x.guild_id);if(!t||!g||t.guild_id!==APPEAL_GUILD)return;
  const r=await one<Round&{auto_unban_state:string;game_owner_notified_at:Date|null;game_player_notified_at:Date|null}>("SELECT * FROM rounds WHERE id=$1 AND ticket_id=$2",[x.round_id,t.id]);
  if(!r||!['pending','unbanned','delivered'].includes(r.auto_unban_state))return;
  const latest=await currentRound(t);
  if(latest?.id!==r.id||(r.auto_unban_state==='pending'&&(t.status!=='open'||t.verdict&&t.verdict!=='accept'))){
   await query("UPDATE rounds SET auto_unban_state='cancelled' WHERE id=$1",[r.id]);await audit(t.id,botId(),'Automatic resolution cancelled','A subsequent round or management decision superseded the vote.');return;
  }
  await query('UPDATE rounds SET auto_unban_attempted_at=now() WHERE id=$1',[r.id]);
  const action=gameBanType(t.punishment_type,t.route_label)==='game-ban'?'game-ban':r.auto_action||'ban';
  const finishClose=async()=>{
   const fresh=await ticketById(g.id,t.id);if(!fresh||fresh.status!=='open'||fresh.verdict!=='accept')return;
   const cfg=await config(g.id),p=await getPanel(g.id,t.panel_id),c:Ctx={g,member:await g.members.fetchMe(),cfg,manager:true,tier:'owner'};
   await closeCase({reply:async()=>{},editReply:async()=>{},deferred:true},c,fresh,p,action==='game-ban'?'In-game ban appeal accepted. In-game unban pending owner action.':'Appeal accepted. Sloth resolved the '+action+' appeal.',false,false);
  };
  if(action==='game-ban'){
   // Never call Sloth or generate a Discord invite for an in-game punishment.
   if(t.verdict&&t.verdict!=='accept'){await query("UPDATE rounds SET auto_unban_state='review' WHERE id=$1",[r.id]);return;}
   if(!t.verdict)await patch<Ticket>('tickets','id',t.id,{verdict:'accept',verdict_reason:'In-game ban appeal approved; in-game unban pending owner action.',verdict_by:botId()});
   await query("UPDATE rounds SET auto_action='game-ban',auto_unban_state='unbanned' WHERE id=$1",[r.id]);
   await finishClose();
   const closed=await ticketById(g.id,t.id);if(!closed||!['closed','deleted'].includes(closed.status))return;
   let ownerDelivered=!!r.game_owner_notified_at,playerDelivered=!!r.game_player_notified_at;
   if(!ownerDelivered)try{
    await client.users.send(primaryOwnerId,{...card('In-game ban appeal finalized and closed','Appeal #'+ticketNumber(t.id)+' was approved and archived.\nPlayer: <@'+t.owner_id+'> ('+t.owner_id+').\nPlease remove their in-game ban.\n\nOriginal appeal: '+escapeText(t.answer.slice(0,1200))),flags:v2,nonce:'game-owner-'+r.id,enforceNonce:true} as any);
    await query('UPDATE rounds SET game_owner_notified_at=now() WHERE id=$1',[r.id]);ownerDelivered=true;
   }catch{await audit(t.id,botId(),'In-game appeal owner DM pending','Private notification will retry.');}
   if(!playerDelivered)try{
    await client.users.send(t.owner_id,{...card('In-game appeal approved','Your in-game ban appeal #'+ticketNumber(t.id)+' has been accepted. You will be unbanned in-game soon.'),flags:v2,nonce:'game-player-'+r.id,enforceNonce:true} as any);
    await query('UPDATE rounds SET game_player_notified_at=now() WHERE id=$1',[r.id]);playerDelivered=true;
   }catch{await audit(t.id,botId(),'In-game appeal player DM pending','Private notification will retry.');}
   if(ownerDelivered&&playerDelivered){await query("UPDATE rounds SET auto_unban_state='delivered' WHERE id=$1",[r.id]);await audit(t.id,botId(),'In-game appeal notifications delivered','Owner and player notified; no Discord punishment modified.');}
   return;
  }
  if(r.auto_unban_state==='delivered'){await finishClose();return;}
  const result=await executeSlothUnban({sourceGuildId:t.guild_id,caseId:t.id,roundId:r.id,userId:t.owner_id,action},process.env.CONTROL_PANEL_BRIDGE_SECRET||'');
  if(['not_banned','ban_changed','not_active','punishment_changed'].includes(result.status)){
   await query("UPDATE rounds SET auto_unban_state='review' WHERE id=$1",[r.id]);await audit(t.id,botId(),'Automatic resolution requires review','Sloth returned '+result.status+' for '+action+'. No further action taken.');return;
  }
  if(r.auto_unban_state==='pending'){
   if(!t.verdict)await patch<Ticket>('tickets','id',t.id,{verdict:'accept',verdict_reason:'Automatic '+action+' appeal approved by vote #'+r.id,verdict_by:botId()});
   await query("UPDATE rounds SET auto_unban_state='unbanned' WHERE id=$1",[r.id]);await audit(t.id,botId(),'Automatic resolution confirmed','Sloth resolved the '+action+' appeal for vote #'+r.id);
  }
  if(result.status==='unbanned_no_invite'||result.status==='released_no_invite'){await audit(t.id,botId(),'Invite pending','Sloth resolved the punishment but could not create an invite. Check Create Invite permission.');await finishClose();return;}
  if(t.verdict&&t.verdict!=='accept'){await query("UPDATE rounds SET auto_unban_state='review' WHERE id=$1",[r.id]);await audit(t.id,botId(),'Invite withheld','Management changed the verdict after unban.');return;}
  const message={ban:'Your ban in the main server has been removed.',mute:'Your mute in the main server has been lifted.',timeout:'Your timeout in the main server has been removed.',jail:'You have been released from jail in the main server.',kick:'You have been approved to rejoin the main server.'}[action];
  const invite=result.invite?'\n\nYou can rejoin using this single-use invitation (expires in 24 hours):\n'+result.invite:'';
  try{await client.users.send(t.owner_id,{...card('Appeal accepted','Your appeal #'+ticketNumber(t.id)+' was accepted. '+message+invite),flags:v2,nonce:'unban-'+r.id,enforceNonce:true} as any);}
  catch{await audit(t.id,botId(),'Appeal decision DM failed','The member may have DMs closed; delivery will retry.');await finishClose();return;}
  await query("UPDATE rounds SET auto_unban_state='delivered' WHERE id=$1",[r.id]);await audit(t.id,botId(),'Appeal decision delivered','Moonie sent the decision privately.');
  await finishClose();
 }));}catch(e){console.warn('Automatic resolution pending retry',x.round_id);}
 }finally{sweepingAutoUnban=false;}
}
async function queueFinalArchive(ticketId:string){
 await query("UPDATE transcripts SET final_archive_requested=true WHERE id=(SELECT id FROM transcripts WHERE ticket_id=$1 AND vote_round_id IS NULL ORDER BY id DESC LIMIT 1)",[ticketId]);
}
let sweepingArchives=false;
async function sweepVoteArchives(){
 if(sweepingArchives)return;sweepingArchives=true;
 try{
 const finals=(await query("SELECT a.id AS transcript_id,t.id,t.guild_id FROM transcripts a JOIN tickets t ON t.id=a.ticket_id WHERE a.final_archive_requested AND a.final_archive_uploaded_at IS NULL AND t.status IN ('closed','deleted') AND (a.final_archive_attempted_at IS NULL OR a.final_archive_attempted_at<now()-interval '1 minute') ORDER BY a.id LIMIT 30")).rows;
 for(const x of finals)try{await serial('config:'+x.guild_id,()=>serial('ticket:'+x.id,async()=>{
  const g=client.guilds.cache.get(x.guild_id),t=await ticketById(x.guild_id,x.id);if(!g||!t||!['closed','deleted'].includes(t.status))return;
  const a=await one<{body:string}>('SELECT body FROM transcripts WHERE id=$1 AND final_archive_uploaded_at IS NULL AND final_archive_requested',[x.transcript_id]);if(!a)return;
  await query('UPDATE transcripts SET final_archive_attempted_at=now() WHERE id=$1',[x.transcript_id]);
  const cfg=await config(g.id);if(!cfg.archive_channel)return;
  const c:Ctx={g,member:await g.members.fetchMe(),cfg,manager:true,tier:'owner'},ar=await privateArchiveChannel(c,cfg.archive_channel);
  if(ar.id===t.channel_id)err('Archive channel cannot be the original ticket channel.');
  await ar.send({...withFiles(card('Archived appeal #'+ticketNumber(t.id),'Ticket conversation attached.'),[{attachment:Buffer.from(cleanTranscript(a.body)),name:'appeal-'+ticketNumber(t.id)+'.txt'}]),flags:v2,nonce:'close-'+x.transcript_id,enforceNonce:true} as any);
  await query('UPDATE transcripts SET final_archive_uploaded_at=now() WHERE id=$1',[x.transcript_id]);
  await query("UPDATE rounds SET archive_uploaded_at=now() WHERE ticket_id=$1 AND archive_requested_at IS NOT NULL AND archive_uploaded_at IS NULL",[t.id]);
  await audit(t.id,botId(),'Final ticket conversation uploaded');
 }));}catch(e){console.warn('Final archive pending retry',x.transcript_id,(e as any)?.code??'unavailable');}
 const pending=(await query("SELECT r.id AS round_id,t.id,t.guild_id FROM rounds r JOIN tickets t ON t.id=r.ticket_id WHERE r.status='ended' AND r.archive_requested_at IS NOT NULL AND r.archive_uploaded_at IS NULL AND (r.archive_attempted_at IS NULL OR r.archive_attempted_at<now()-interval '5 minutes') ORDER BY r.archive_requested_at LIMIT 50")).rows;
 for(const x of pending)try{await serial('config:'+x.guild_id,()=>serial('ticket:'+x.id,async()=>{
  const g=client.guilds.cache.get(x.guild_id),t=await ticketById(x.guild_id,x.id);if(!g||!t)return;
  const r=await one<Round&{archive_uploaded_at:Date|null}>("SELECT * FROM rounds WHERE id=$1 AND ticket_id=$2 AND status='ended' AND archive_requested_at IS NOT NULL",[x.round_id,t.id]);if(!r||r.archive_uploaded_at)return;
  await query('UPDATE rounds SET archive_attempted_at=now() WHERE id=$1',[r.id]);
  let body=(await one<{body:string}>('SELECT body FROM transcripts WHERE vote_round_id=$1',[r.id]))?.body;
  const reason='Ticket conversation snapshot';
  if(!body){
   let ch:TextChannel|null=null;
   if(t.channel_id){try{ch=await getChannel(g,t,true);}catch(e){if(Number((e as any)?.code)!==10003)throw e;}}
   body=ch?await collectTranscript(t,ch,reason,r.id):await collectMissingChannelTranscript(t,reason,r.id);
   await audit(t.id,botId(),'Ticket conversation snapshot saved','Round #'+r.id);
  }
  const cfg=await config(g.id);if(!cfg.archive_channel)return;
  const c:Ctx={g,member:await g.members.fetchMe(),cfg,manager:true,tier:'owner'},ar=await privateArchiveChannel(c,cfg.archive_channel);
  if(ar.id===t.channel_id)err('Archive channel cannot be the original ticket channel.');
  // A deterministic nonce protects against duplicate sends during transient Discord retries.
  const nonce='vote-'+r.id;
  await ar.send({...withFiles(card('Archived appeal #'+ticketNumber(t.id),'Ticket conversation attached.'), [{attachment:Buffer.from(cleanTranscript(body)),name:'appeal-'+ticketNumber(t.id)+'-transcript.txt'}]),flags:v2,nonce,enforceNonce:true} as any);
  await query('UPDATE rounds SET archive_uploaded_at=now() WHERE id=$1',[r.id]);
  await audit(t.id,botId(),'Ticket conversation snapshot uploaded','Round #'+r.id);
 }));}catch(e){console.warn('Vote archive pending retry',x.round_id,(e as any)?.code??'unavailable');}
 }finally{sweepingArchives=false;}
}
let sweepingWorkflow=false;
async function sweepWorkflow(){
 if(sweepingWorkflow)return;sweepingWorkflow=true;
 try{
 const rows=(await query("SELECT t.id,t.guild_id FROM tickets t JOIN guild_settings s ON s.guild_id=t.guild_id LEFT JOIN LATERAL (SELECT * FROM rounds WHERE ticket_id=t.id ORDER BY id DESC LIMIT 1) r ON true WHERE t.status='open' AND t.verdict IS NULL AND ((t.waiting AND NOT t.voting AND NOT t.locked AND s.workflow->>'inactivity'='true' AND (t.waiting_since IS NULL OR t.inactivity_warned_at IS NULL AND t.waiting_since<=now()-COALESCE((s.workflow->>'warn_hours')::int,24)*interval '1 hour' OR t.inactivity_warned_at IS NOT NULL AND t.inactivity_warned_at<=now()-interval '1 hour' AND t.waiting_since<=now()-COALESCE((s.workflow->>'close_hours')::int,48)*interval '1 hour')) OR (r.question IS NOT NULL AND (r.status='open' AND r.deadline>now() AND r.deadline<=now()+COALESCE((s.workflow->>'reminder_minutes')::int,30)*interval '1 minute' AND r.reminded_for IS DISTINCT FROM r.deadline OR r.deadline<=now() AND r.deadline>now()-interval '1 day' AND (r.status='open' OR r.ended_at>=r.deadline) AND r.overdue_notified_at IS NULL))) ORDER BY t.id LIMIT 200")).rows;
 for(const x of rows)try{await serial('config:'+x.guild_id,()=>serial('ticket:'+x.id,async()=>{
 const g=client.guilds.cache.get(x.guild_id),t=await ticketById(x.guild_id,x.id);if(!g||!t||t.status!=='open')return;
 const cfg=await config(g.id),w=cfg.workflow,p=await getPanel(g.id,t.panel_id),now=Date.now(),r=await currentRound(t);
 if(r&&!t.verdict){
 const before=(w?.reminder_minutes??30)*60000;
 const expired=r.deadline.getTime()<=now;
 const row=await one<{reminded_for:Date|null;overdue_notified_at:Date|null}>("SELECT reminded_for,overdue_notified_at FROM rounds WHERE id=$1 AND question IS NOT NULL AND (status='open' OR ended_at>=deadline)",[r.id]);
 if(expired&&(r.status==='open'||(t.guild_id===APPEAL_GUILD&&configuredAction(gameBanType(t.punishment_type,t.route_label),r.options)))){
 const state=await one<{auto_unban_state:string|null}>('SELECT auto_unban_state FROM rounds WHERE id=$1',[r.id]);
 if(r.status==='open'||state?.auto_unban_state==='pending'||state?.auto_unban_state==='unbanned'||state?.auto_unban_state==='delivered'||state?.auto_unban_state==null&&winningAction(gameBanType(t.punishment_type,t.route_label),r.options,(await query('SELECT choice FROM votes WHERE round_id=$1',[r.id])).rows,1,r.threshold))return;
 }
 if(row&&((!expired&&r.status==='open'&&before>0&&r.deadline.getTime()-now<=before&&row.reminded_for?.getTime()!==r.deadline.getTime())||(expired&&now-r.deadline.getTime()<86400000&&!row.overdue_notified_at))){
 const ids=[...new Set([t.claimed_by||r.started_by,cfg.primary_owner_id||g.ownerId])].filter(id=>id!==t.owner_id&&!t.participants.includes(id));
 let delivered=0;for(const id of ids){const m=await g.members.fetch(id).catch(()=>null);if(!m||m.user.bot)continue;const roles=[...m.roles.cache.keys()],manager=managementTier(id,g.ownerId,m.permissions.has(P.Administrator),roles,cfg)!=='reviewer';if(!canReview(manager,roles,p.staff_roles,id,t.owner_id))continue;
 await client.users.send(id,{content:'Appeal #'+ticketNumber(t.id)+(expired?' has reached its review deadline. Please finalize the decision.':' review deadline: <t:'+Math.floor(r.deadline.getTime()/1000)+':R>. Please finish reviewing.'),allowedMentions:{parse:[]}}).then(()=>{delivered++;}).catch(()=>{});}
 await query(expired?'UPDATE rounds SET overdue_notified_at=now() WHERE id=$1':'UPDATE rounds SET reminded_for=deadline WHERE id=$1',[r.id]);
 await audit(t.id,botId(),expired?'Review deadline reached':'Deadline reminder',delivered+' staff DMs delivered');
 }}
 if(!w?.inactivity||!t.waiting||t.voting||t.verdict||t.locked)return;
 if(!t.waiting_since){await patch<Ticket>('tickets','id',t.id,{waiting_since:new Date(),inactivity_warned_at:null});return;}
 const age=now-t.waiting_since.getTime(),close=(w.close_hours??48)*3600000;
 if(!t.inactivity_warned_at&&age>=(w.warn_hours??24)*3600000){
 const remaining=Math.max(3600000,close-age),notice='Your appeal is waiting for your response. Please reply in the ticket before <t:'+Math.ceil((now+remaining)/1000)+':F> to avoid automatic closure due to inactivity.';
 await (await getChannel(g,t)).send({content:'<@'+t.owner_id+'> '+notice,allowedMentions:{users:[t.owner_id]}});
 await patch<Ticket>('tickets','id',t.id,{inactivity_warned_at:new Date()});
 await client.users.send(t.owner_id,{content:notice,allowedMentions:{parse:[]}}).catch(()=>{});
 await audit(t.id,botId(),'Inactivity warning');return;
 }
 if(t.inactivity_warned_at&&age>=close&&now-t.inactivity_warned_at.getTime()>=3600000){
 const c:Ctx={g,member:await g.members.fetchMe(),cfg,manager:true,tier:'owner'};
 await closeCase({reply:async()=>{},editReply:async()=>{},deferred:true},c,t,p,'Closed automatically because the appellant did not respond after an inactivity warning.');
 }
 }));}catch(e){console.warn('Appeal workflow check failed',x.id);}
 }finally{sweepingWorkflow=false;}
}
async function refreshActivePolls(){
 const rows=(await query("SELECT t.id,t.guild_id FROM tickets t JOIN rounds r ON r.ticket_id=t.id WHERE t.status='open' AND t.voting AND r.status='open' AND r.deadline>now() AND r.message_id IS NOT NULL")).rows;
 for(const x of rows)try{await serial('config:'+x.guild_id,()=>serial('ticket:'+x.id,async()=>{const g=client.guilds.cache.get(x.guild_id);if(!g)return;const t=await ticketById(x.guild_id,x.id);if(!t||t.status!=='open'||!t.voting)return;const r=await currentRound(t);if(!r||r.status!=='open'||r.deadline.getTime()<=Date.now())return;const c:Ctx={g,member:await g.members.fetchMe(),cfg:await config(g.id),manager:true,tier:'owner'};await refreshPoll(c,t,r);}));}catch{console.warn('Active poll refresh failed',x.id);}
}
client.once('clientReady',async()=>{
 try{await register();await migrateGameBanTickets();await bindPrimaryOwner().catch(()=>console.warn('Primary owner setup could not complete.'));console.log('Appeal ready as '+client.user!.tag+'; '+commands.length+' slash commands registered.');void refreshActivePolls().catch(console.warn);void sweepVotes().then(sweepAutoUnbans).then(sweepVoteArchives).catch(console.warn);setInterval(()=>void sweepVotes().then(sweepAutoUnbans).then(sweepVoteArchives).catch(console.warn),5000).unref();setInterval(()=>void sweepWorkflow().catch(console.warn),60000).unref();void sweepWorkflow().catch(console.warn);}
 catch(e){console.error('Command registration failed',e);process.exit(1);}
});
client.on('error',e=>console.error('Discord client error',e.name));
async function start(){
 await init();
 // Legacy rounds were private command-only votes without a public poll. Preserve their votes, stop old sessions.
 await query("UPDATE rounds SET status='ended',ended_at=now() WHERE status='open' AND question IS NULL");
 // Recover interrupted close attempts: leave locked/hidden channels for management to reopen.
 await query("UPDATE tickets SET status='closed',locked=true,close_reason=COALESCE(close_reason,'Interrupted close; review archive before deleting'),closed_at=now() WHERE status='closing'");
 startDashboard(client,webHandlers);
 await client.login(token);
}

for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>{client.destroy();pool.end().finally(()=>process.exit(0));});

// Web requests share the same live Discord client and ticket mutation paths.
async function webContext(guildId:string,userId:string):Promise<Ctx|null>{
 const g=client.guilds.cache.get(guildId);if(!g)return null;
 const member=await g.members.fetch({user:userId,force:true}).catch(()=>null);if(!member)return null;
 const cfg=await config(g.id);
 const tier=managementTier(member.id,g.ownerId,member.permissions.has(P.Administrator),[...member.roles.cache.keys()],cfg);const manager=tier!=='reviewer';
 if(!manager){const panels=(await query('SELECT staff_roles FROM panels WHERE guild_id=$1',[guildId])).rows;if(!panels.some(p=>p.staff_roles.some((r:string)=>member.roles.cache.has(r))))return null;}
 return {g,member,cfg,manager,tier};
}
async function guildAudit(c:Ctx,action:string,detail=''){await query('INSERT INTO guild_audit(guild_id,actor,action,detail) VALUES($1,$2,$3,$4)',[c.g.id,c.member.id,action,detail]);}
const webHandlers:DashboardContext<Ctx>={
 context:webContext,
 async overview(c){
  const pp=(await query('SELECT * FROM panels WHERE guild_id=$1 ORDER BY id DESC',[c.g.id])).rows as Panel[];
  const panels=pp.filter(p=>c.manager||p.staff_roles.some(r=>c.member.roles.cache.has(r)));
  const ids=panels.map(p=>p.id);
  const rows=(await query("SELECT id,panel_id,route_label,owner_id,channel_id,status,claimed_by,locked,waiting,escalated,priority,verdict,created_at,closed_at FROM tickets WHERE guild_id=$1 AND (NOT voting OR (owner_id<>$2 AND NOT ($2=ANY(participants)))) AND (owner_id<>$2 OR $5::boolean) AND ($3::boolean OR (status='open' AND panel_id=ANY($4::bigint[]))) ORDER BY id DESC LIMIT 500",[c.g.id,c.member.id,c.manager,ids,c.tier==='owner'])).rows;
  const stats=(await query("SELECT count(*) FILTER(WHERE status='open') AS open,count(*) FILTER(WHERE status IN ('closed','deleted')) AS archived,count(*) FILTER(WHERE verdict='accept') AS accepted,count(*) FILTER(WHERE verdict='deny') AS denied FROM tickets WHERE guild_id=$1 AND (NOT voting OR (owner_id<>$2 AND NOT ($2=ANY(participants)))) AND (owner_id<>$2 OR $5::boolean) AND ($3::boolean OR (status='open' AND panel_id=ANY($4::bigint[])))",[c.g.id,c.member.id,c.manager,ids,c.tier==='owner'])).rows[0];
  const rounds=await query("SELECT r.ticket_id,r.deadline FROM rounds r JOIN tickets t ON t.id=r.ticket_id WHERE t.guild_id=$1 AND (NOT t.voting OR (t.owner_id<>$2 AND NOT ($2=ANY(t.participants)))) AND (t.owner_id<>$2 OR $5::boolean) AND t.status='open' AND r.status='open' AND r.deadline>now() AND ($3::boolean OR t.panel_id=ANY($4::bigint[]))",[c.g.id,c.member.id,c.manager,ids,c.tier==='owner']);
  const allRoles=c.manager?await c.g.roles.fetch():null;
  const channels=c.manager?await c.g.channels.fetch():null;
  const hiddenChannels=new Set(c.manager?(await query('SELECT channel_id FROM tickets WHERE guild_id=$1 AND voting AND (owner_id=$2 OR $2=ANY(participants))',[c.g.id,c.member.id])).rows.map(r=>r.channel_id):[]);
  return {guild:{id:c.g.id,name:c.g.name},user:{id:c.member.id,name:c.member.displayName,manager:c.manager,canForceClose:canForceClose(c),tier:c.tier,admin:c.tier==='owner'||c.tier==='co-owner'||c.member.permissions.has(P.Administrator)},panels:c.manager?panels:panels.map(p=>({id:p.id,title:p.title})),tickets:rows,stats,rounds:rounds.rows,settings:c.manager?c.cfg:null,roles:allRoles?[...allRoles.values()].filter(r=>r.id!==c.g.id&&!r.managed).map(r=>({id:r.id,name:r.name})):[],channels:channels?[...channels.values()].filter(ch=>ch&&!hiddenChannels.has(ch.id)&&(ch.type===ChannelType.GuildText||ch.type===ChannelType.GuildCategory)).map(ch=>({id:ch!.id,name:ch!.name,type:ch!.type})):[]};
 },
 async caseDetail(c,id){
  const {t,p}=await resolveTicket({},c,id);reviewerOnly(c,t,p);
  const round=await currentRound(t);
  const votes=round?(await query('SELECT actor,choice,reason,at FROM votes WHERE round_id=$1 ORDER BY at',[round.id])).rows:[];
  const opinions=(await query('SELECT actor,body,at FROM opinions WHERE ticket_id=$1 AND NOT EXISTS(SELECT 1 FROM recusals WHERE recusals.ticket_id=opinions.ticket_id AND recusals.actor=opinions.actor) ORDER BY at',[t.id])).rows;
  const noteRows=c.manager?(await query('SELECT actor,body,at FROM notes WHERE ticket_id=$1 ORDER BY id DESC',[t.id])).rows:[];
  const events=c.manager?(await query('SELECT actor,action,detail,at FROM audit WHERE ticket_id=$1 ORDER BY id DESC LIMIT 200',[t.id])).rows:[];
  const result=round?tally(votes as any,round.quorum,round.threshold):null;
  const active=round?.status==='open'&&round.deadline.getTime()>Date.now();
  const archive=c.manager?await one('SELECT 1 FROM transcripts WHERE ticket_id=$1 LIMIT 1',[t.id]):null;
  const previousAppeals=c.manager?(await query("SELECT id,status,verdict,created_at FROM tickets WHERE guild_id=$1 AND owner_id=$2 AND id<>$3 AND status NOT IN ('failed','pending') AND (NOT voting OR (owner_id<>$4 AND NOT ($4=ANY(participants)))) AND (owner_id<>$4 OR $5::boolean) ORDER BY id DESC LIMIT 50",[t.guild_id,t.owner_id,t.id,c.member.id,c.tier==='owner'])).rows:[];
  return {previousAppeals,ticket:t,panel:{title:p.title},round:round?{...round,active}:null,result:result?{...result,recommendation:active?null:result.recommendation}:null,opinions:opinions.map((o,n)=>({actor:c.manager?o.actor:'Reviewer '+(n+1),body:o.body,at:o.at})),votes:c.manager?votes:[],ownVote:votes.find(v=>v.actor===c.member.id)??null,notes:noteRows,audit:events,hasArchive:!!archive,attachments:c.manager?(await query('SELECT attachment_id,filename,size,error FROM archive_files WHERE ticket_id=$1',[t.id])).rows:[]};
 },
 async savePanel(c,id,body){
  managerOnly(c);return serial('config:'+c.g.id,async()=>{
  const current=await webContext(c.g.id,c.member.id);if(!current?.manager)err('Management access revoked.');c=current!;
  const data=validatePanel(body);for(const r of data.builder?.routes||[])if(r.category_id)await category(c.g,r.category_id);await category(c.g,data.category_id);await roles(c.g,data.staff_roles.join(' '));
  if(body.image_upload&&!body.remove_image)data.image_url=await savePanelImage(body.image_upload);
  let p:Panel;
  if(id){
   const prev=await getPanel(c.g.id,id);if(body.remove_image===true)data.image_url=null;else if(!data.image_url)data.image_url=prev.image_url||null;if(body.builder===undefined)data.builder=prev.builder||null;const next={...prev,...data};
   const affected=(await query("SELECT * FROM tickets WHERE panel_id=$1 AND status='open'",[prev.id])).rows as Ticket[];
   const synced:Ticket[]=[];
   try{for(const t of affected){await serial('ticket:'+t.id,()=>sync(c,t,next,false));synced.push(t);}
    p=await patch<Panel>('panels','id',prev.id,data);
   }catch(e){for(const t of synced)await sync(c,t,prev,false).catch(()=>{});throw e;}
   await updatePublished(c,p);await guildAudit(c,'Updated ticket opener',p.id);
  }else{
   const keys=Object.keys(data);p=(await one<Panel>('INSERT INTO panels(guild_id,'+keys.join(',')+') VALUES('+[c.g.id,...Object.values(data)].map((_,n)=>'$'+(n+1)).join(',')+') RETURNING *',[c.g.id,...Object.values(data)]))!;
   await guildAudit(c,'Created ticket opener',p.id);
  }
  return p;
  });
 },
 async publishPanel(c,id,channelId){
  managerOnly(c);return serial('config:'+c.g.id,async()=>{
   const current=await webContext(c.g.id,c.member.id);if(!current?.manager)err('Management access revoked.');c=current!;
   const p=await getPanel(c.g.id,id);if(!p.active)err('Enable the opener before publishing.');
   const ch=await textChannel(c.g,channelId);if(p.channel_id===channelId&&p.message_id){const existing=await ch.messages.fetch(p.message_id).catch(()=>null);if(existing){await existing.edit({...opener(p),flags:v2} as any);await guildAudit(c,'Updated published opener',p.id);return p;}}const msg=await ch.send({...opener(p),flags:v2} as any);
   const next=await patch<Panel>('panels','id',p.id,{channel_id:ch.id,message_id:msg.id});
   if(p.channel_id&&p.message_id){const old=await c.g.channels.fetch(p.channel_id).catch(()=>null);if(old?.type===ChannelType.GuildText)await old.messages.edit(p.message_id,{...card(p.title,'This opener has been replaced.'),flags:v2} as any).catch(()=>{});}
   await guildAudit(c,'Published ticket opener',p.id+' → '+channelId);return next;
  });
 },
 async saveSettings(c,body){
  managerOnly(c);return serial('config:'+c.g.id,async()=>{
   const current=await webContext(c.g.id,c.member.id);if(!current?.manager)err('Management access revoked.');c=current!;
   const old=await config(c.g.id);const validated=validateSettings({...body,decision_templates:body.decision_templates??old.decision_templates,workflow:body.workflow??old.workflow});
   const submitted=body.co_owner_ids===undefined?coOwnerIds(old):body.co_owner_ids;
   const ownerChanged=JSON.stringify(Array.isArray(submitted)?[...submitted].sort():submitted)!==JSON.stringify([...coOwnerIds(old)].sort());if(ownerChanged&&c.tier!=='owner')err('Only the server owner can appoint or remove co-owners.');
   const co_owner_ids=ownerChanged?await validateCoOwners(c,submitted):coOwnerIds(old);
   const data={...validated,co_owner_ids,co_owner_id:null};
   const roleChanged=JSON.stringify([...data.manager_roles].sort())!==JSON.stringify([...old.manager_roles].sort());
   if(roleChanged&&c.tier!=='owner'&&c.tier!=='co-owner'&&!c.member.permissions.has(P.Administrator))err('Only the owner, co-owner or administrator can change management roles.');
   await roles(c.g,data.manager_roles.join(' '),false);
   for(const set of Object.values(data.command_roles))await roles(c.g,set.join(' '),false);
   const next={...c,cfg:{...old,...data}};
   if(data.archive_channel)await privateArchiveChannel(next,data.archive_channel);if(data.archive_category)await category(c.g,data.archive_category);
   const synced:{t:Ticket;p:Panel}[]=[];
   try{if(roleChanged||ownerChanged){const tickets=(await query("SELECT * FROM tickets WHERE guild_id=$1 AND status IN ('open','closed') AND channel_id IS NOT NULL",[c.g.id])).rows as Ticket[];
     for(const t of tickets){const p=await getPanel(c.g.id,t.panel_id);try{await serial('ticket:'+t.id,()=>sync(next,t,p,false));synced.push({t,p});}catch(e){if(Number((e as any)?.code)!==10003)throw e;}}}
     const saved=await patch<Config>('guild_settings','guild_id',c.g.id,data);await guildAudit(c,'Updated server settings','Management, archives, voting, commands and messages');if(ownerChanged)await guildAudit(c,'Changed co-owners',co_owner_ids.join(' ')||'Removed');return saved;
   }catch(e){for(const {t,p} of synced)await sync({...c,cfg:old},t,p,false).catch(()=>{});throw e;}
  });
 },
 async act(c,id,action,body){
  const supported=['claim','unclaim','transfer','add','remove','close','reopen','lock','unlock','delete','rename','priority','note','escalate','move','respond','opinion','vote-start','vote','vote-time','vote-end','recuse','verdict','force-close'];
  if(!supported.includes(action))err('Unsupported ticket action.');
  const required=(key:string,max:number)=>{const v=body[key];if(typeof v!=='string'||!v.trim()||v.length>max)err('Enter a valid '+key+'.');return v.trim();};
  if(['add','remove','transfer'].includes(action))required('member',25);
  if(action==='move')required('category',25);
  if(['respond','note','opinion'].includes(action))required('message',3500);
  if(['close','force-close','escalate','recuse','verdict'].includes(action))required('reason',action==='verdict'?3000:action==='vote'?2000:1000);
  if(action==='rename')required('name',65);
  if(action==='priority'&&!['Low','Normal','High','Urgent'].includes(body.level))err('Invalid priority.');
  if(action==='vote'&&body.reason!==undefined&&(typeof body.reason!=='string'||body.reason.length>2000))err('Invalid reason.');
  if(action==='vote-start'){pollOptions(body);pollMinutes(body.duration,c.cfg.vote_hours*60);}
  if(action==='vote-time'){pollMinutes(body.duration);if(typeof body.round_id!=='string'||!/^\d+$/.test(body.round_id))err('Invalid vote ID.');}
  if(action==='vote'&&!choices.includes(body.choice))err('Invalid vote.');
  if(action==='verdict'&&!['accept','reduce','deny'].includes(body.choice))err('Invalid verdict.');
  if(action==='delete'&&body.confirm!=='DELETE')err('Type DELETE to confirm.');
  const validId=(x:string)=>{if(!/^\d{17,20}$/.test(x))err('Invalid Discord ID.');return x;};
  return serial('config:'+c.g.id,()=>serial('ticket:'+id,async()=>{
   const fresh=await webContext(c.g.id,c.member.id);if(!fresh)err('Access revoked.');const {t,p}=await resolveTicket({},fresh!,id);reviewerOnly(fresh!,t,p);
   const i={deferred:false,replied:false,reply:async()=>({ok:true}),options:{getString:(key:string)=>typeof body[key]==='string'?body[key]:null,getUser:()=>({id:validId(body.member)}),getChannel:()=>({id:validId(body.category)})}};
   await ticketCommand(i,fresh!,t,p,action,action==='delete'?'DELETE':undefined);return {ok:true};
  }));
 },
 async archive(c,id,kind,attachmentId){
  managerOnly(c);const {t,p}=await resolveTicket({},c,id);reviewerOnly(c,t,p);
  if(kind==='attachment')return archivedAttachment(t.id,attachmentId??'');
  if(kind==='management')return {name:'appeal-'+ticketNumber(t.id)+'-management.txt',attachment:Buffer.from(await managementRecord(t))};
  const snapshots=(await query('SELECT body,created_at FROM transcripts WHERE ticket_id=$1 ORDER BY id',[t.id])).rows;
  if(!snapshots.length)err('No transcript is saved for this case.');
  return {name:'appeal-'+ticketNumber(t.id)+'.txt',attachment:Buffer.from(snapshots.map((x,n)=>'===== ARCHIVE '+(n+1)+' · '+x.created_at.toISOString()+' =====\n'+cleanTranscript(x.body)).join('\n\n'))};
 },
 async audit(c){managerOnly(c);return {settings:(await query('SELECT actor,action,detail,at FROM guild_audit WHERE guild_id=$1 ORDER BY id DESC LIMIT 200',[c.g.id])).rows,cases:(await query('SELECT a.ticket_id,a.actor,a.action,a.detail,a.at FROM audit a JOIN tickets t ON t.id=a.ticket_id WHERE t.guild_id=$1 AND (NOT t.voting OR (t.owner_id<>$2 AND NOT ($2=ANY(t.participants)))) AND (t.owner_id<>$2 OR $3::boolean) ORDER BY a.id DESC LIMIT 200',[c.g.id,c.member.id,c.tier==='owner'])).rows};}
};

start().catch(e=>{console.error('Startup failed',e instanceof Error?e.name:'Error');process.exit(1);});
