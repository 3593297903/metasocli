import { z } from 'zod';
import { fail, publicError } from '../core/errors.js';
import { TaskId } from '../contracts/task.js';
import { type Fetch } from '../metaso/transport.js';
import { sha256Hex } from '../storage/canonical.js';
import { ApiError, SeedClient, checkTaskEcho, type encodeRequest } from '../seedance/client.js';
import { Request, type Model, assetCounts, verifiedFiles } from '../seedance/request.js';
import { markGenerating, type State } from '../seedance/store.js';
export { verifyZyTask } from './models.js';
import { verifyZyTask, isZyModel, zyLines, zyDispatchKey, zyIssue, type ZyModel } from './models.js';
import { loadZhiyingApiKey } from './credentials.js';
import { checkZyFiles, checkZyDurations, freezeZyMedia, resolveZyMedia, uploadZyFile } from './media.js';
import { api, mediaUrl, object, origin, reason, zyFetch } from './transport.js';
export { ZyApiError } from './transport.js';

const points=z.number().int().nonnegative();
const positive=points.positive();
const units=z.literal('per_generation');
const capability=z.object({
  media_type:z.literal('video'),available:z.literal(true),status:z.literal('available'),
  resolutions:z.object({'720p':z.object({durations:z.array(positive),fixed_points:positive.optional(),
    points_per_generation:positive.optional()})}),
  aspect_ratios:z.array(z.string()),reference_input_types:z.array(z.string()).optional(),
  prompt_min:positive.optional(),prompt_max:positive.optional(),
  reference_limits:z.object({images:points,audios:points,videos:points,total:points,
    audio_only:z.boolean().optional(),video_seconds:z.number().nonnegative().optional(),audio_seconds:z.number().nonnegative().optional()}),
  reference_file_max_bytes:positive.optional(),reference_video_duration_total_max:z.number().nonnegative().optional(),
  reference_audio_duration_total_max:z.number().nonnegative().optional(),
  audio_requires_image_or_video:z.boolean().optional(),
  minimum_balance_points:points,billing_mode:units.optional(),cost_points:positive.optional(),
  pricing:z.object({unit:units,mode:units.optional(),currency:z.literal('points').optional(),
    bands:z.array(z.object({resolution:z.string(),points:positive,unit:units})).optional()}).optional(),
  create_endpoint:z.string().optional(),status_endpoint:z.string().optional(),content_endpoint:z.string().optional()
});
const catalog=z.object({data:z.array(z.looseObject({id:z.string()})),
  unavailable:z.array(z.union([z.string(),z.looseObject({id:z.string()})])).optional()});

export function zyCapability(data:unknown,model:ZyModel){
  const line=zyLines[model];
  const list=catalog.safeParse(data);
  if(!list.success)fail('ZY_MODEL','智赢模型目录格式未确认。');
  const rows=list.data.data.filter(r=>r.id===model),row=rows[0];
  if(list.data.unavailable?.some(r=>(typeof r==='string'?r:r.id)===model)||
     row?.available===false||row?.status==='maintenance'||row?.disabled===true||row?.enabled===false)
    fail('ZY_MODEL',model+' 正在维护或暂停提交，原单仍可查收。');
  if(rows.length!==1)fail('ZY_MODEL',model+(rows.length?' 目录存在冲突。':' 未在开放目录中找到。'));
  const parsed=capability.safeParse(row);
  if(!parsed.success)fail('ZY_MODEL',model+' 的开放状态、规格、按条计费或最低余额未确认。');
  const c=parsed.data,res=c.resolutions['720p'];
  if(!c.aspect_ratios.includes('9:16')||!res.durations.length||
    c.create_endpoint!==undefined&&c.create_endpoint!==line.path||
    c.status_endpoint!==undefined&&c.status_endpoint!==line.path+'/{task_id}'||
    c.content_endpoint!==undefined&&c.content_endpoint!==line.path+'/{task_id}/content')
    fail('ZY_MODEL','智赢目录与指定线路、秒数或画幅不符。');
  const bands=c.pricing?.bands?.filter(b=>b.resolution==='720p');
  const values=[res.fixed_points,res.points_per_generation,bands?.[0]?.points,c.cost_points].filter(n=>n!==undefined);
  const price=values[0];
  if(!price||!c.pricing&&!c.billing_mode||bands&&bands.length!==1||values.some(n=>n!==price))
    fail('ZY_MODEL','智赢 720p 每条价格或计费单位未核实。');
  if(price>line.points)fail('ZY_MODEL','智赢单价 '+price+' 积分，超过入口允许的 '+line.points+' 积分。');
  return {model,price,minimum:Math.max(c.minimum_balance_points,line.minBalance,price),c};
}

