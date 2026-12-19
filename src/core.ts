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

// A simple human-readable duration, always bounded to the existing seven-day limit.
export function pollMinutes(value:unknown,fallback?:number):number {
 if(value===undefined||value===null||value===''){
  if(fallback!==undefined&&Number.isInteger(fallback)&&fallback>=1&&fallback<=10080)return fallback;
  throw Error('Enter a duration (e.g. 30m, 2h, 1d).');
 }
 if(typeof value!=='string'||value.length>60)throw Error('Enter a duration (e.g. 30m, 2h, 1d).');
 const raw=value.trim().toLowerCase();
 let minutes=0;
 if(/^\d+$/.test(raw))minutes=Number(raw);
 else {
  const tokens=raw.match(/\d+\s*[dhm]/g)||[];
  if(!tokens.length||tokens.join('').replace(/\s/g,'')!==raw.replace(/\s/g,''))throw Error('Use minutes, hours or days (e.g. 1h 30m).');
  const units=new Set<string>();
  for(const token of tokens){const unit=token.slice(-1);if(units.has(unit))throw Error('Each duration unit may only be used once.');units.add(unit);minutes+=Number(token.slice(0,-1).trim())*({d:1440,h:60,m:1}[unit]||0);}
 }
 if(!Number.isSafeInteger(minutes)||minutes<1||minutes>10080)throw Error('Poll duration must be between 1 minute and 7 days.');
 return minutes;
}

export function appealTimingNotice(ticketId:string,deadline:Date,updated=false){
 const unix=Math.floor(deadline.getTime()/1000);
 return {
  title:updated?'Appeal response timeframe updated':'Your appeal is under review',
  body:'Your appeal #'+ticketNumber(ticketId)+' is being reviewed. You can expect a response by **<t:'+unix+':F>** (<t:'+unix+':R>).\n\nYour ticket is temporarily unavailable while the review takes place. We will notify you if the timeframe changes.'
 };
}

export function voteArchiveReason(roundId:string,options:PollOptions|null,votes:{choice:string}[],quorum:number,threshold:number){
 const result=tally(votes,quorum,threshold),displayed=displayedPollOptions(options);
 return 'Vote #'+roundId+' ended. '+Object.entries(displayed).map(([k,v])=>v+': '+result.counts[k as Choice]).join(' | ')+'. Recommendation: '+(result.recommendation?(displayed[result.recommendation]||label(result.recommendation)):'No majority / quorum; management review required')+'. This is a vote-end snapshot, not an automatic verdict.';
}
