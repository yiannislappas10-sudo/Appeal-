import {createHmac} from 'node:crypto';
import {tally,type PollOptions} from './core.js';
export const APPEAL_GUILD='1578770984046166078';
export function winningUnban(options:PollOptions|null,votes:{choice:string}[],quorum:number,threshold:number){
 return !!options?.accept&&/^unban(?:\s+(?:member|user|appellant|him|her|them))?$/i.test(options.accept.trim())&&tally(votes,quorum,threshold).recommendation==='accept';
}
export const punishmentTypes=['ban','mute','timeout','jail','kick','game-ban','manual'] as const;
export type PunishmentType=typeof punishmentTypes[number];
export type AutoAction=Exclude<PunishmentType,'manual'>;
export type DiscordAutoAction=Exclude<AutoAction,'game-ban'>;
// Previously configured in-game buttons may use the old Discord-ban type.
export function gameBanType(type:PunishmentType|null|undefined,label?:string|null):PunishmentType|null|undefined{
 const name=(label||'').toLowerCase().replace(/[^a-z]+/g,' ').trim();
 if((!type||type==='ban'||type==='manual')&&/\bin\s*game\s+ban\b/.test(name)&&!/(?:discord|server)\s+ban/.test(name))return 'game-ban';
 return type;
}
export const presets:Record<AutoAction,{accept:string;deny:string}>={ban:{accept:'Unban',deny:'Keep ban'},mute:{accept:'Unmute',deny:'Keep mute'},timeout:{accept:'Remove timeout',deny:'Keep timeout'},jail:{accept:'Unjail',deny:'Keep jail'},kick:{accept:'Allow rejoin',deny:'Deny rejoin'},'game-ban':{accept:'Unban',deny:'Keep ban'}};
export function votePreset(type?:PunishmentType|null){return type&&type!=='manual'?presets[type]:undefined;}
export function configuredAction(type:PunishmentType|null|undefined,options:PollOptions|null):AutoAction|null{
 if(!type)return options?.accept&&/^unban(?:\s+(?:member|user|appellant|him|her|them))?$/i.test(options.accept.trim())?'ban':null;
 const preset=votePreset(type);
 return type!=='manual'&&preset&&options?.accept===preset.accept&&options?.deny===preset.deny?type:null;
}
export function winningAction(type:PunishmentType|null|undefined,options:PollOptions|null,votes:{choice:string}[],quorum:number,threshold:number):AutoAction|null{
 return tally(votes,quorum,threshold).recommendation==='accept'?configuredAction(type,options):null;
}
export function autoAppealQuorum(type:PunishmentType|null|undefined,options:PollOptions|null,configured:number,guildId:string){
 return guildId===APPEAL_GUILD&&configuredAction(type,options)?1:configured;
}
export async function executeSlothUnban(input:{sourceGuildId:string;caseId:string;roundId:string;userId:string;action?:DiscordAutoAction},secret:string,fetcher:typeof fetch=fetch){
 if((input.action as AutoAction)==='game-ban')throw Error('In-game bans must never be sent to Sloth.');
 if(!secret||input.sourceGuildId!==APPEAL_GUILD)throw Error('Automatic unban is not configured for this server.');
 const i={...input,issuedAt:Date.now()};
 const signature=createHmac('sha256',secret).update([i.sourceGuildId,i.caseId,i.roundId,i.userId,i.issuedAt,...(i.action?[i.action]:[])].join(':')).digest('hex');
 const r=await fetcher('https://sloth-website-production.up.railway.app/api/appeal/unban',{method:'POST',headers:{'Content-Type':'application/json','X-Appeal-Signature':signature},body:JSON.stringify(i),redirect:'error',signal:AbortSignal.timeout(25000)});
 if(!r.ok)throw Error('Sloth could not complete the appeal action yet.');
 const d=await r.json() as {status:string;invite?:string};
 if(!['ready','not_banned','ban_changed','unbanned_no_invite','released_no_invite','not_active','punishment_changed'].includes(d.status))throw Error('Unexpected Sloth response.');
 if(d.status==='ready'&&(!i.action||i.action==='ban'||i.action==='kick')&&(!d.invite||!/^https:\/\/discord\.gg\/[a-zA-Z0-9_-]+$/.test(d.invite)))throw Error('Invalid invite returned by Sloth.');
 return d;
}