// The published usage endpoint has no complete response schema. Fail closed on missing,
// malformed or contradictory balance fields. Never treat unrelated usage totals as spendable.
export function zyBalance(raw:unknown){
  const row=object(raw);
  if(!row||row.available===false||row.enabled===false||row.disabled===true||
    row.status!=null&&!['active','available','ok'].includes(String(row.status)))fail('ZY_BALANCE','智赢账号状态未确认。');
  const values=[row.balance,row.balance_points,row.available_points].filter(x=>x!==undefined);
  const amounts=values.map(value=>typeof value==='string'&&/^\d+(?:\.\d+)?$/u.test(value)?Number(value):value);
  const first=amounts[0];
  if(typeof first!=='number'||!Number.isFinite(first)||first<0||first>Number.MAX_SAFE_INTEGER||amounts.some(n=>n!==first))
    fail('ZY_BALANCE','智赢余额字段缺失或冲突，待核验。');
  return first;
}
type Capability=ReturnType<typeof zyCapability>;
function checkAccount({model,price,minimum,c}:Capability,r:Request,balance:number,limit:number){
  const refs=c.reference_limits,counts=assetCounts(r.assets),n=Array.from(r.prompt).length;
  const issue=zyIssue(model,r.targetDuration,r.duration,counts,r.prompt);
  if(issue)fail(issue.code,issue.message);
  if(!Number.isSafeInteger(limit)||limit<price)fail('ZY_MODEL','智赢当前单价超出本批授权。');
  if(balance<minimum)fail('ZY_BALANCE','智赢余额 '+balance+' 积分，提交前至少需要 '+minimum+' 积分，单价 '+price+' 积分。');
  if(!c.resolutions['720p'].durations.includes(r.duration))fail('ZY_DURATION','账号未开放本段 '+r.duration+' 秒。');
  if(n<(c.prompt_min??1)||n>(c.prompt_max??Infinity))fail('ZY_PROMPT','提示词 '+n+' 字符，超出账号范围。');
  if(r.assets.length&&c.reference_input_types&&!c.reference_input_types.includes('file_id')||
    r.assets.length>refs.total||counts.reference_image>refs.images||counts.reference_audio>refs.audios||
    counts.reference_video>refs.videos||
    (refs.audio_only===false||c.audio_requires_image_or_video)&&counts.reference_audio&&!counts.reference_video&&!counts.reference_image)
    fail('ZY_REFERENCES','账号未开放此段素材数量或组合，未删减素材。');
  return {maxBytes:c.reference_file_max_bytes,
    maxAudio:Math.min(c.reference_audio_duration_total_max??Infinity,refs.audio_seconds??Infinity),
    maxVideo:Math.min(c.reference_video_duration_total_max??Infinity,refs.video_seconds??Infinity)};
}

