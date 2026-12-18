/** Only user-facing Sloth operations are available through this gateway. */
const methods: Record<string, readonly string[]> = {
 '/api/status':['GET'], '/api/me':['GET'], '/api/guild':['GET'], '/api/logs':['GET'],
 '/api/members':['GET'], '/api/moderation':['POST'], '/api/settings':['GET','PUT'],
 '/api/access':['GET','PUT'], '/api/audit':['POST'], '/api/tasks':['GET','POST','PATCH'],
 '/api/announcements':['GET','POST','PUT','DELETE'], '/api/requests':['GET','POST','PATCH'],
 '/api/directory':['GET'], '/api/activity':['GET'], '/api/verification':['GET'],
 '/api/verification/config':['PUT'], '/api/verification/decide':['POST'], '/api/verification/publish':['POST'],
};
export function slothRoute(path:string,method:string):boolean {
 return Object.hasOwn(methods,path)&&methods[path].includes(method);
}
export async function forwardSloth({pathname,search,method,secret,userId,body}:{
 pathname:string;search:string;method:string;secret:string;userId:string;body?:unknown;
}, fetcher:typeof fetch=fetch){
 if(!slothRoute(pathname,method)||!/^\d{17,20}$/.test(userId)||!secret)throw Error('Invalid Sloth gateway request.');
 const url=new URL('https://sloth-website-production.up.railway.app');
 url.pathname=pathname;url.search=search;
 const upstream=await fetcher(url,{method,headers:{'Authorization':'Bearer '+secret,'X-Control-Panel-User':userId,'Content-Type':'application/json','Accept':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)}),redirect:'error',signal:AbortSignal.timeout(30000)});
 // Return data only; never upstream cookies, redirects or arbitrary HTML.
 if(!upstream.headers.get('content-type')?.includes('application/json'))throw Error('Invalid Sloth response.');
 return {status:upstream.status,data:await upstream.json()};
}
