import {SlashCommandBuilder as C, PermissionFlagsBits, InteractionContextType} from 'discord.js';
import {choices,label} from './core.js';
const c=(name:string,description:string)=>new C().setName(name).setDescription(description).setContexts(InteractionContextType.Guild);
const str=(cmd:ReturnType<typeof c>,name:string,description:string,required=true,max=1000)=>cmd.addStringOption(o=>o.setName(name).setDescription(description).setRequired(required).setMaxLength(max));
const user=(cmd:ReturnType<typeof c>)=>cmd.addUserOption(o=>o.setName('member').setDescription('Ticket member').setRequired(true));
const byId=(cmd:ReturnType<typeof c>)=>str(cmd,'case','Case ID if not inside a ticket',false,20);
const reason=(cmd:ReturnType<typeof c>)=>str(cmd,'reason','Reason for this action');
export const commands=[
 c('ticket-manager','Configure ticket openers, permissions and archives'),
 str(c('respond','Send a formatted response to the appellant'),'message','Response',true,3500),
 c('claim','Claim a ticket'),c('unclaim','Release your claim'),user(c('transfer','Transfer the ticket to another reviewer')),
 user(c('add','Grant a person access to the appeal ticket')),user(c('remove','Remove a person from the appeal ticket')),
 reason(c('close','Close and save the ticket as TXT')),byId(c('reopen','Reopen an archived ticket')),
 c('lock','Lock appellant and participant messaging'),c('unlock','Restore participant messaging'),
 byId(c('export','Export TXT and management records (management only)')),byId(c('delete','Delete a closed channel, retain archive')),
 str(c('rename','Change the ticket channel name'),'name','New name',true,65),
 c('priority','Set ticket priority').addStringOption(o=>o.setName('level').setDescription('Priority').setRequired(true).addChoices(...['Low','Normal','High','Urgent'].map(v=>({name:v,value:v})))),
 str(c('note','Add a management-only note'),'message','Note',true,3500),
 reason(c('escalate','Escalate ticket to management')),c('ticket-info','View current ticket info'),
 c('ticket-history','Search archived tickets (management only)').addStringOption(o=>o.setName('case').setDescription('Case ID').setRequired(false)).addUserOption(o=>o.setName('member').setDescription('Appellant').setRequired(false)),
 c('move','Move a ticket to a new category').addChannelOption(o=>o.setName('category').setDescription('Destination category').setRequired(true).addChannelTypes(4)),
 str(c('opinion','Record your independent reviewer opinion'),'message','Opinion',true,3500),c('opinions','View anonymous reviewer opinions'),
 c('vote-start','Open an official appeal vote'),c('vote','Cast or change your private vote').addStringOption(o=>o.setName('choice').setDescription('Your choice').setRequired(true).addChoices(...choices.map(x=>({name:label(x),value:x})))).addStringOption(o=>o.setName('reason').setDescription('Required reasoning').setRequired(true).setMaxLength(2000)),
 c('vote-results','See vote totals; management can see voter identities'),c('vote-end','End the current vote (management only)'),
 reason(c('recuse','Recuse yourself from this case')),
 c('verdict','Issue the final decision (management only)').addStringOption(o=>o.setName('choice').setDescription('Final decision').setRequired(true).addChoices(...choices.filter(x=>x!=='abstain').map(x=>({name:label(x),value:x})))).addStringOption(o=>o.setName('reason').setDescription('Decision and override justification').setRequired(true).setMaxLength(3000)),
 c('archive-attachment','Retrieve a saved attachment (management only)').addStringOption(o=>o.setName('case').setDescription('Case ID').setRequired(true)).addStringOption(o=>o.setName('attachment').setDescription('Attachment ID from management export').setRequired(true))
].map(x=>x.toJSON());
