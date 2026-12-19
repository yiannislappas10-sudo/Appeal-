import {tally,type PollOptions} from './core.js';
const snowflake=(v:string|undefined):v is string=>!!v&&/^\d{17,20}$/.test(v);
export function automationConfig(env=process.env){
 const {APPEAL_AUTO_SOURCE_GUILD_ID:sourceGuild,APPEAL_AUTO_TARGET_GUILD_ID:targetGuild,APPEAL_UNBAN_SECRET:secret,MOONIE_USER_ID:human,MOONIE_BOT_TOKEN:bot,MOONIE_INVITE_URL:invite}=env;
 if(!snowflake(sourceGuild)||!snowflake(targetGuild)||!secret||(!snowflake(human)&&!bot)||(human&&bot))return null;
 if(bot&&(!invite||!/^https:\/\/(?:discord\.gg\/|discord\.com\/invite\/)[\w-]+$/.test(invite)))return null;
 return {sourceGuild,targetGuild,secret,human,bot,invite};
}
export function eligibleAutoVote(options:PollOptions|null|undefined,manager:boolean,hasVerdict:boolean){
 return !!(manager&&!hasVerdict&&options?.accept?.toLowerCase()==='unban'&&options.deny?.toLowerCase()==='keep ban'&&!options.reduce);
}
export function deadlineDecision(votes:{choice:string}[],quorum:number,threshold:number){
 const result=tally(votes,quorum,threshold).recommendation;
 return result==='accept'||result==='deny'?result:null;
}
export async function slothUnban(cfg:NonNullable<ReturnType<typeof automationConfig>>,userId:string,ticketId:string,roundId:string,fetcher:typeof fetch=fetch){
 const r=await fetcher('https://sloth-website-production.up.railway.app/api/internal/appeal-unban',{
  method:'POST',headers:{'Content-Type':'application/json','X-Appeal-Secret':cfg.secret},
  body:JSON.stringify({sourceGuild:cfg.sourceGuild,targetGuild:cfg.targetGuild,userId,ticketId,roundId}),redirect:'error',signal:AbortSignal.timeout(20000)
 });
 if(!r.ok||!(await r.json()).ok)throw Error('Sloth could not confirm the unban.');
}
export async function moonieBotDM(token:string,userId:string,content:string,fetcher:typeof fetch=fetch){
 const send=async(path:string,body:unknown)=>{
  const response=await fetcher('https://discord.com/api/v10'+path,{method:'POST',headers:{Authorization:'Bot '+token,'Content-Type':'application/json'},body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(10000)});
  if(!response.ok)throw Error('Moonie DM failed.');
  return await response.json();
 };
 const dm=await send('/users/@me/channels',{recipient_id:userId});
 if(!snowflake(dm.id))throw Error('Invalid DM channel.');
 await send('/channels/'+dm.id+'/messages',{content,allowed_mentions:{parse:[]}});
}
