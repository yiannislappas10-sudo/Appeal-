import {punishmentTypes,type PunishmentType} from './auto-unban.js';
import type {Panel} from './db.js';
import {stringField,snowflake} from './dashboard-rules.js';
export type Question={label:string;required:boolean;long:boolean};
export type Route={id:string;label:string;description:string;style:number;category_id:string|null;questions:Question[];punishment_type?:PunishmentType};
export type Extra={id:string;label:string;kind:'link'|'info';value:string;style:number};
export type Builder={mode:'buttons'|'dropdown'|'both';routes:Route[];extras:Extra[];split_bans?:boolean};
export function groupRoutes(b:Builder):{key:string;label:string;routes:Route[]}[]{
 const isBan=(r:Route)=>r.punishment_type==='ban'||r.punishment_type==='game-ban'||(!r.punishment_type&&/\b(?:ban|unban)\b/i.test(r.label));
 const bans=b.routes.filter(isBan),others=b.routes.filter(r=>!isBan(r));
 return b.split_bans&&bans.length&&others.length?[{key:'ban',label:'Ban appeals',routes:bans},{key:'other',label:'Other punishments',routes:others}]:[{key:'',label:'',routes:b.routes}];
}
const invalid=()=>{throw Error('Invalid panel controls.');};
export function getBuilder(p:Panel):Builder{
 return p.builder??{mode:'buttons',routes:[{id:'default',label:p.button_label,description:'',style:1,category_id:null,questions:[{label:p.question,required:true,long:true}]}],extras:[]};
}
export function validateBuilder(v:any):Builder|null{
 if(v==null)return null;
 if((v.split_bans!==undefined&&typeof v.split_bans!=='boolean')||!['buttons','dropdown','both'].includes(v.mode)||!Array.isArray(v.routes)||!v.routes.length||v.routes.length>10||!Array.isArray(v.extras)||v.extras.length>5) return invalid();
 const ids=new Set<string>();
 const id=(s:any)=>{if(typeof s!=='string'||!/^[-a-zA-Z0-9]{1,24}$/.test(s)||ids.has(s))return invalid();ids.add(s);return s;};
 const style=(n:any)=>{if(![1,2,3,4].includes(n))return invalid();return n;};
 const routes=v.routes.map((r:any):Route=>{
  if(!Array.isArray(r.questions)||r.questions.length>5||!r.questions.length)return invalid();
  if(r.punishment_type!==undefined&&!punishmentTypes.includes(r.punishment_type))return invalid();
  return {...(r.punishment_type?{punishment_type:r.punishment_type}:{}),id:id(r.id),label:stringField(r.label,'Ticket type',80),description:stringField(r.description??'','Dropdown description',100,true),style:style(r.style),category_id:r.category_id?snowflake(r.category_id):null,questions:r.questions.map((q:any)=>{if(typeof q.required!=='boolean'||typeof q.long!=='boolean')return invalid();return {label:stringField(q.label,'Question',45),required:q.required,long:q.long};})};
 });
 const extras=v.extras.map((x:any):Extra=>{
  if(!['link','info'].includes(x.kind))return invalid();
  const value=stringField(x.value,'Button content',x.kind==='link'?512:1500);
  if(x.kind==='link'){const u=new URL(value);if(u.protocol!=='https:'||u.username||u.password)return invalid();}
  return {id:id(x.id),label:stringField(x.label,'Button label',80),kind:x.kind,value,style:style(x.style)};
 });
 return {mode:v.mode,routes,extras,...(v.split_bans!==undefined?{split_bans:v.split_bans}:{})};
}
