import {getBuilder,groupRoutes} from './panel-builder.js';
import {ButtonStyle,MessageFlags,ComponentType,PermissionFlagsBits as P} from 'discord.js';
import type {Panel,Ticket} from './db.js';
import {ticketNumber,escapeText} from './core.js';
export const v2=MessageFlags.IsComponentsV2;
export const privateV2=v2|MessageFlags.Ephemeral;
export const line=(content:string)=>({type:ComponentType.TextDisplay,content:content.slice(0,4000)});
export const sep=()=>({type:ComponentType.Separator,divider:true,spacing:1});
export const button=(custom_id:string,label:string,style=ButtonStyle.Secondary,disabled=false)=>({type:ComponentType.Button,custom_id,label,style,disabled});
export const row=(...components:any[])=>({type:ComponentType.ActionRow,components});
export const select=(custom_id:string,placeholder:string,options:{label:string;value:string;description?:string}[])=>row({type:ComponentType.StringSelect,custom_id,placeholder,options});
export const card=(title:string,body:string,controls:any[]=[],color=0x5865f2)=>({components:[{type:ComponentType.Container,accent_color:color,components:[line('## '+title.slice(0,150)),sep(),line(body.slice(0,3700)),...(controls.length?[sep(),...controls]:[])]}],allowedMentions:{parse:[]}});
export const opener=(p:Panel)=>{
 const b=getBuilder(p), controls:any[]=[];
 const groups=groupRoutes(b);
 for(const [index,group] of groups.entries()){
  if(index)controls.push(sep());
  if(group.label)controls.push(line('**'+group.label+'**'));
  if(b.mode!=='dropdown'){
   const buttons=group.routes.map(r=>button('open:'+p.id+':'+r.id,r.label,r.style));
   for(let n=0;n<buttons.length;n+=5)controls.push(row(...buttons.slice(n,n+5)));
  }
  if(b.mode!=='buttons')controls.push(select('open-select:'+p.id+(group.key?':'+group.key:''),group.label||'Choose a ticket type',group.routes.map(r=>({label:r.label,value:r.id,...(r.description?{description:r.description}:{})}))));
 }
 if(groups.length>1&&b.extras.length)controls.push(sep());
 if(b.extras.length)controls.push(row(...b.extras.map(x=>x.kind==='link'?{type:ComponentType.Button,style:ButtonStyle.Link,label:x.label,url:x.value}:button('panel-info:'+p.id+':'+x.id,x.label,x.style))));
 const out=card(p.title,p.description,controls,p.color);
 if(p.image_url)out.components[0].components.splice(3,0,{type:ComponentType.MediaGallery,items:[{media:{url:p.image_url}}]} as any);
 return out;
};
export const header=(t:Ticket,p:Panel)=>{
 const closed=t.status!=='open';
 const body=[p.welcome,'','**Opened by:** <@'+t.owner_id+'>','**Assigned reviewer:** '+(t.claimed_by?'<@'+t.claimed_by+'>':'Unclaimed'),'**Status:** '+(closed?t.status:(t.voting?'Staff voting':t.locked?'Locked':t.waiting?'Awaiting response':'Open')),'**Priority:** '+t.priority,(t.escalated?'**Escalated to management**':''),'',...(t.route_label?['**Ticket type:** '+escapeText(t.route_label),'**Responses:** '+escapeText(t.answer)]:['**Question:** '+escapeText(p.question),'**Appeal:** '+escapeText(t.answer)])].filter(Boolean).join('\n');
 return card('Appeal #'+ticketNumber(t.id),body,[row(button('ticket:claim:'+t.id,t.claimed_by?'Unclaim':'Claim'),button('ticket:manage:'+t.id,'Manage'),button('ticket:close:'+t.id,'Close',ButtonStyle.Danger,closed))],closed?0xb34444:p.color);
};
export const basicView=[P.ViewChannel,P.ReadMessageHistory];
export const canTalk=[...basicView,P.SendMessages,P.AttachFiles,P.EmbedLinks,P.AddReactions];
export const denyTalk=[P.SendMessages,P.SendMessagesInThreads,P.CreatePublicThreads,P.CreatePrivateThreads,P.AddReactions];
export function overwrites(guildId:string,botId:string,t:Ticket,p:Panel,managerRoles:string[],coOwnerId?:string|string[]|null,primaryOwnerId?:string|null){
 const map=new Map<string,any>();
 map.set(guildId,{id:guildId,type:0,deny:[P.ViewChannel]});
 const managers=managerRoles.filter(x=>x!==guildId);
 if(t.status==='open'||t.status==='pending'){
  for(const id of p.staff_roles.filter(r=>r!==guildId))map.set(id,{id,type:0,allow:canTalk,deny:[P.CreatePublicThreads,P.CreatePrivateThreads]});
  for(const id of [t.owner_id,...t.participants])map.set(id,{id,type:1,allow:t.locked?basicView:canTalk,deny:t.locked?denyTalk:[P.CreatePublicThreads,P.CreatePrivateThreads]});
 }
 for(const id of managers)map.set(id,{id,type:0,allow:canTalk});
 if(t.status==='closed'||t.status==='deleted'||t.status==='closing')for(const id of [t.owner_id,...t.participants])map.set(id,{id,type:1,deny:[P.ViewChannel]});
 for(const id of Array.isArray(coOwnerId)?coOwnerId:coOwnerId?[coOwnerId]:[])if(id!==t.owner_id&&id!==botId)map.set(id,{id,type:1,allow:canTalk,deny:[P.CreatePublicThreads,P.CreatePrivateThreads]});
 if(primaryOwnerId&&primaryOwnerId!==botId)map.set(primaryOwnerId,{id:primaryOwnerId,type:1,allow:canTalk,deny:[P.CreatePublicThreads,P.CreatePrivateThreads]});
 if(t.voting)for(const id of [t.owner_id,...t.participants])if(id!==botId)map.set(id,{id,type:1,deny:[P.ViewChannel,...denyTalk]});
 map.set(botId,{id:botId,type:1,allow:[...canTalk,P.ManageChannels,P.ManageMessages,P.ManageRoles]});
 return [...map.values()];
}
