import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { fail } from '../core/errors.js';
import { loadImageApiKey } from '../images/credentials.js';
import { TaskId } from '../metaso/client.js';
import { boundedBody, publicHttps, type Fetch } from '../metaso/transport.js';
import { retryAfter } from '../metaso/client.js';
import { sha256Hex } from '../storage/canonical.js';
import { extension, field, isStoryVideo, resolution, type Model, type Request } from './request.js';
import type { Entry } from './store.js';

const origin='https://api.yiciyuang.com';
const endpoint=origin+'/v1/videos';
const reply=z.object({id:TaskId.optional(),task_id:TaskId.optional(),model:z.string().optional(),status:z.string().optional(),
  video_url:z.string().optional(),metadata:z.object({url:z.string().optional()}).nullish(),
  error:z.union([z.string(),z.object({code:z.union([z.string(),z.number()]).optional(),message:z.string().optional()})]).nullish()});
// Only a positive refusal without an acceptance signal can settle a create attempt.
function suggestsAcceptance(text:string){
  if(/(?:可能|也许|或许|是否)(?:已|未)?(?:被)?(?:受理|建单|创建)|(?:不确定|无法确认|不能确认)|possibly|unclear whether/iu.test(text))return true;
  const remainder=text.replace(/(?:未|没有)(?:被|曾)?(?:受理|创建|建单|进入队列|扣款|扣费|排队)|\bnot (?:accepted|created|queued)\b/giu,'');
  return /已(?:经)?(?:进入(?:队列|排队)|入队|排队|受理|接收|接受|建单|创建)|进入队列|排入队列|排队中|处理中|创建成功|(?:请勿|不要|禁止)重复|已(?:经)?扣(?:款|费|除)|任务号|可能已|是否(?:已)?受理|(?:结果|状态)(?:未知|不明)|\b(?:accepted|created|queued|in_progress|processing|uncertain|unknown|charged|billed|pending|enqueued|ambiguous|duplicate|do not resubmit|do not retry|task.?id)\b|may (?:have|be)/iu.test(remainder);
}
export function clearLimitReason(detail:string){
  return /未(?:予|被)?(?:受理|接受|创建|建单)|(?:素材|图片|音频|视频|请求)被拒|拒(?:绝|收)|not (?:accepted|created)|\brejected\b/iu.test(detail)&&!suggestsAcceptance(detail);
}
const dictionary=(v:unknown):Record<string,unknown>|undefined=>
  v!==null&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:undefined;

function accountPauseDetail(detail:string):boolean|undefined{
  const scoped=/(?:账户|账号).{0,12}(?:冷却|暂停提交|限流)|account.{0,18}(?:cooldown|rate.limit|suspend)/iu;
  const inactive=/(?:未|没有|不再|已解除)(?:被|受到|进入)?(?:冷却|暂停提交|限流)|(?:冷却|暂停提交|限流)(?:状态)?(?:已(?:经)?|现已)?(?:解除|结束|取消)|(?:not|no longer)\s+(?:in\s+)?(?:cooldown|rate.limit|suspend)|(?:cooldown|rate.limit|suspension)\s+(?:(?:has|is|been)\s+)*(?:lifted|ended|expired|removed)/iu;
  let paused:boolean|undefined;
  for(const clause of detail.split(/[。；！？;!?]|\bbut\b|但是/iu)){
    if(scoped.test(clause))paused=!inactive.test(clause);
  }
  return paused;
}

// Keep the original Chuangyifang Retry-After cap for account-scoped 429s.
function legacyAccountScope(value:unknown):boolean{
  return !!value&&typeof value==='object'&&Object.entries(value).some(([key,child])=>
    (['scope','limit_scope','rate_limit_scope'].includes(key)&&child==='account')||legacyAccountScope(child));
}