const envelope=z.object({
  id:z.string().optional(),task_id:z.string().optional(),
  model:z.string().optional(),object:z.literal('video').optional(),type:z.literal('video').optional(),
  status:z.string().min(1).max(100).optional(),status_url:z.string().optional(),
  result_url:z.string().nullish(),cost_points:points.nullish(),refunded:z.boolean().nullish(),error:z.unknown().optional(),
  prompt:z.string().optional(),resolution:z.literal('720p').optional(),duration:z.number().int().optional(),
  aspect_ratio:z.literal('9:16').optional(),reference_images:z.array(z.string()).optional(),
  reference_audios:z.array(z.string()).optional(),reference_videos:z.array(z.string()).optional()
});
type Receipt=z.infer<typeof envelope>;
// A review may carry a short waiting notice. Any unrecognised error still blocks ownership.
function reviewNote(error:unknown){
  const note=object(error);
  if(note&&Object.keys(note).some(k=>!['message','code'].includes(k)))return false;
  if(note?.code!=null&&!['pending','review','under_review',0,'0'].includes(note.code as string))return false;
  const message=note?note.message:error;
  return typeof message==='string'&&/^(?:pending|pending review|under review|in review|awaiting review|待审核|等待审核|审核中|待确认)[。.]?$/iu.test(message.trim());
}
function candidate(row:Record<string,unknown>,location:string|null,key:string,line:string){
  const extra=[object(row.data),object(row.error),object(row.task)];
  const path=location?.startsWith(origin+'/')?location.slice(origin.length):location;
  const fromLocation=path?.startsWith(line+'/')?path.slice(line.length+1):undefined;
  for(const id of [...[row,...extra].flatMap(part=>[part?.id,part?.task_id,part?.generation_id,part?.video_id]),fromLocation]){
    const parsed=TaskId.safeParse(id);
    if(parsed.success&&!parsed.data.includes(key)&&!/(?:^sk-|^nzt-|ticket|bearer|cookie)/iu.test(parsed.data))return parsed.data;
  }
}
function receipt(row:Record<string,unknown>,location:string|null,model:ZyModel,key:string,expectedId?:string,body?:string){
  const parsed=envelope.safeParse(row);
  if(!parsed.success)fail('SEED_CONTRACT','智赢响应中的型号、任务或视频规格异常。');
  const r=parsed.data,id=r.id??r.task_id;
  if(!id||id.includes(key)||[r.id,r.task_id,expectedId,row.video_id,row.generation_id].some(v=>v!=null&&v!==id)||
     r.model!==undefined&&r.model!==model)
    fail('SEED_CONTRACT','智赢任务号或型号与本单不符。');
  const path=verifyZyTask(model,id);
  const terminal=!!expectedId&&['failed','canceled','cancelled'].includes(r.status??'');
  checkTaskEcho(row,id,terminal,path,origin);
  if(!terminal&&(row.code!=null&&![0,200,201,202,'0','200','201','202'].includes(row.code as number)||
    r.error!=null&&!(r.status==='review'&&reviewNote(r.error))))
      fail('SEED_CONTRACT','智赢响应状态与错误说明互相冲突。');
  for(const value of [location,r.status_url])if(value!=null&&value!==path&&value!==origin+path)
    fail('SEED_CONTRACT','智赢查询路径不属于本单。');
  if(r.result_url){
    const target=mediaUrl(r.result_url);
    const embedded=/\/generations\/([^/]+)\/content$/u.exec(target.pathname);
    if(r.result_url.includes(key)||target.origin===origin&&target.pathname!==path+'/content'||embedded&&embedded[1]!==id)
      fail('SEED_CONTRACT','智赢原片地址与任务号不符。');
  }
  if(body){
    const sent=JSON.parse(body);
    if(sent.model!==model||r.prompt!==undefined&&r.prompt!==sent.prompt||r.duration!==undefined&&r.duration!==sent.duration)
      fail('SEED_CONTRACT','智赢回显提示词、时长或专线不符。');
    for(const field of ['reference_images','reference_audios','reference_videos'] as const)
      if(r[field]!==undefined&&JSON.stringify(r[field])!==JSON.stringify(sent[field]??[]))
        fail('SEED_CONTRACT','智赢素材回显与原单不一致。');
  }
  return {...r,id};
}
function charges(job:State,r:Receipt){
  if(r.cost_points!=null)job.cost=r.cost_points;
  if(r.refunded!=null)job.refunded=r.refunded;
}
export class ZhiyingClient extends SeedClient {
  readonly index=new Map<string,string>();
  override readonly credentialRef=sha256Hex('zhiying-video:'+this.key);
  static override async configured(){return new ZhiyingClient(await loadZhiyingApiKey());}
  // URLs and the one authorised content request live only until the next download.
  private readonly results=new Map<string,string|null>();
  private readonly blockedMedia=new Set<string>();
  private contentOnce?:string;
  hasCompletion(job:State){
    return job.provider==='zhiying'&&job.credentialRef===this.credentialRef&&isZyModel(job.model)&&
      !!job.taskId&&this.results.has(verifyZyTask(job.model,job.taskId));
  }

