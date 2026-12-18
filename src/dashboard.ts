import {loadPanelImage} from './panel-image.js';
import {createServer,type IncomingMessage,type ServerResponse} from 'node:http';
import {randomBytes,createHash,timingSafeEqual} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import type {Client} from 'discord.js';
import {query,one} from './db.js';
import {snowflake} from './dashboard-rules.js';
import {forwardSloth,slothRoute} from './sloth-gateway.js';
type Ctx={g:{id:string;name:string};member:{id:string;displayName:string};manager:boolean;};
export interface DashboardContext<C extends Ctx>{
 context(guildId:string,userId:string):Promise<C|null>;
 overview(c:C):Promise<unknown>;caseDetail(c:C,id:string):Promise<unknown>;
 savePanel(c:C,id:string|null,body:any):Promise<unknown>;publishPanel(c:C,id:string,channelId:string):Promise<unknown>;
 saveSettings(c:C,body:any):Promise<unknown>;act(c:C,id:string,action:string,body:any):Promise<unknown>;
 archive(c:C,id:string,kind:string,attachmentId?:string):Promise<{name:string;attachment:Buffer}>;
 audit(c:C):Promise<unknown>;
}
type Session={user_id:string;username:string;guild_ids:string[];csrf:string};
const sessionCookie='__Host-appeal-session',stateCookie='__Host-appeal-state',returnCookie='__Host-appeal-return';
const random=()=>randomBytes(32).toString('base64url');
const hash=(value:string)=>createHash('sha256').update(value).digest('hex');
const cookie=(name:string,value:string,age:number)=>name+'='+value+'; Path=/; Max-Age='+age+'; Secure; HttpOnly; SameSite=Lax';
const cookies=(req:IncomingMessage)=>Object.fromEntries((req.headers.cookie||'').split(';').map(v=>v.trim().split(/=(.*)/s).slice(0,2)).filter(p=>p.length===2));
const equal=(a:string,b:string)=>a.length===b.length&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
const safeToken=(x:unknown):x is string=>typeof x==='string'&&/^[A-Za-z0-9_-]{43}$/.test(x);
class HttpError extends Error{constructor(public status:number,message:string){super(message);}}
const httpError=(status:number,message:string):never=>{throw new HttpError(status,message);};
const json=(res:ServerResponse,data:unknown,status=200)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(data));};
const redirect=(res:ServerResponse,path:string,headers:Record<string,string|string[]>={})=>{res.writeHead(302,{Location:path,...headers});res.end();};
async function readBody(req:IncomingMessage,max=100_000){
 if(!req.headers['content-type']?.startsWith('application/json'))httpError(415,'Use JSON.');
 let bytes=0;const chunks:Buffer[]=[];
 for await(const chunk of req){const b=Buffer.from(chunk);bytes+=b.length;if(bytes>max)httpError(413,'Request too large.');chunks.push(b);}
 try{const parsed=JSON.parse(Buffer.concat(chunks).toString());if(!parsed||Array.isArray(parsed)||typeof parsed!=='object')throw Error();return parsed;}catch{return httpError(400,'Invalid JSON.');}
}
async function session(req:IncomingMessage){
 const token=cookies(req)[sessionCookie];if(!safeToken(token))return undefined;
 return one<Session>('SELECT user_id,username,guild_ids,csrf FROM web_sessions WHERE token_hash=$1 AND expires_at>now()',[hash(token)]);
}
const staticFiles:Record<string,[string,string]>={'/':['index.html','text/html; charset=utf-8'],'/app.js':['app.js','text/javascript; charset=utf-8'],'/style.css':['style.css','text/css; charset=utf-8'],'/sloth/app.js':['sloth/app.js','text/javascript; charset=utf-8'],'/sloth/styles.css':['sloth/styles.css','text/css; charset=utf-8']};
const caseId=(v:string)=>{if(!/^\d{1,20}$/.test(v))httpError(400,'Invalid case or panel ID.');return v;};
const publicError=(e:unknown)=>e instanceof HttpError?e.message:e instanceof Error&&!('code' in e)&&!/(SELECT|INSERT|UPDATE|DELETE FROM|ECONN|ENOSPC|fetch failed|\/workspace|\/data)/i.test(e.message)?e.message:'Operation failed. Check bot permissions and try again.';
export function startDashboard<C extends Ctx>(client:Client,handlers:DashboardContext<C>){
 const origin=(process.env.DASHBOARD_URL||('https://'+process.env.RAILWAY_PUBLIC_DOMAIN)).replace(/\/$/,'');
 const callback=origin+'/auth/callback';
 const sloth='https://sloth-website-production.up.railway.app';
 const bridgeSecret=process.env.CONTROL_PANEL_BRIDGE_SECRET;
 const transfers=new Map<string,{state:string;userId:string;expires:number}>();

 const secret=()=>process.env.DISCORD_CLIENT_SECRET;
 const authReady=()=>!!secret()&&!!client.user?.id&&/^https:\/\//.test(origin)&&!origin.endsWith('undefined');
 const server=createServer(async(req,res)=>{
  res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('X-Frame-Options','DENY');res.setHeader('Permissions-Policy','camera=(), microphone=(), geolocation=()');
  res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https: data:; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
  res.setHeader('Strict-Transport-Security','max-age=31536000');
  try{
   const url=new URL(req.url||'/', 'http://localhost');const path=url.pathname;const method=req.method||'GET';
   if(method==='GET'&&(path==='/sloth'||path==='/sloth/')){
    const s=await session(req);
    if(!s)return redirect(res,'/auth/login?return=sloth');
    if(path.endsWith('/'))return redirect(res,'/sloth');
    const data=await readFile(fileURLToPath(new URL('../web/sloth/index.html',import.meta.url)));
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});return res.end(data);
   }
   if(path.startsWith('/sloth/api/')){
    const target=path.slice('/sloth'.length);
    if(!slothRoute(target,method))return httpError(404,'Unknown Sloth operation.');
    const s=await session(req);if(!s)return httpError(401,'Sign in with Discord.');
    if(method!=='GET'&&(req.headers.origin!==origin||typeof req.headers['x-csrf-token']!=='string'||!equal(req.headers['x-csrf-token'],s.csrf)))return httpError(403,'Invalid request origin or session token.');
    if(!bridgeSecret)return httpError(503,'Sloth is not configured.');
    const body=method==='GET'?undefined:await readBody(req,100000);
    try{const result=await forwardSloth({pathname:target,search:url.search,method,secret:bridgeSecret,userId:s.user_id,body});return json(res,result.data,result.status);}
    catch{return httpError(502,'Sloth is temporarily unavailable. Try again shortly.');}
   }
   if(method==='GET'&&staticFiles[path]){const [file,mime]=staticFiles[path];const data=await readFile(fileURLToPath(new URL('../web/'+file,import.meta.url)));res.writeHead(200,{'Content-Type':mime});return res.end(data);}
   if(method==='GET'&&path.startsWith('/panel-image/')){const img=await loadPanelImage(path.slice(13));if(!img)return httpError(404,'Image not found.');res.writeHead(200,{'Content-Type':img.mime,'Cache-Control':'public, max-age=86400'});return res.end(img.data);}
   if(method==='GET'&&path==='/health')return json(res,{ok:client.isReady(),bot:client.isReady()?'online':'connecting',oauth:authReady()},client.isReady()?200:503);
   if(method==='GET'&&path==='/auth/sloth'){
    const state=url.searchParams.get('state');
    if(!bridgeSecret||!safeToken(state))return httpError(400,'Invalid switch request.');
    const s=await session(req);if(!s)return redirect(res,'/');
    for(const [k,v] of transfers)if(v.expires<=Date.now())transfers.delete(k);
    if(transfers.size>=1000)return httpError(429,'Try again shortly.');
    const code=random();transfers.set(code,{state,userId:s.user_id,expires:Date.now()+60000});
    return redirect(res,sloth+'/auth/bridge?'+new URLSearchParams({state,code}));
   }
   if(method==='POST'&&path==='/auth/sloth/redeem'){
    const header=req.headers.authorization;
    if(!bridgeSecret||typeof header!=='string'||!equal(hash(header),hash('Bearer '+bridgeSecret)))return httpError(403,'Invalid bridge credentials.');
    const b=await readBody(req,2048);if(!safeToken(b.code)||!safeToken(b.state))return httpError(400,'Invalid switch request.');
    const v=transfers.get(b.code);if(!v||v.expires<=Date.now()||!equal(v.state,b.state))return httpError(403,'Expired switch request.');
    transfers.delete(b.code);return json(res,{userId:v.userId});
   }
   if(method==='GET'&&path==='/auth/login'){
    if(!authReady())return redirect(res,'/?auth=setup');
    const state=random();const u=new URL('https://discord.com/oauth2/authorize');
    u.search=new URLSearchParams({client_id:client.user!.id,response_type:'code',redirect_uri:callback,scope:'identify guilds',state}).toString();
    return redirect(res,u.toString(),{'Set-Cookie':[cookie(stateCookie,state,600),cookie(returnCookie,url.searchParams.get('return')==='sloth'?'sloth':'appeal',600)]});
   }
   if(method==='GET'&&path==='/auth/callback'){
    const state=url.searchParams.get('state'),expected=cookies(req)[stateCookie],code=url.searchParams.get('code');
    res.setHeader('Set-Cookie',cookie(stateCookie,'',0));
    if(!authReady()||!safeToken(state)||!safeToken(expected)||!equal(state,expected)||!code||code.length>500)return redirect(res,'/?auth=failed');
    try{
     const tr=await fetch('https://discord.com/api/v10/oauth2/token',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({client_id:client.user!.id,client_secret:secret()!,grant_type:'authorization_code',code,redirect_uri:callback}),signal:AbortSignal.timeout(15000)});
     if(!tr.ok)throw Error('OAuth exchange failed');
     const {access_token}=await tr.json() as {access_token:string};if(!access_token)throw Error('Missing access token');
     const headers={Authorization:'Bearer '+access_token};
     const [ur,gr]=await Promise.all([fetch('https://discord.com/api/v10/users/@me',{headers,signal:AbortSignal.timeout(15000)}),fetch('https://discord.com/api/v10/users/@me/guilds?limit=200',{headers,signal:AbortSignal.timeout(15000)})]);
     if(!ur.ok||!gr.ok)throw Error('OAuth identity failed');
     const user=await ur.json() as {id:string;username:string;global_name?:string};const guilds=await gr.json() as {id:string}[];
     const id=snowflake(user.id),guildIds=guilds.map(g=>snowflake(g.id));const tok=random(),csrf=random();
     await query('DELETE FROM web_sessions WHERE expires_at<=now()');
     const previous=cookies(req)[sessionCookie];if(safeToken(previous))await query('DELETE FROM web_sessions WHERE token_hash=$1',[hash(previous)]);
     await query("INSERT INTO web_sessions(token_hash,user_id,username,guild_ids,csrf,expires_at) VALUES($1,$2,$3,$4,$5,now()+interval '8 hours')",[hash(tok),id,(user.global_name||user.username).slice(0,100),guildIds,csrf]);
     return redirect(res,cookies(req)[returnCookie]==='sloth'?'/sloth':'/',{'Set-Cookie':[cookie(stateCookie,'',0),cookie(returnCookie,'',0),cookie(sessionCookie,tok,28800)]});
    }catch{console.warn('Dashboard OAuth failed');return redirect(res,'/?auth=failed');}
   }
   if(method==='GET'&&path==='/api/me'){
    const s=await session(req);return json(res,{authenticated:!!s,oauthReady:authReady(),user:s?{id:s.user_id,name:s.username,csrf:s.csrf}:null,botOnline:client.isReady()});
   }
   if(!path.startsWith('/api/'))return json(res,{error:'Not found.'},404);
   const s=await session(req);if(!s)return httpError(401,'Sign in with Discord.');
   if(method!=='GET'&&(req.headers.origin!==origin||typeof req.headers['x-csrf-token']!=='string'||!equal(req.headers['x-csrf-token'],s.csrf)))return httpError(403,'Invalid request origin or session token.');
   if(method==='POST'&&path==='/api/logout'){
    await query('DELETE FROM web_sessions WHERE token_hash=$1',[hash(cookies(req)[sessionCookie])]);res.setHeader('Set-Cookie',cookie(sessionCookie,'',0));return json(res,{ok:true});
   }
   if(!client.isReady())return httpError(503,'The Discord bot is connecting. Try again shortly.');
   if(method==='GET'&&path==='/api/guilds'){
    const candidates=s.guild_ids.filter(id=>client.guilds.cache.has(id));const guilds:{id:string;name:string;manager:boolean}[]=[];
    for(let i=0;i<candidates.length;i+=5){const batch=await Promise.all(candidates.slice(i,i+5).map(id=>handlers.context(id,s.user_id)));for(const c of batch)if(c)guilds.push({id:c.g.id,name:c.g.name,manager:c.manager});}
    return json(res,guilds.sort((a,b)=>a.name.localeCompare(b.name)));
   }
   const parts=path.split('/').filter(Boolean);if(parts[0]!=='api'||parts[1]!=='guild'||parts.length<3)return httpError(404,'Not found.');
   const guild=snowflake(parts[2]);if(!s.guild_ids.includes(guild))return httpError(403,'Server access denied.');
   const c=await handlers.context(guild,s.user_id);if(!c)return httpError(403,'Server access denied.');
   const section=parts[3]||'overview',id=parts[4],action=parts[5];
   if(method==='GET'&&section==='overview')return json(res,await handlers.overview(c));
   if(method==='GET'&&section==='case'&&id&&!action)return json(res,await handlers.caseDetail(c,caseId(id)));
   if(method==='GET'&&section==='audit'){if(!c.manager)return httpError(403,'Management permission required.');return json(res,await handlers.audit(c));}
   if(method==='GET'&&section==='archive'&&id){
    if(!c.manager)return httpError(403,'Management permission required.');
    const kind=url.searchParams.get('kind')||'transcript';if(!['transcript','management','attachment'].includes(kind))return httpError(400,'Unknown archive type.');
    const file=await handlers.archive(c,caseId(id),kind,url.searchParams.get('attachment')||undefined);
    res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Disposition':'attachment; filename="'+file.name.replace(/[^\w.-]/g,'_')+'"'});return res.end(file.attachment);
   }
   if(method==='POST'){
    const body=await readBody(req,c.manager&&section==='panel'&&!action?4_300_000:100_000);
    if(section==='case'&&id&&action)return json(res,await handlers.act(c,caseId(id),action,body));
    if(!c.manager)return httpError(403,'Management permission required.');
    if(section==='panel'&&id&&action==='publish')return json(res,await handlers.publishPanel(c,caseId(id),snowflake(body.channel_id)));
    if(section==='panel'&&!action)return json(res,await handlers.savePanel(c,id?caseId(id):null,body));
    if(section==='settings'&&!id)return json(res,await handlers.saveSettings(c,body));
   }
   return httpError(404,'Not found.');
  }catch(e){if(!res.headersSent)json(res,{error:publicError(e)},e instanceof HttpError?e.status:400);else res.end();}
 });
 server.requestTimeout=120000;server.headersTimeout=15000;
 server.on('error',e=>console.error('Dashboard listener unavailable:',e.name));
 server.listen(process.env.PORT!==undefined?Number(process.env.PORT):8080,'0.0.0.0',()=>console.log('Appeal dashboard listening'));
 return server;
}
