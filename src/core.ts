export type Choice = 'accept' | 'reduce' | 'deny' | 'abstain';
export const choices: Choice[] = ['accept','reduce','deny','abstain'];
export const label = (choice: string) => ({accept:'Accept appeal',reduce:'Reduce punishment',deny:'Deny appeal',abstain:'Abstain'} as Record<string,string>)[choice] ?? choice;
export const ticketNumber = (id: string | number) => String(id).padStart(4,'0');
export const channelName = (t: {id:string; status:string; locked:boolean; claimed_by:string|null; waiting:boolean; escalated:boolean; custom_name:string|null}) => {
  const marker = t.status === 'closed' ? '🔴' : t.locked ? '🔒' : t.escalated ? '🟣' : t.waiting ? '🟡' : t.claimed_by ? '🔵' : '🟢';
  const base = (t.custom_name || 'appeal').toLowerCase().replace(/[^a-z0-9-]+/g,'-').replace(/^-+|-+$/g,'').slice(0,65) || 'appeal';
  return marker+'・'+base+'-'+ticketNumber(t.id);
};
export const escapeText = (s: string) => s.replace(/([\\`*_~|>\[\]])/g,'\\$1').replace(/@/g,'@\u200b');
export const tally = (votes: {choice: string}[], quorum: number, threshold: number) => {
  const counts = {accept:0,reduce:0,deny:0,abstain:0};
  for (const {choice} of votes) if (choices.includes(choice as Choice)) counts[choice as Choice]++;
  const total = Object.values(counts).reduce((a,b)=>a+b,0);
  const decisive = total-counts.abstain;
  const winner = (['accept','reduce','deny'] as const).find(c=>decisive>0 && counts[c]/decisive>=threshold/100 && counts[c]>decisive/2);
  return {counts,total,decisive,recommendation: total >= quorum && winner ? winner : null};
};
export function parseIds(value:string): string[] {
  const ids = value.trim().split(/[ ,]+/).filter(Boolean).map(s=>s.replace(/^<@&?(\d+)>$/,'$1').replace(/^<#(\d+)>$/,'$1'));
  if(ids.some(s=>!/^\d{17,20}$/.test(s))) throw Error('Use Discord IDs or mentions separated by spaces.');
  return [...new Set(ids)];
}
export const canReview = (isManager:boolean, roles:string[], staffRoles:string[], actor:string, appellant:string) =>
  actor!==appellant && (isManager || staffRoles.some(r=>roles.includes(r)));
export const isMemberAllowed = (ticket:{status:string; owner_id:string; participants:string[]},id:string) => ticket.status==='open' && (ticket.owner_id===id || ticket.participants.includes(id));
export const cleanName=(s:string)=>s.replace(/[^\w.-]/g,'_').replace(/^\.+/,'').slice(0,100)||'attachment';

export type PollOptions=Partial<Record<Choice,string>>;
export function pollOptions(input:{question?:unknown;accept?:unknown;deny?:unknown;reduce?:unknown}){
 const field=(v:unknown,fallback:string,max:number)=>{if(v===undefined||v===null||v==='')return fallback;if(typeof v!=='string'||!v.trim()||v.trim().length>max)throw Error('Invalid poll question or option.');return v.trim();};
 const question=field(input.question,'Should this appeal be accepted?',200),options:PollOptions={accept:field(input.accept,'Accept appeal',60),deny:field(input.deny,'Deny appeal',60)};
 const third=field(input.reduce,'',60);if(third)options.reduce=third;
 if(new Set(Object.values(options).map(v=>v.toLowerCase())).size!==Object.keys(options).length)throw Error('Poll options must be different.');
 return {question,options};
}
export function displayedPollOptions(options:PollOptions|null|undefined):PollOptions{return options??Object.fromEntries(choices.map(k=>[k,label(k)]));}