  async diagnostics(){
    const issue=(e:unknown)=>e instanceof ApiError?{http:e.status,message:e.message}:publicError(e);
    const [models,usage]=await Promise.allSettled([api(this.key,'/v1/models'),api(this.key,'/v1/usage').then(r=>zyBalance(r.row))]);
    return {balance:usage.status==='fulfilled'?usage.value:{issue:issue(usage.reason)},
      lines:Object.values(zyLines).map(({model})=>{
        try{
          if(models.status==='rejected')throw models.reason;
          const {price,minimum,c}=zyCapability(models.value.row,model);
          return {model,available:true,price,minimum,seconds:c.resolutions['720p'].durations,references:c.reference_limits};
        }catch(e){return {model,available:false,issue:issue(e)};}
      })};
  }

  async prepareZY(root:string,job:State,r:Request,recheck:()=>Promise<unknown>,maxUnitPoints?:number){
    const model=r.model;
    if(!isZyModel(model)||job.model!==model||job.provider!=='zhiying'||job.credentialRef!==this.credentialRef||
       job.status!=='prepared'||job.taskId||job.dispatch||!Request.safeParse(r).success)
      fail('SEED_CONTRACT','智赢型号、原始账号或冻结请求不符。');
    const files=await verifiedFiles(root,r);
    const measured=await checkZyFiles(r,files,root);
    const quote=zyCapability((await api(this.key,'/v1/models')).row,model);
    const funds=zyBalance((await api(this.key,'/v1/usage')).row);
    const limits=checkAccount(quote,r,funds,maxUnitPoints??zyLines[model].points);
    checkZyDurations(model,measured,limits);
    job.quotedPrice=quote.price;
    const ids=await resolveZyMedia(root,job.planId,this.credentialRef,r,files,measured,
      (file,name,md5)=>uploadZyFile(this.key,file,name,md5),this.blockedMedia,job.projectId);
    await recheck();
    await verifiedFiles(root,r);
    const fields:Record<string,string[]>={};
    for(const [i,asset] of r.assets.entries()){
      const name=asset.role+'s';
      (fields[name]??=[]).push(ids[i]!);
    }
    const body=JSON.stringify({model,prompt:r.prompt,resolution:'720p',duration:r.duration,aspect_ratio:'9:16',...fields});
    await freezeZyMedia(root,job.planId,this.credentialRef,r,files,ids,async()=>{
      job.dispatch={key:zyDispatchKey(job.operationId),bodyHash:sha256Hex(body),body};
      await markGenerating(root,job,this.index);
    },job.projectId);
    return {body,type:'application/json'};
  }
  override async create(model:Model,payload:ReturnType<typeof encodeRequest>,job?:State){
    if(!isZyModel(model)||job?.model!==model||job.provider!=='zhiying'||job.status!=='submitting'||!job.dispatch||
       job.credentialRef!==this.credentialRef||job.dispatch.key!==zyDispatchKey(job.operationId)||
       job.dispatch.body!==payload.body||job.dispatch.bodyHash!==sha256Hex(job.dispatch.body)||
       JSON.parse(job.dispatch.body).model!==model||payload.type!=='application/json')
      fail('SEED_CONTRACT','智赢创建记录与实发请求不一致。');
    const line=zyLines[model];
    const {row,location}=await api(this.key,line.path,{body:job.dispatch.body,idempotency:job.dispatch.key,taskUrls:line.taskUrls,
      candidate:(data,url)=>{
        const value=candidate(data,url,this.key,line.path);
        if(value)job.candidateTaskId=value;
      }});
    const r=receipt(row,location,model,this.key,undefined,job.dispatch.body);
    if(row.accepted===false||row.created===false||r.status&&!['created','queued','processing','review','succeeded'].includes(r.status))
      fail('SEED_CONTRACT','智赢受理状态不明，请核对原操作。');
    delete job.candidateTaskId;
    job.acceptedCost=r.cost_points??null;
    charges(job,r);
    job.rawStatus=r.status??'created';
    return r.id;
  }
  override async query(id:string,model:Model,_requireIdentity=false,request?:Request,job?:State){
    if(!isZyModel(model)||job&&(job.credentialRef!==this.credentialRef||job.provider!=='zhiying'||job.model!==model||job.taskId!==id)||
       request&&request.model!==model)fail('SEED_CONTRACT','智赢原单归属或账号不一致。');
    const path=verifyZyTask(model,id);
    this.results.delete(path);
    const {row,location}=await api(this.key,path,{query:true});
    const r=receipt(row,location,model,this.key,id,job?.dispatch?.body);
    if(!r.status||request&&r.prompt!==undefined&&r.prompt!==request.prompt)fail('SEED_CONTRACT','智赢原单状态缺失或正文冲突。');
    const rawStatus=/^[a-z0-9_-]{1,80}$/iu.test(r.status)&&!r.status.includes(this.key)?r.status:'unknown';
    const status=rawStatus==='created'?'queued':rawStatus==='succeeded'?'completed':rawStatus==='canceled'?'cancelled':
      ['queued','processing','review','failed','cancelled'].includes(rawStatus)?rawStatus:'query_unknown';
    let url:string|undefined;
    if(status==='completed'){
      if(r.result_url)url=r.result_url;
      this.results.set(path,url??null);
    }
    if(job){charges(job,r);job.queryCost=r.cost_points??null;job.rawStatus=rawStatus;}
    return {status,rawStatus,url,reason:reason(r.error??row.reason??row.message,this.key,request?.prompt)||(status==='failed'?'智赢生成失败':status==='cancelled'?'智赢订单已取消':
      status==='review'?'智赢平台待确认':status==='query_unknown'?'智赢返回未知状态，保留原单。':'')};
  }
  override content(id:string,model?:Model){
    if(!isZyModel(model)||!zyLines[model].content)fail('SEED_CONTRACT','该智赢专线必须使用本单返回的原片地址。');
    const url=origin+verifyZyTask(model,id)+'/content';
    this.contentOnce=url;
    return url;
  }
  async downloadUrl(job:State,request:Request){
    const {model,taskId:id}=job;
    if(!id||!isZyModel(model)||job.credentialRef!==this.credentialRef||job.provider!=='zhiying'||request.model!==model)
      fail('SEED_CONTRACT','智赢原片归属或账号不符。');
    const path=verifyZyTask(model,id);
    if(!this.results.has(path)){
      const result=await this.query(id,model,true,request,job);
      if(result.status!=='completed')fail('DOWNLOAD_FAILED','智赢原片尚未就绪，保留原任务。');
    }
    const url=this.results.get(path);
    this.results.delete(path);
    if(url)return url;
    if(!zyLines[model].content)fail('DOWNLOAD_FAILED','智赢已完成但原片链接待查，请稍后按原号取回。');
    return this.content(id,model);
  }
  override download:Fetch=async(url,init)=>{
    const bearer=this.contentOnce===url;
    this.contentOnce=undefined;
    const headers=new Headers({Accept:'video/mp4,application/octet-stream'});
    if(bearer)headers.set('Authorization','Bearer '+this.key);
    return zyFetch(url,{method:'GET',headers,signal:init?.signal});
  };
}
