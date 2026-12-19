import {createHmac} from 'node:crypto';
import {tally,type PollOptions} from './core.js';
export const APPEAL_GUILD='1578770984046166078';
export function winningUnban(options:PollOptions|null,votes:{choice:string}[],quorum:number,threshold:number){
 return !!options?.accept&&/^unban(?:\s+(?:member|user|appellant|him|her|them))?$/i.test(options.accept.trim())&&tally(votes,quorum,threshold).recommendation==='accept';
}
export async function executeSlothUnban(input:{sourceGuildId:string;caseId:string;roundId:string;userId:string},secret:string,fetcher:typeof fetch=fetch){
 if(!secret||input.sourceGuildId!==APPEAL_GUILD)throw Error('Automatic unban is not configured for this server.');
 const i={...input,issuedAt:Date.now()};
 const signature=createHmac('sha256',secret).update([i.sourceGuildId,i.caseId,i.roundId,i.userId,i.issuedAt].join(':')).digest('hex');
 const r=await fetcher('https://sloth-website-production.up.railway.app/api/appeal/unban',{method:'POST',headers:{'Content-Type':'application/json','X-Appeal-Signature':signature},body:JSON.stringify(i),redirect:'error',signal:AbortSignal.timeout(25000)});
 if(!r.ok)throw Error('Sloth could not complete the appeal action yet.');
 const d=await r.json() as {status:string;invite?:string};
 if(!['ready','not_banned','ban_changed','unbanned_no_invite'].includes(d.status))throw Error('Unexpected Sloth response.');
 if(d.status==='ready'&&(!d.invite||!/^https:\/\/discord\.gg\/[a-zA-Z0-9_-]+$/.test(d.invite)))throw Error('Invalid invite returned by Sloth.');
 return d;
}
