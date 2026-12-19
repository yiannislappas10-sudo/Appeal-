import type {Builder} from './panel-builder.js';
import pg from 'pg';
const {Pool}=pg;
export const pool = new Pool({connectionString: process.env.DATABASE_URL, max:5});
export type Config={guild_id:string; manager_roles:string[]; co_owner_id?:string|null; co_owner_ids?:string[]|null; primary_owner_id?:string|null; archive_channel:string|null; archive_category:string|null; quorum:number; threshold:number; vote_hours:number; message_templates?:Record<string,string>; command_roles?:Record<string,string[]>; decision_templates?:Record<string,string>; workflow?:{inactivity:boolean; warn_hours:number; close_hours:number; reminder_minutes:number};};
export type Panel={id:string; guild_id:string; title:string; description:string; button_label:string; color:number; welcome:string; question:string; category_id:string; staff_roles:string[]; max_open:number; cooldown:number; require_claim:boolean; channel_id:string|null; message_id:string|null; active:boolean; image_url?:string|null; channel_prefix?:string; builder?:Builder|null;};
export type Ticket={id:string; guild_id:string; panel_id:string; owner_id:string; channel_id:string|null; header_id:string|null; status:string; claimed_by:string|null; participants:string[]; locked:boolean; waiting:boolean; waiting_since?:Date|null; inactivity_warned_at?:Date|null; escalated:boolean; priority:string; custom_name:string|null; answer:string; route_label?:string|null; route_category?:string|null; punishment_type?:import('./auto-unban.js').PunishmentType|null; close_reason:string|null; verdict:string|null; verdict_by?:string|null; voting?:boolean; verdict_reason:string|null; created_at:Date; closed_at:Date|null;};
export const query=(sql:string,params:unknown[]=[])=>pool.query(sql,params);
export const one=async<T>(sql:string,params:unknown[]=[]):Promise<T|undefined> => (await query(sql,params)).rows[0] as T|undefined;
export async function init(){
 await query(`
 CREATE TABLE IF NOT EXISTS guild_settings (guild_id text PRIMARY KEY, manager_roles text[] NOT NULL DEFAULT '{}', archive_channel text, archive_category text, quorum integer NOT NULL DEFAULT 2, threshold integer NOT NULL DEFAULT 51, vote_hours integer NOT NULL DEFAULT 24);
 CREATE TABLE IF NOT EXISTS panels (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, guild_id text NOT NULL, title text NOT NULL, description text NOT NULL, button_label text NOT NULL DEFAULT 'Open appeal', color integer NOT NULL DEFAULT 5793266, welcome text NOT NULL DEFAULT 'Please explain your appeal and provide relevant evidence.', question text NOT NULL DEFAULT 'Why should your punishment be reconsidered?', category_id text NOT NULL, staff_roles text[] NOT NULL, max_open integer NOT NULL DEFAULT 1, cooldown integer NOT NULL DEFAULT 300, require_claim boolean NOT NULL DEFAULT false, channel_id text, message_id text, active boolean NOT NULL DEFAULT true);
 CREATE TABLE IF NOT EXISTS tickets (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, guild_id text NOT NULL, panel_id bigint NOT NULL REFERENCES panels(id), owner_id text NOT NULL, channel_id text UNIQUE, header_id text, status text NOT NULL DEFAULT 'pending', claimed_by text, participants text[] NOT NULL DEFAULT '{}', locked boolean NOT NULL DEFAULT false, waiting boolean NOT NULL DEFAULT false, escalated boolean NOT NULL DEFAULT false, priority text NOT NULL DEFAULT 'Normal', custom_name text, answer text NOT NULL, close_reason text, verdict text, verdict_reason text, created_at timestamptz NOT NULL DEFAULT now(), closed_at timestamptz);
 CREATE INDEX IF NOT EXISTS ticket_lookup ON tickets(guild_id,owner_id,status);
 CREATE TABLE IF NOT EXISTS audit (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,ticket_id bigint NOT NULL REFERENCES tickets(id), actor text NOT NULL, action text NOT NULL, detail text NOT NULL DEFAULT '', at timestamptz NOT NULL DEFAULT now());
 CREATE TABLE IF NOT EXISTS opinions (ticket_id bigint NOT NULL REFERENCES tickets(id), actor text NOT NULL, body text NOT NULL, at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(ticket_id,actor));
 CREATE TABLE IF NOT EXISTS notes (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,ticket_id bigint NOT NULL REFERENCES tickets(id), actor text NOT NULL, body text NOT NULL, at timestamptz NOT NULL DEFAULT now());
 CREATE TABLE IF NOT EXISTS rounds (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,ticket_id bigint NOT NULL REFERENCES tickets(id), started_by text NOT NULL, deadline timestamptz NOT NULL, quorum integer NOT NULL, threshold integer NOT NULL, status text NOT NULL DEFAULT 'open', ended_at timestamptz);
 CREATE UNIQUE INDEX IF NOT EXISTS one_open_round ON rounds(ticket_id) WHERE status='open';
 CREATE TABLE IF NOT EXISTS votes (round_id bigint NOT NULL REFERENCES rounds(id), actor text NOT NULL, choice text NOT NULL CHECK(choice IN ('accept','reduce','deny','abstain')), reason text NOT NULL, at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(round_id,actor));
 CREATE TABLE IF NOT EXISTS recusals (ticket_id bigint NOT NULL REFERENCES tickets(id), actor text NOT NULL, reason text NOT NULL, at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(ticket_id,actor));
 CREATE TABLE IF NOT EXISTS transcripts (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,ticket_id bigint NOT NULL REFERENCES tickets(id), body text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
 ALTER TABLE guild_settings ADD COLUMN IF NOT EXISTS co_owner_id text;
 ALTER TABLE guild_settings ADD COLUMN IF NOT EXISTS co_owner_ids text[];
 ALTER TABLE guild_settings ADD COLUMN IF NOT EXISTS primary_owner_id text;
 ALTER TABLE guild_settings ADD COLUMN IF NOT EXISTS decision_templates jsonb NOT NULL DEFAULT '{}';
 ALTER TABLE guild_settings ADD COLUMN IF NOT EXISTS workflow jsonb NOT NULL DEFAULT '{}';
 ALTER TABLE tickets ADD COLUMN IF NOT EXISTS waiting_since timestamptz;
 ALTER TABLE tickets ADD COLUMN IF NOT EXISTS inactivity_warned_at timestamptz;
 ALTER TABLE rounds ADD COLUMN IF NOT EXISTS auto_unban_state text;
 ALTER TABLE rounds ADD COLUMN IF NOT EXISTS auto_action text;
 ALTER TABLE rounds ADD COLUMN IF NOT EXISTS game_owner_notified_at timestamptz;
 ALTER TABLE rounds ADD COLUMN IF NOT EXISTS game_player_notified_at timestamptz;
 ALTER TABLE rounds ADD COLUMN IF NOT EXISTS auto_unban_attempted_at timestamptz;
 ALTER TABLE rounds ADD COLUMN IF NOT EXISTS archive_requested_at timestamptz;
 ALTER TABLE rounds ADD COLUMN IF NOT EXISTS archive_attempted_at timestamptz;
 ALTER TABLE rounds ADD COLUMN IF NOT EXISTS archive_uploaded_at timestamptz;
 ALTER TABLE transcripts ADD COLUMN IF NOT EXISTS vote_round_id bigint REFERENCES rounds(id);
 ALTER TABLE transcripts ADD COLUMN IF NOT EXISTS final_archive_requested boolean NOT NULL DEFAULT false;
 ALTER TABLE transcripts ADD COLUMN IF NOT EXISTS final_archive_uploaded_at timestamptz;
 ALTER TABLE transcripts ADD COLUMN IF NOT EXISTS final_archive_attempted_at timestamptz;
 CREATE UNIQUE INDEX IF NOT EXISTS one_vote_transcript ON transcripts(vote_round_id);
 ALTER TABLE rounds ADD COLUMN IF NOT EXISTS reminded_for timestamptz;
 ALTER TABLE rounds ADD COLUMN IF NOT EXISTS overdue_notified_at timestamptz;
 ALTER TABLE tickets ADD COLUMN IF NOT EXISTS verdict_by text;
 ALTER TABLE tickets ADD COLUMN IF NOT EXISTS voting boolean NOT NULL DEFAULT false;
 ALTER TABLE rounds ADD COLUMN IF NOT EXISTS question text;
 ALTER TABLE rounds ADD COLUMN IF NOT EXISTS options jsonb;
 ALTER TABLE rounds ADD COLUMN IF NOT EXISTS message_id text;
 ALTER TABLE rounds ADD COLUMN IF NOT EXISTS started_at timestamptz NOT NULL DEFAULT now();
 ALTER TABLE guild_settings ADD COLUMN IF NOT EXISTS message_templates jsonb NOT NULL DEFAULT '{}';
 ALTER TABLE guild_settings ADD COLUMN IF NOT EXISTS command_roles jsonb NOT NULL DEFAULT '{}';
 ALTER TABLE panels ADD COLUMN IF NOT EXISTS image_url text;
 ALTER TABLE panels ADD COLUMN IF NOT EXISTS builder jsonb;
 ALTER TABLE tickets ADD COLUMN IF NOT EXISTS route_label text;
 ALTER TABLE tickets ADD COLUMN IF NOT EXISTS route_category text;
 ALTER TABLE tickets ADD COLUMN IF NOT EXISTS punishment_type text;
 ALTER TABLE panels ADD COLUMN IF NOT EXISTS channel_prefix text NOT NULL DEFAULT 'appeal';
 CREATE TABLE IF NOT EXISTS guild_audit (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,guild_id text NOT NULL,actor text NOT NULL,action text NOT NULL,detail text NOT NULL DEFAULT '',at timestamptz NOT NULL DEFAULT now());
 CREATE TABLE IF NOT EXISTS web_sessions (token_hash text PRIMARY KEY,user_id text NOT NULL,username text NOT NULL,guild_ids text[] NOT NULL,csrf text NOT NULL,expires_at timestamptz NOT NULL);
 CREATE INDEX IF NOT EXISTS web_sessions_expiry ON web_sessions(expires_at);
 CREATE TABLE IF NOT EXISTS archive_files (ticket_id bigint NOT NULL REFERENCES tickets(id), attachment_id text NOT NULL, filename text NOT NULL, disk_path text, size bigint, error text, PRIMARY KEY(ticket_id,attachment_id));
 `);
}
export async function config(guild:string):Promise<Config>{
 await query('INSERT INTO guild_settings(guild_id) VALUES($1) ON CONFLICT DO NOTHING',[guild]);
 return (await one<Config>('SELECT * FROM guild_settings WHERE guild_id=$1',[guild]))!;
}
export const panelById=(guild:string,id:string)=>one<Panel>('SELECT * FROM panels WHERE guild_id=$1 AND id=$2',[guild,id]);
export const ticketById=(guild:string,id:string)=>one<Ticket>('SELECT * FROM tickets WHERE guild_id=$1 AND id=$2',[guild,id]);
export async function audit(id:string,actor:string,action:string,detail=''){await query('INSERT INTO audit(ticket_id,actor,action,detail) VALUES($1,$2,$3,$4)',[id,actor,action,detail]);}
export async function patch<T>(table:'tickets'|'panels'|'guild_settings',key:string,id:string,fields:Record<string,unknown>):Promise<T>{
 const entries=Object.entries(fields);
 if(!entries.length)throw Error('No changes.');
 if(!entries.every(([k])=>/^[a-z_]+$/.test(k)))throw Error('Invalid field.');
 return (await one<T>('UPDATE '+table+' SET '+entries.map(([k],i)=>k+'=$'+(i+2)).join(',')+' WHERE '+key+'=$1 RETURNING *',[id,...entries.map(([,v])=>v)]))!;
}
const locks=new Map<string,Promise<void>>();
export async function serial<T>(key:string,fn:()=>Promise<T>):Promise<T>{
 const prev=locks.get(key)??Promise.resolve();
 let release!:()=>void;
 const gate=new Promise<void>(r=>release=r);
 const next=prev.then(()=>gate);locks.set(key,next);
 await prev;
 try{return await fn();}finally{release();if(locks.get(key)===next)locks.delete(key);}
}
