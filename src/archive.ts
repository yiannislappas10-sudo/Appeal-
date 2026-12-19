import {mkdir,writeFile,rename,readFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import type {TextChannel,Message} from 'discord.js';
import {query,one,audit,type Ticket} from './db.js';
import {cleanName,ticketNumber} from './core.js';
const root=resolve(process.env.DATA_DIR||'data');
const maxBytes=25*1024*1024;
const allowedHosts=new Set(['cdn.discordapp.com','media.discordapp.net']);
async function saveAttachment(t:Ticket,a:{id:string;name:string|null;url:string;size:number}){
 const old=await one<{disk_path:string|null}>('SELECT disk_path FROM archive_files WHERE ticket_id=$1 AND attachment_id=$2',[t.id,a.id]);
 if(old?.disk_path)return 'Archived: '+a.name;
 let path:string|null=null,error:string|null=null;
 try{
  if(!allowedHosts.has(new URL(a.url).hostname)||new URL(a.url).protocol!=='https:')throw Error('Unsupported attachment source');
  if(a.size>maxBytes)throw Error('Exceeds 25 MiB per-file archive limit');
  const response=await fetch(a.url,{redirect:'error',signal:AbortSignal.timeout(20000)});
  if(!response.ok||!response.body)throw Error('Download failed');
  const reader=response.body.getReader();let size=0;const chunks:Uint8Array[]=[];
  for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>maxBytes){await reader.cancel();throw Error('Attachment too large');}chunks.push(value);}
  const dir=join(root,t.guild_id,t.id,'attachments');await mkdir(dir,{recursive:true});
  path=join(dir,a.id+'-'+cleanName(a.name||'attachment'));
  await writeFile(path+'.tmp',Buffer.concat(chunks));await rename(path+'.tmp',path);
 }catch(e){error=e instanceof Error?e.message:'Download failed';path=null;}
 await query('INSERT INTO archive_files(ticket_id,attachment_id,filename,disk_path,size,error) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(ticket_id,attachment_id) DO UPDATE SET disk_path=EXCLUDED.disk_path,error=EXCLUDED.error',[t.id,a.id,a.name||'attachment',path,a.size,error]);
 return path?'Archived: '+a.name:'Not downloaded: '+a.name+' ('+error+')';
}
// Keep human-readable Components V2 content, not control metadata or poll results.
type TranscriptComponent={type?:number;content?:string;custom_id?:string;components?:TranscriptComponent[];accessory?:TranscriptComponent};
function walkComponents(components:TranscriptComponent[]):TranscriptComponent[]{
 return components.flatMap(c=>[c,...walkComponents(c.components??[]),...walkComponents(c.accessory?[c.accessory]:[])]);
}
export function archiveComponentText(components:TranscriptComponent[]){
 const nodes=walkComponents(components);
 // Poll buttons are machine-generated and identify our confidential voting message.
 if(nodes.some(c=>c.custom_id?.startsWith('poll:'))||nodes.some(c=>c.custom_id?.startsWith('ticket:manage:')))return null;
 return nodes.filter(c=>c.type===10&&typeof c.content==='string').map(c=>c.content).join('\n');
}
// Existing snapshots may contain an old generated vote-summary header or component JSON.
// Keep the original stored records intact, but never include those generated details in new exports.
export function cleanTranscript(body:string){
 const headerEnd=body.indexOf('\nOriginal answer: ');
 if(headerEnd>=0){
  const header=body.slice(0,headerEnd).replace(/^(Archive reason|Closing reason): Vote #\d+ ended\.[\s\S]*?This is a vote-end snapshot, not an automatic verdict\.$/m,'$1: Ticket conversation snapshot');
  body=header+body.slice(headerEnd);
 }
 if(!body.includes('\nMESSAGES (visible history)'))return body;
 const blocks=body.split(/\n\n(?=\[\d{4}-\d{2}-\d{2}T[^\]]+\] )/);
 return blocks.flatMap((block,n)=>{
  if(n===0)return [block];
  let omit=false;
  const lines=block.split('\n').flatMap(line=>{
   if(!line.startsWith('Components: '))return [line];
   try{const parsed=JSON.parse(line.slice(12));if(!Array.isArray(parsed))return [line];const content=archiveComponentText(parsed);if(content===null){omit=true;return [];}return content?[content]:[];}catch{return [line];}
  });
  return omit?[]:[lines.join('\n')];
 }).join('\n\n');
}
export async function collectTranscript(t:Ticket,ch:TextChannel,reason:string,roundId?:string){
 const messages:Message[]=[];let before:string|undefined;
 for(;;){const batch=await ch.messages.fetch({limit:100,before});if(!batch.size)break;messages.push(...batch.values());before=batch.last()!.id;if(batch.size<100)break;}
 messages.reverse();
 const lines=['APPEAL #'+ticketNumber(t.id),'Guild: '+t.guild_id,'Appellant: '+t.owner_id,'Opened: '+t.created_at.toISOString(),(roundId?'Archive reason: ':'Closing reason: ')+reason,'Original answer: '+t.answer,'','MESSAGES (conversation)'];
 for(const m of messages){
  if(m.id===t.header_id||m.poll)continue;
  const componentText=m.components.length?archiveComponentText(m.components.map(c=>c.toJSON()) as TranscriptComponent[]):'';
  if(componentText===null)continue;
  lines.push('','['+m.createdAt.toISOString()+'] '+m.author.tag+' ('+m.author.id+')'+(m.editedAt?' [edited '+m.editedAt.toISOString()+']':'')+': '+m.content);
  if(componentText)lines.push(componentText);
  for(const embed of m.embeds){if(embed.title)lines.push(embed.title);if(embed.description)lines.push(embed.description);for(const field of embed.fields)lines.push(field.name+': '+field.value);}
  for(const a of m.attachments.values())lines.push(await saveAttachment(t,a));
  if(m.reference?.messageId)lines.push('Reply to: '+m.reference.messageId);
 }
 return saveTranscript(t,lines.join('\n'),roundId);
}
export function missingChannelTranscript(t:Ticket,reason:string){
 return ['APPEAL #'+ticketNumber(t.id),'PARTIAL ARCHIVE — DISCORD CHANNEL NO LONGER EXISTS','Guild: '+t.guild_id,'Appellant: '+t.owner_id,'Opened: '+t.created_at.toISOString(),'Closing reason: '+reason,'Original answer: '+t.answer,'','Discord message history could not be recovered. Previously saved archives and confidential management records remain available.'].join('\n');
}
export async function collectMissingChannelTranscript(t:Ticket,reason:string,roundId?:string){return saveTranscript(t,missingChannelTranscript(t,reason),roundId);}
async function saveTranscript(t:Ticket,body:string,roundId?:string){
 await query('INSERT INTO transcripts(ticket_id,body,vote_round_id) VALUES($1,$2,$3) ON CONFLICT(vote_round_id) DO NOTHING',[t.id,body,roundId??null]);
 const dir=join(root,t.guild_id,t.id);await mkdir(dir,{recursive:true});
 const path=join(dir,'appeal-'+ticketNumber(t.id)+'.txt');
 await writeFile(path+'.tmp',body,'utf8');await rename(path+'.tmp',path);
 return body;
}
export async function latestTranscript(id:string){return (await one<{body:string}>('SELECT body FROM transcripts WHERE ticket_id=$1 ORDER BY id DESC LIMIT 1',[id]))?.body;}
export async function managementRecord(t:Ticket){
 const [actions,opinions,notes,rounds,votes,recusals,files]=await Promise.all([
 query('SELECT actor,action,detail,at FROM audit WHERE ticket_id=$1 ORDER BY id',[t.id]),
 query('SELECT actor,body,at FROM opinions WHERE ticket_id=$1 ORDER BY at',[t.id]),
 query('SELECT actor,body,at FROM notes WHERE ticket_id=$1 ORDER BY id',[t.id]),
 query('SELECT * FROM rounds WHERE ticket_id=$1 ORDER BY id',[t.id]),
 query('SELECT v.* FROM votes v JOIN rounds r ON r.id=v.round_id WHERE r.ticket_id=$1 ORDER BY v.at',[t.id]),
 query('SELECT actor,reason,at FROM recusals WHERE ticket_id=$1 ORDER BY at',[t.id]),
 query('SELECT attachment_id,filename,size,error FROM archive_files WHERE ticket_id=$1',[t.id])
 ]);
 const sections=[['AUDIT',actions.rows],['OPINIONS',opinions.rows],['NOTES',notes.rows],['VOTING ROUNDS',rounds.rows],['INDIVIDUAL VOTES',votes.rows],['RECUSALS',recusals.rows],['ATTACHMENTS',files.rows]];
 return ['CONFIDENTIAL MANAGEMENT RECORD — APPEAL #'+ticketNumber(t.id),'Verdict: '+(t.verdict||'Pending'),'Reason: '+(t.verdict_reason||'None'),...sections.map(([title,rows])=>String(title)+'\n'+(rows as Record<string,unknown>[]).map(r=>Object.entries(r).map(([k,v])=>k+': '+String(v??'')).join(' | ')).join('\n'))].join('\n\n');
}
export async function archivedAttachment(ticketId:string,attachmentId:string){
 const file=await one<{filename:string;disk_path:string|null}>('SELECT filename,disk_path FROM archive_files WHERE ticket_id=$1 AND attachment_id=$2',[ticketId,attachmentId]);
 if(!file?.disk_path)throw Error('No archived copy of that attachment.');
 return {attachment:await readFile(file.disk_path),name:cleanName(file.filename)};
}
