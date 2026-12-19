import {SlashCommandBuilder as C, PermissionFlagsBits, InteractionContextType} from 'discord.js';
import {choices,label} from './core.js';
const c=(name:string,description:string)=>new C().setName(name).setDescription(description).setContexts(InteractionContextType.Guild);
const str=(cmd:ReturnType<typeof c>,name:string,description:string,required=true,max=1000)=>cmd.addStringOption(o=>o.setName(name).setDescription(description).setRequired(required).setMaxLength(max));
const user=(cmd:ReturnType<typeof c>)=>cmd.addUserOption(o=>o.setName('member').setDescription('Ticket member').setRequired(true));
const byId=(cmd:ReturnType<typeof c>)=>str(cmd,'case','Case ID if not inside a ticket',false,20);
const reason=(cmd:ReturnType<typeof c>)=>str(cmd,'reason','Reason for this action');
const legacyCommands=[
 c('ticket-manager','Configure ticket openers, permissions and archives'),
 str(c('respond','Send a formatted response to the appellant'),'message','Response',true,3500),
 c('claim','Claim a ticket'),c('unclaim','Release your claim'),user(c('transfer','Transfer the ticket to another reviewer')),
 user(c('add','Grant a person access to the appeal ticket')),user(c('remove','Remove a person from the appeal ticket')),
 reason(c('close','Close and save the ticket as TXT')),reason(c('force-close','Force close a ticket and end voting (management only)')).addStringOption(o=>o.setName('case').setDescription('Case ID if not inside a ticket').setRequired(false).setMaxLength(20)),c('manage','Open the ticket actions menu'),byId(c('reopen','Reopen an archived ticket')),
 c('lock','Lock appellant and participant messaging'),c('unlock','Restore participant messaging'),
 byId(c('export','Export TXT and management records (management only)')),byId(c('delete','Delete a closed channel, retain archive')),
 str(c('rename','Change the ticket channel name'),'name','New name',true,65),
 c('priority','Set ticket priority').addStringOption(o=>o.setName('level').setDescription('Priority').setRequired(true).addChoices(...['Low','Normal','High','Urgent'].map(v=>({name:v,value:v})))),
 str(c('note','Add a management-only note'),'message','Note',true,3500),
 reason(c('escalate','Escalate ticket to management')),c('ticket-info','View current ticket info'),
 c('ticket-history','Search archived tickets (management only)').addStringOption(o=>o.setName('case').setDescription('Case ID').setRequired(false)).addUserOption(o=>o.setName('member').setDescription('Appellant').setRequired(false)),
 c('move','Move a ticket to a new category').addChannelOption(o=>o.setName('category').setDescription('Destination category').setRequired(true).addChannelTypes(4)),
 str(c('opinion','Record your independent reviewer opinion'),'message','Opinion',true,3500),c('opinions','View anonymous reviewer opinions'),
 c('vote-start','Open a private staff poll').addStringOption(o=>o.setName('question').setDescription('Poll question').setMaxLength(200)).addStringOption(o=>o.setName('accept').setDescription('First option (accept or unban)').setMaxLength(60)).addStringOption(o=>o.setName('deny').setDescription('Second option (deny or keep ban)').setMaxLength(60)).addStringOption(o=>o.setName('reduce').setDescription('Optional third option').setMaxLength(60)).addStringOption(o=>o.setName('duration').setDescription('Time e.g. 30m, 2h, 1d').setMaxLength(60)),c('vote','Cast or change your private vote').addStringOption(o=>o.setName('choice').setDescription('Your choice').setRequired(true).addChoices(...choices.map(x=>({name:label(x),value:x})))).addStringOption(o=>o.setName('reason').setDescription('Optional reason').setRequired(false).setMaxLength(2000)),
 c('vote-results','See vote totals; management can see voter identities'),c('vote-end','Stop the poll and restore ticket access'),c('vote-time','Edit how much time is left on the current poll').addStringOption(o=>o.setName('duration').setDescription('New remaining time e.g. 30m or 2h').setRequired(true).setMaxLength(60)),
 reason(c('recuse','Recuse yourself from this case')),
 c('verdict','Issue the final decision (management only)').addStringOption(o=>o.setName('choice').setDescription('Final decision').setRequired(true).addChoices(...choices.filter(x=>x!=='abstain').map(x=>({name:label(x),value:x})))).addStringOption(o=>o.setName('reason').setDescription('Decision and override justification').setRequired(true).setMaxLength(3000)),
 c('archive-attachment','Retrieve a saved attachment (management only)').addStringOption(o=>o.setName('case').setDescription('Case ID').setRequired(true)).addStringOption(o=>o.setName('attachment').setDescription('Attachment ID from management export').setRequired(true))
].map(x=>x.toJSON());

const groups:Record<string,{description:string;items:Record<string,string>}>={
 ticket:{description:'Manage appeal tickets',items:{manage:'manage',respond:'respond',claim:'claim',unclaim:'unclaim',transfer:'transfer',add:'add',remove:'remove',close:'close','force-close':'force-close',reopen:'reopen',lock:'lock',unlock:'unlock',rename:'rename',priority:'priority',note:'note',escalate:'escalate',info:'ticket-info',move:'move'}},
 vote:{description:'Review appeals and manage voting',items:{start:'vote-start',cast:'vote',results:'vote-results',stop:'vote-end',time:'vote-time',recuse:'recuse',verdict:'verdict',opinion:'opinion',opinions:'opinions'}},
 archive:{description:'Find and manage confidential ticket archives',items:{history:'ticket-history',export:'export',delete:'delete',attachment:'archive-attachment'}}
};
const legacyByName=new Map(legacyCommands.map(x=>[x.name,x]));
export const commands=[legacyByName.get('ticket-manager')!,...Object.entries(groups).map(([name,group])=>({
 ...c(name,group.description).toJSON(),options:Object.entries(group.items).map(([sub,action])=>{
 const old=legacyByName.get(action)!;return {type:1,name:sub,description:old.description,options:old.options||[]};
 })
}))];
export function commandAction(name:string,sub?:string|null){
 if(sub&&groups[name])return groups[name].items[sub]||'';
 return name;
}
