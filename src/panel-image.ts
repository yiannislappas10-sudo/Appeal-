import {randomBytes} from 'node:crypto';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
const root=resolve(process.env.DATA_DIR||'data','panel-images');
const limit=3*1024*1024;
const types:Record<string,string>={png:'image/png',jpg:'image/jpeg',webp:'image/webp',gif:'image/gif'};
export function imageType(b:Buffer){
 if(b.length>=12&&b.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')))return 'png';
 if(b.length>=4&&b[0]===255&&b[1]===216&&b[2]===255)return 'jpg';
 if(b.length>=12&&b.toString('ascii',0,4)==='RIFF'&&b.toString('ascii',8,12)==='WEBP')return 'webp';
 if(b.length>=6&&['GIF87a','GIF89a'].includes(b.toString('ascii',0,6)))return 'gif';
 throw Error('Upload a PNG, JPEG, WebP or GIF image.');
}
export async function savePanelImage(data:unknown){
 if(typeof data!=='string'||data.length>Math.ceil(limit/3)*4+100||!/^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(data))throw Error('Choose an image up to 3 MB.');
 const b=Buffer.from(data.split(',')[1],'base64');if(b.length>limit)throw Error('Image exceeds 3 MB.');
 const ext=imageType(b);const id=randomBytes(24).toString('hex')+'.'+ext;
 const origin=(process.env.DASHBOARD_URL||('https://'+process.env.RAILWAY_PUBLIC_DOMAIN)).replace(/\/$/,'');
 if(!origin.startsWith('https://')||origin.endsWith('undefined'))throw Error('Dashboard domain is not configured.');
 await mkdir(root,{recursive:true});await writeFile(join(root,id),b,{flag:'wx'});
 return origin+'/panel-image/'+id;
}
export async function loadPanelImage(id:string){
 if(!/^[a-f0-9]{48}\.(png|jpg|webp|gif)$/.test(id))return null;
 const data=await readFile(join(root,id)).catch(()=>null);
 return data?{data,mime:types[id.split('.')[1]]}:null;
}