export function createEvidence(body:unknown,status:number,headers:Headers,provider:'yingman'|'nzt'|'zhiying'){
  // Do not follow references to earlier orders, diagnostic history or material IDs.
  const envelope=dictionary(body);
  const current=[envelope,dictionary(envelope?.data),dictionary(envelope?.task),dictionary(envelope?.error)]
    .filter(v=>v!==undefined);
  for(const v of current.slice(1)){
    for(const child of [v.error,v.data,v.task]){const row=dictionary(child);if(row)current.push(row);}
  }
  const details=current.flatMap(v=>[v.message,v.reason,v.detail,v.error,v.code]).filter(v=>typeof v==='string');
  const ambiguous=headers.has('location')||details.some(suggestsAcceptance)||current.some(v=>
    ['id','task_id','video_id','generation_id','taskId','videoId','generationId','status_url','result_url','task_url','location',
      'cost','cost_points','charged_points'].some(field=>v[field]!=null)||
    v.success===true||v.accepted===true||v.created===true||v.charged===true||
    /^(?:queued|accepted|created|running|completed|processing|in_progress|review|succeeded|cancelled|canceled)$/iu.test(String(v.status)));
  const detail=details.join(' ');
  const concurrentLimit=/(?:并发.{0,12}(?:超限|超过.{0,5}上限|达到.{0,5}上限|已达.{0,5}上限|已满)|concurren(?:cy|t)[_ -](?:(?:tasks?|requests?)[_ -])?limit[_ -](?:exceeded|reached)|too many concurrent (?:requests|tasks))/iu;
  const modelMissing=status===404&&current.some(v=>v.code==='model_not_found');
  const maintenance=/maintenance|维护中|线路维护/iu.test(detail);
  const refusal=details.some(clearLimitReason)||modelMissing||current.some(v=>v.accepted===false||v.created===false||v.status==='rejected')||
    status===429&&provider==='yingman'&&!!dictionary(envelope?.error)&&concurrentLimit.test(detail)||
    /(?:素材|图片|音频|视频).{0,10}(?:不合规|不支持|无效)|认证失败|积分不足|余额不足|invalid[_ ](?:api[_ ]key|request|file|(?:reference[_ ])?(?:image|audio|video))|insufficient[_ ](?:credits|balance)|unauthorized|unsupported[_ ](?:media|file)/iu.test(detail);
  const scoped=current.some(v=>[v.scope,v.limit_scope,v.rate_limit_scope].includes('account'))||headers.get('x-ratelimit-scope')==='account';
  const accountPause=[401,402,403].includes(status)||(accountPauseDetail(detail)??(scoped||provider!=='yingman'&&status===429));
  const eligible=[400,401,402,403,404,413,415,422,429].includes(status)||provider==='zhiying'&&status===503&&maintenance;
  return {rejected:eligible&&!!envelope&&!ambiguous&&refusal,accountPause,maintenance};
}

const videoIds=['id','task_id','generation_id','video_id'];
export function checkTaskEcho(row:Record<string,unknown>,id:string,terminal:boolean,path:string,origin:string){
  const ids=[row,dictionary(row.data),dictionary(row.task)].filter(v=>v!==undefined);
  for(const part of ids){
    const flags=[part.accepted,part.created,...(terminal?[]:[part.success])];
    if(videoIds.some(name=>part[name]!=null&&TaskId.safeParse(part[name]).data!==id)||
      flags.some(value=>value!==undefined&&value!==true)||
      part.type!=null&&part.type!=='video'||part.object!=null&&part.object!=='video'||
      part.status_url!=null&&part.status_url!==path&&part.status_url!==origin+path||
      part!==row&&part.status!=null&&part.status!==row.status)
      fail('SEED_CONTRACT','视频回执中的任务号、状态或归属互相矛盾，保留原操作待核实。');
  }
}
export function videoReason(data:unknown,key:string,prompt?:string){
  const text=diagnostic(data,key);
  const clean=prompt?text.replaceAll(prompt.replace(/[\u0000-\u001f\u007f]/gu,' '),'[redacted]'):text;
  return clean.replace(/(?:\b(?:api[_ -]?key|authorization|cookie|ticket|sig(?:nature)?)\b|\b(?:sk-|nzt-))\s*[:=]?\s*\S+/giu,'[redacted]').slice(0,350);
}
export class ApiError extends Error {
  constructor(readonly status:number,readonly retryMs:number,readonly detail='',readonly location?:ErrorLocation,readonly invalidLocation=false,
    readonly createRejected=false,readonly accountCooldown=false,readonly accountPauseWithoutTime=false){
    super('Seedance HTTP '+status+(detail?' — '+detail.slice(0,350):''));
  }
  withLocation(label:string){
    const suffix=' · '+label;
    return 'Seedance HTTP '+this.status+(this.detail?' — '+this.detail.slice(0,Math.max(0,350-suffix.length)):'')+suffix;
  }
}
const Location=z.object({param:z.string().max(100).optional(),pointer:z.string().max(100).optional(),field:z.string().max(100).optional(),
  filename:z.string().max(100).optional(),
  index:z.number().int().optional(),index_base:z.union([z.literal(0),z.literal(1)]).optional()});
