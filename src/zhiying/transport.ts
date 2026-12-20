import { lookup } from 'node:dns';
import { isIP, type LookupFunction } from 'node:net';
import { fail } from '../core/errors.js';
import { retryAfter } from '../metaso/client.js';
import { boundedBody, publicHttps } from '../metaso/transport.js';
import { ApiError, createEvidence, videoReason } from '../seedance/client.js';

export const origin='https://zhiyingai.org';

// Filter addresses at the connection itself. Never validate one DNS response and connect to another.
const resolvePublic:LookupFunction=(host,options,callback)=>{
  lookup(host,{all:true,family:4},(error,rows)=>{
    if(error)return callback(error,'');
    const addresses=rows.filter(({address})=>!/^(?:0|10|127|169\.254|172\.(?:1[6-9]|2\d|3[01])|192\.(?:168|0|88\.99)|198\.(?:1[89]|51\.100)|203\.0\.113|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])|22[4-9]|2[3-5]\d)\./u.test(address));
    if(!addresses.length)return callback(new Error('No public address'),'');
    if(options.all)callback(null,addresses);
    else callback(null,addresses[0]!.address,4);
  });
};
let agent:Promise<import('undici').Agent>|undefined;
export function mediaUrl(raw:string){
  const url=new URL(publicHttps(raw));
  if(isIP(url.hostname)||url.port||/[\s\\\p{C}]/u.test(raw))fail('INVALID_URL','智赢媒体地址必须是公开 HTTPS 域名。');
  return url;
}
export async function zyFetch(url:string,init:RequestInit){
  const dispatcher=await (agent??=import('undici').then(({Agent})=>new Agent({connect:{lookup:resolvePublic}})));
  const options={...init,dispatcher,credentials:'omit' as const,redirect:'manual' as const};
  return fetch(mediaUrl(url).href,options);
}
export class ZyApiError extends ApiError {
  constructor(status:number,retryMs:number,detail:string,rejected:boolean,pause:boolean,readonly linePaused:boolean){
    super(status,retryMs,detail,undefined,false,rejected,pause,pause&&!retryMs);
  }
}

export function object(value:unknown):Record<string,unknown>|undefined{
  if(value!==null&&!Array.isArray(value)&&typeof value==='object')return value as Record<string,unknown>;
}
export function reason(value:unknown,key:string,prompt?:string){
  return videoReason(value,key,prompt).slice(0,300);
}
function httpProblem(status:number,headers:Headers,data:unknown,key:string,upload:boolean,prompt?:string){
  const body=object(data);
  const detail=upload?'智赢上传请求未确认。':reason(body?.error??data,key,prompt);
  const {rejected,accountPause,maintenance}=createEvidence(data,status,headers,'zhiying');
  const delay=retryAfter(headers.get('retry-after'))??0;
  return new ZyApiError(status,Math.min(delay,Date.UTC(9999,11,31)-Date.now()),detail,rejected,accountPause,maintenance);
}

// Only fixed API paths may receive credentials. Upload requests and media downloads
// use separate, unauthenticated fetches. Never attach raw bodies to exceptions.
export async function api(key:string,path:string,options:{body?:string;idempotency?:string;taskUrls?:boolean;query?:boolean;candidate?:(row:Record<string,unknown>,location:string|null)=>void}={}){
  if(!/^\/v1\/[a-zA-Z0-9_/?=-]+$/u.test(path))fail('SEED_CONTRACT','智赢接口路径不合法。');
  const headers=new Headers({Authorization:'Bearer '+key});
  if(options.body)headers.set('Content-Type','application/json');
  if(options.idempotency)headers.set('Idempotency-Key',options.idempotency);
  if(options.taskUrls)headers.set('X-Task-Urls','1');
  const res=await zyFetch(origin+path,{method:options.body?'POST':'GET',body:options.body,headers,
    signal:AbortSignal.timeout(options.idempotency?120000:35000)}).catch(()=>fail('ZY_NETWORK','智赢请求中断或超时。'));
  let data:unknown;
  try{data=JSON.parse((await boundedBody(res,2*1024*1024)).toString('utf8'));}
  catch{if(res.ok)fail('ZY_NETWORK','智赢响应不完整。');}
  const row=object(data),location=res.headers.get('location');
  options.candidate?.(row??{},location);
  if(!res.ok)throw httpProblem(res.status,res.headers,data,key,path.startsWith('/v1/files?'),
    options.idempotency&&options.body?JSON.parse(options.body).prompt:undefined);
  // Task replies are checked with the full order identity, including review/terminal diagnostics.
  if(!row||options.idempotency&&res.status!==202||!options.query&&!options.idempotency&&(
     row.success===false||row.code!=null&&![0,200,201,202,'0','200','201','202'].includes(row.code as number)||!!row.error))
    fail('SEED_CONTRACT','智赢响应格式或状态不一致。');
  return {row,location};
}
