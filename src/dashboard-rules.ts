import {validateBuilder} from './panel-builder.js';
import type {Config} from './db.js';
export const messageDefaults={opened_title:'Ticket opened',response_title:'Response from {reviewer}',closed_title:'Appeal #{case} closed',verdict_title:'Appeal verdict — {verdict}'} as const;
export type MessageKey=keyof typeof messageDefaults;
export const restrictedCommands=['respond','claim','unclaim','transfer','add','remove','close','lock','unlock','rename','priority','note','escalate','move','opinion','opinions','vote-start','vote','vote-results','recuse','ticket-info'];
export function messageTemplate(cfg:Config,key:MessageKey,values:Record<string,string>){
 return (cfg.message_templates?.[key]||messageDefaults[key]).replace(/\{(case|reviewer|verdict)\}/g,(_,k:string)=>values[k]??'').slice(0,150);
}
export function checkCommandRole(cfg:Config,cmd:string,roles:string[],manager:boolean){
 const allowed=cfg.command_roles?.[cmd];return manager||!allowed?.length||allowed.some(r=>roles.includes(r));
}
const fail=(s:string):never=>{throw Error(s);};
export function stringField(v:unknown,name:string,max:number,optional=false){
 if(typeof v!=='string')return fail(name+' must be text.');
 const s=v.trim();if(s.length>max||(!optional&&!s))return fail(name+' must be '+(optional?'at most ':'1–')+max+' characters.');return s;
}
export function numberField(v:unknown,name:string,min:number,max:number){
 if(typeof v!=='number'||!Number.isInteger(v)||v<min||v>max)return fail(name+' must be an integer from '+min+' to '+max+'.');return v;
}
export function snowflake(v:unknown){if(typeof v!=='string'||!/^\d{17,20}$/.test(v))return fail('Invalid Discord ID.');return v;}
export function roleIds(v:unknown){if(!Array.isArray(v)||v.length>50) return fail('Invalid role list.');return [...new Set(v.map(snowflake))];}
export function validatePanel(v:any){
 const color=numberField(v.color,'Accent color',0,0xffffff);
 const image_url=stringField(v.image_url??'','Image URL',1000,true);
 if(image_url){let url:URL;try{url=new URL(image_url);}catch{return fail('Invalid image URL.');}if(url.protocol!=='https:'||url.username||url.password)return fail('Use a HTTPS image URL.');}
 const channel_prefix=stringField(v.channel_prefix??'appeal','Channel prefix',65);if(!/^[a-z0-9-]+$/.test(channel_prefix))return fail('Channel prefix must contain lowercase letters, numbers and hyphens.');
 if(typeof v.require_claim!=='boolean'||typeof v.active!=='boolean')return fail('Invalid toggle.');
 const staff_roles=roleIds(v.staff_roles);if(!staff_roles.length)return fail('Select at least one reviewer role.');
 return {title:stringField(v.title,'Title',100),description:stringField(v.description,'Description',1500),button_label:stringField(v.button_label,'Button label',80),welcome:stringField(v.welcome,'Welcome message',500),question:stringField(v.question,'Opening question',200),category_id:snowflake(v.category_id),staff_roles,color,max_open:numberField(v.max_open,'Ticket limit',1,10),cooldown:numberField(v.cooldown,'Cooldown',0,86400),require_claim:v.require_claim,active:v.active,image_url:image_url||null,channel_prefix,builder:validateBuilder(v.builder)};
}
export function validateSettings(v:any){
 const templates:Record<string,string>={};
 for(const k of Object.keys(messageDefaults)){const t=v.message_templates?.[k];if(t!==undefined)templates[k]=stringField(t,k,150);}
 const command_roles:Record<string,string[]>={};
 for(const k of restrictedCommands){const ids=v.command_roles?.[k];if(ids!==undefined)command_roles[k]=roleIds(ids);}
 const decision_templates:Record<string,string>={};
 for(const k of ['accept','reduce','deny'])if(v.decision_templates?.[k]!==undefined)decision_templates[k]=stringField(v.decision_templates[k],k,3000,true);
 const w=v.workflow??{},warn_hours=numberField(w.warn_hours??24,'Warning delay',1,720),close_hours=numberField(w.close_hours??48,'Closing delay',2,1440);
 if(close_hours<=warn_hours)fail('Closing delay must exceed warning delay.');
 const workflow={inactivity:w.inactivity===true,warn_hours,close_hours,reminder_minutes:numberField(w.reminder_minutes??30,'Deadline reminder',0,1440)};
 return {decision_templates,workflow,manager_roles:roleIds(v.manager_roles),archive_channel:v.archive_channel?snowflake(v.archive_channel):null,archive_category:v.archive_category?snowflake(v.archive_category):null,quorum:numberField(v.quorum,'Quorum',1,1000),threshold:numberField(v.threshold,'Majority',51,100),vote_hours:numberField(v.vote_hours,'Vote duration',1,168),message_templates:templates,command_roles};
}

export function coOwnerIds(cfg:Config){return cfg.co_owner_ids??(cfg.co_owner_id?[cfg.co_owner_id]:[]);}
export function managementTier(userId:string,ownerId:string,administrator:boolean,roles:string[],cfg:Config){
 if(userId===ownerId||userId===cfg.primary_owner_id)return 'owner';
 if(coOwnerIds(cfg).includes(userId))return 'co-owner';
 if(administrator||cfg.manager_roles.some(r=>roles.includes(r)))return 'manager';
 return 'reviewer';
}
export function canOverrideVerdict(actor:string,ownerId:string,previousActor:string|null|undefined,primaryOwnerId?:string|null){
 if(primaryOwnerId&&previousActor===primaryOwnerId)return actor===primaryOwnerId;
 return actor===primaryOwnerId||actor===ownerId||previousActor!==ownerId;
}

export function ownerGuild(guilds:{id:string;ownerId:string}[],userId:string,configuredGuild?:string){
 if(configuredGuild)return guilds.find(g=>g.id===configuredGuild)?.id;
 const owned=guilds.filter(g=>g.ownerId===userId);
 if(owned.length===1)return owned[0].id;
 if(guilds.length===1)return guilds[0].id;
 return undefined;
}
export function canManageCase(tier:string,authorizedReviewer:boolean,actor:string,appellant:string){
 return tier==='owner'||(actor!==appellant&&authorizedReviewer);
}