type ErrorLocation=z.infer<typeof Location>;
const uploadName=(i:number,mime:keyof typeof extension)=>'ref-'+(i+1)+'.'+extension[mime];
const roleNames={reference_audio:'参考音频',reference_video:'参考视频',reference_image:'参考图',first_frame:'首帧图片',last_frame:'尾帧图片'} as const;
type Role=keyof typeof roleNames;
const roles=Object.keys(roleNames) as Role[];
export function rejectedAsset(error:ApiError,entry:Entry,multipart:boolean,fieldNames=field) {
  if(error.status!==422 || !entry.request)return error.message;
  const assets=entry.request.assets, hits=new Set<number>(), categories=new Set<Role>();
  let ambiguous=error.invalidLocation;
  const locate=(role:Role,ordinal:number)=>{
    categories.add(role);
    const match=assets.map((a,i)=>a.role===role?i:-1).filter(i=>i>=0)[ordinal-1];
    if(match===undefined)ambiguous=true;else hits.add(match);
  };
  const filePosition=(name:string)=>{
    const i=Number(/^ref-([1-9]\d*)\./u.exec(name)?.[1])-1,asset=assets[i];
    if(!multipart || !asset || name!==uploadName(i,asset.mime)){ambiguous=true;return;}
    hits.add(i);categories.add(asset.role);
  };
  for(const m of error.detail.matchAll(/(?<![\w.-])ref-\d+\.[a-z0-9]+(?![\w.-])/giu))filePosition(m[0]);
  if(error.location?.filename!==undefined)filePosition(error.location.filename);
  for(const role of roles){
    const name=roleNames[role],rawField=fieldNames[role];
    if(error.detail.includes(name)||error.detail.includes(rawField)||
      (role.startsWith('reference_') && error.detail.toLowerCase().includes(role.replace('_',' '))))categories.add(role);
    for(const m of error.detail.matchAll(new RegExp('第\\s*(\\d+)\\s*(?:条|张|段|份|个)\\s*'+name,'gu')))locate(role,Number(m[1]));
  }
  const loc=error.location;
  for(const pointer of [loc?.param,loc?.pointer]){
    if(!pointer)continue;
    const parts=/^\/(referenceAudios|referenceImages|referenceVideos)\/(0|[1-9]\d*)$/u.exec(pointer);
    const role=roles.find(r=>fieldNames[r]===(parts?.[1]??pointer));
    if(role)categories.add(role);
    if(parts && role && !multipart)locate(role,Number(parts[2])+1); // JSON Pointer indices start at zero.
    else ambiguous=true;
  }
  if(loc?.field!==undefined){
    const role=roles.find(r=>fieldNames[r]===loc.field);
    if(role){categories.add(role);if(loc.index!==undefined && loc.index_base!==undefined)locate(role,loc.index-loc.index_base+1);else ambiguous=true;}
    else ambiguous=true;
  }
  if(loc && (loc.index!==undefined || loc.index_base!==undefined) && !loc.field)ambiguous=true;
  if(categories.size!==1)return error.message;
  const role=[...categories][0]!,group=roleNames[role],segment=entry.episodeId+'/'+entry.segmentId;
  if(ambiguous || hits.size!==1)return error.withLocation(segment+' · '+group);
  const i=[...hits][0]!,asset=assets[i]!,n=assets.slice(0,i+1).filter(a=>a.role===role).length;
  const unit=role==='reference_audio'?'条':role==='reference_video'?'段':'张';
  const basename=asset.path.split('/').pop()??'';
  const label=entry.bindings?.[i]?.assetId??(/^[\p{L}\p{N} _().-]{1,100}$/u.test(basename)&&!/^sk-/iu.test(basename)?basename:undefined);
  return error.withLocation(segment+' · 第 '+n+' '+unit+group+(label?' · '+label:''));
}
export function diagnostic(data:unknown,key:string) {
  const result=z.union([z.string(),z.object({code:z.union([z.string(),z.number()]).optional(),message:z.string().optional()})]).safeParse(data);
  if(!result.success)return '';
  const value=result.data;
  const text=typeof value==='string'?value:[value.code,value.message].filter(x=>x!==undefined).join(' ');
  return text.replaceAll(key,'[redacted]').replace(/(?:https?:\/\/|Bearer\s+|sk-)[^\s]+/giu,'[redacted]')
    .replace(/[\u0000-\u001f\u007f]/gu,' ');
}
export function encodeRequest(r:Request,files:Blob[]) {
  const fields={model:r.model,prompt:r.prompt,duration:r.duration,ratio:r.ratio,resolution:resolution(r.model)};
  if(r.assets.every(a=>a.url)){
    const json:Record<string,unknown>={...fields};
    for(const a of r.assets){
      const name=field[a.role];
      if(a.role==='first_frame'||a.role==='last_frame')json[name]=a.url;
      else {const values=(json[name]??=[]) as string[];values.push(a.url!);}
    }
    return {body:JSON.stringify(json),type:'application/json'};
  }
  const boundary='metasocli-'+randomUUID(), parts:(string|Blob)[]=[];
  for(const [key,value] of Object.entries(fields))
    parts.push('--'+boundary+'\r\nContent-Disposition: form-data; name="'+key+'"\r\n\r\n',String(value),'\r\n');
  r.assets.forEach((a,i)=>parts.push('--'+boundary+'\r\nContent-Disposition: form-data; name="'+field[a.role]+'"; filename="'+uploadName(i,a.mime)+'"\r\nContent-Type: '+a.mime+'\r\n\r\n',files[i]!,'\r\n'));
  parts.push('--'+boundary+'--\r\n');
  return {body:new Blob(parts),type:'multipart/form-data; boundary='+boundary};
}
export class SeedClient {
  readonly credentialRef:string;
  constructor(protected readonly key:string){this.credentialRef=sha256Hex('yiciyuang-video:'+key);}
  rejection(error:ApiError,item:Entry,multipart:boolean){return rejectedAsset(error,item,multipart).replaceAll(this.key,'[redacted]');}
  static async configured(){
    const key=process.env.METASOCLI_YICIYUANG_VIDEO_API_KEY || await loadImageApiKey();
    if(!/^[\x21-\x7e]+$/u.test(key))fail('CREDENTIAL_INVALID','Invalid Seedance video credential.');
    return new SeedClient(key);
  }
  protected async json(url:string,init:RequestInit,yingmanCreate=false,checkLocation?:(url:string,data:unknown)=>void,prompt?:string):Promise<unknown>{
    const response=await fetch(url,{...init,headers:{...init.headers,Authorization:'Bearer '+this.key},redirect:'error',
      signal:AbortSignal.timeout(init.method==='POST'?300000:30000)});
    if(!response.ok){
      const retryHeader=response.headers.get('retry-after');
      const ms=retryAfter(retryHeader);
      let evidence:ReturnType<typeof createEvidence>|undefined,legacyScope=false;
      let detail='',location:ErrorLocation|undefined,invalidLocation=false;
      try {
        const raw=(await boundedBody(response,16*1024)).toString('utf8').trim();
        let body;
        try{body=JSON.parse(raw);}catch{if(response.headers.get('content-type')?.startsWith('text/plain'))body=raw;}
        const error=body?.error??body;
        detail=yingmanCreate?videoReason(error,this.key,prompt):diagnostic(error,this.key);
        if(yingmanCreate)evidence=createEvidence(body,response.status,response.headers,'yingman');
        else if(init.method==='POST'&&response.status===429)legacyScope=legacyAccountScope(body)||
          /(?:全账号|整个账号|账户|账号).{0,12}(?:冷却|暂停提交|限流)|account.{0,12}(?:cooldown|rate.limit)/iu.test(detail);
        if(error && typeof error==='object'){
          const position=Location.safeParse(error);
          if(position.success)location=position.data;else invalidLocation=true;
        }
      }catch{await response.body?.cancel().catch(()=>{});}
      const accountCooldown=(yingmanCreate&&[401,402,403].includes(response.status))||(evidence?.accountPause??(response.status===429&&(legacyScope||response.headers.get('x-ratelimit-scope')==='account')));
      const delayKnown=Number.isFinite(ms)&&!!retryHeader&&/^(?:\d+(?:\.\d+)?|(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)[\w ,:-]+(?:GMT|\d{4}))$/iu.test(retryHeader);
      const unknownDelay=yingmanCreate&&accountCooldown&&!delayKnown;
      const safeDelay=unknownDelay?0:Math.min(ms??0,accountCooldown?Date.UTC(9999,11,31)-Date.now():3600000);
      throw new ApiError(response.status,safeDelay,detail,location,invalidLocation,
        response.status<500&&!!evidence?.rejected,accountCooldown,unknownDelay);
    }
    const data=JSON.parse((await boundedBody(response,1024*1024)).toString('utf8'));
    const location=response.headers.get('location');
    if(location!==null)checkLocation?.(location,data);
    return data;
  }
  private async call(url:string,init:RequestInit){
    const data=reply.safeParse(await this.json(url,init));
    if(!data.success)fail('SEED_CONTRACT','Invalid video response.');
    return data.data;
  }
  async create(model:Model, payload:ReturnType<typeof encodeRequest>){
    if(isStoryVideo(model))fail('SEED_CONTRACT','Wrong video provider.');
    const data=await this.call(endpoint,{method:'POST',body:payload.body,headers:{'Content-Type':payload.type}});
    const id=data.id??data.task_id;
    if(!id||(data.id&&data.task_id&&data.id!==data.task_id)||(data.model&&data.model!==model))
      fail('SEED_CONTRACT','Missing or contradictory create receipt.');
    return id;
  }
  async query(id:string,model:Model,requireIdentity=false){
    const data=await this.call(endpoint+'/'+encodeURIComponent(id),{method:'GET'});
    if((requireIdentity&&!data.id&&!data.task_id)||[data.id,data.task_id].some(value=>value!==undefined&&value!==id)||(data.model&&data.model!==model)||!data.status)
      fail('SEED_CONTRACT','Query response does not match the original task.');
    const link=data.video_url??data.metadata?.url;
    return {status:data.status,url:link?publicHttps(link):undefined,reason:diagnostic(data.error,this.key).slice(0,350)};
  }
  content(id:string){return endpoint+'/'+encodeURIComponent(id)+'/content';}
  download:Fetch=(url,init)=>{
    const headers=new Headers(init?.headers);
    if(new URL(url).origin===origin)headers.set('Authorization','Bearer '+this.key);
    return fetch(url,{...init,headers,redirect:'manual'});
  };
}
