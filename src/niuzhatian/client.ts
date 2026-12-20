import { z } from 'zod';
import { fail, publicError } from '../core/errors.js';
import { TaskId, retryAfter } from '../metaso/client.js';
import { boundedBody, publicHttps, type Fetch } from '../metaso/transport.js';
import { sha256Hex } from '../storage/canonical.js';
import { ApiError, SeedClient, createEvidence, checkTaskEcho, videoReason, type encodeRequest } from '../seedance/client.js';
import { NZT, isLegacyNzt, NztModel, isNztModel, Model, Request, assetCounts, nztIssue, nztLimits, verifiedFiles } from '../seedance/request.js';
import { markGenerating, type State } from '../seedance/store.js';
import { loadNztApiKey } from './credentials.js';
import { origin, checkFiles, resolveMedia } from './media.js';

const number=z.number().int().nonnegative();
const modelSchema=z.object({
  id:NztModel,type:z.string().optional(),resolutions:z.array(z.string()).optional(),aspect_ratios:z.array(z.string()).optional(),
  durations:z.union([z.array(number),z.object({min:number,max:number})]).optional(),
  max_duration_by_resolution:z.record(z.string(),number).optional(),
  references:z.object({images:number.optional(),audios:number.optional(),videos:number.optional()}).optional(),
  modes:z.array(z.string()).optional(),price:z.object({unit:z.string().optional(),by_resolution:z.record(z.string(),z.number()).optional()}).optional()
});
type Capability=z.infer<typeof modelSchema>;
export function supported(model:Capability,r:Request){
  if(!isNztModel(model.id)||model.type!=='video'||model.price?.unit!=='per_task'||!model.resolutions?.includes('720p')||
    !model.aspect_ratios?.includes('9:16')||r.model!==model.id||r.ratio!=='9:16')
    fail('NZT_MODEL','未确认 '+nztLimits[model.id].label+' 视频型号、按条计价或 720p 竖屏能力。');
  const issue=nztIssue(model.id,r.targetDuration,r.duration,assetCounts(r.assets));
  if(issue)fail(issue.code,issue.message);
  const d=model.durations,t=r.duration;
  if(!d||!(Array.isArray(d)?d.includes(t):d.min<=t&&t<=d.max)||t>(model.max_duration_by_resolution?.['720p']??30))
    fail('NZT_DURATION','账号未确认支持 720p '+t+' 秒，未调整原时长。');
  for(const type of ['image','audio','video'] as const){
    const count=r.assets.filter(a=>a.mime.startsWith(type+'/')).length;
    if(count>(model.references?.[`${type}s`]??0))fail('NZT_REFERENCES','账号未确认支持 '+count+' '+type);
  }
  if(r.assets.length&&model.modes&&!model.modes.includes('reference'))fail('NZT_MODE','该型号未声明普通参考模式。');
}

const response=z.object({id:TaskId,type:z.literal('video'),model:z.string().optional(),status:z.string(),cost:z.number().nonnegative().optional(),
  task_id:TaskId.optional(),generation_id:TaskId.optional(),video_id:TaskId.optional(),prompt:z.string().optional(),error:z.unknown().optional()});
const consistent=(r:z.infer<typeof response>)=>[r.task_id,r.generation_id,r.video_id].every(id=>id===undefined||id===r.id);
const creation=response.extend({model:NztModel,status:z.enum(['queued','processing','succeeded']),cost:z.number().nonnegative(),
  accepted:z.literal(true).optional(),created:z.literal(true).optional(),success:z.literal(true).optional()}).refine(consistent);
const observation=response.refine(consistent);
const endpoint='/v1/generations';
export class NztClient extends SeedClient {
  private readonly completed=new Set<string>();
  hasCompletion(job:State){
    return job.credentialRef===this.credentialRef&&this.completed.has(job.operationId);
  }
  readonly index=new Map<string,string>();
  private readonly mediaConflicts=new Set<string>();
  private readonly capabilities=new Map<NztModel,Promise<Capability>>();
  private funds?:Promise<number>;
  override readonly credentialRef=sha256Hex('nzt-video:'+this.key);
  static override async configured(){return new NztClient(await loadNztApiKey());}
  private redact(message:string){
    return message.replaceAll(this.key,'[redacted]').replace(/(?:https?:\/\/|Bearer\s+|nzt-|sk-)[^\s]+/giu,'[redacted]').slice(0,300);
  }
  private async callTT(path:string,{body,key,query,prompt}:{body?:Blob|string;key?:string;query?:boolean;prompt?:string}={}){
    const headers=new Headers({Authorization:'Bearer '+this.key});
    if(body)headers.set('Content-Type',typeof body==='string'?'application/json':body.type);
    if(key)headers.set('Idempotency-Key',key);
    const res=await fetch(origin+path,{method:body?'POST':'GET',headers,body,redirect:'error',signal:AbortSignal.timeout(body?120000:30000)})
      .catch(()=>fail('NZT_NETWORK','牛炸天请求中断或超时。'));
    let data:unknown;
    try{data=JSON.parse((await boundedBody(res,2*1024*1024)).toString('utf8'));}
    catch{if(res.ok)fail('SEED_CONTRACT','牛炸天回执不完整。');}
    if(!res.ok){
      const {rejected,accountPause}=createEvidence(data,res.status,res.headers,'nzt');
      const detail=this.redact(videoReason(data&&typeof data==='object'&&'error'in data?data.error:data,this.key,prompt));
      const delay=retryAfter(res.headers.get('retry-after'))??0;
      throw new ApiError(res.status,delay,detail,undefined,false,rejected,accountPause,accountPause&&!delay);
    }
    if(!data||typeof data!=='object'||Array.isArray(data))fail('SEED_CONTRACT','牛炸天响应格式无效。');
    const terminal=query&&!body&&'status' in data&&['failed','canceled','cancelled'].includes(String(data.status));
    const r=data as Record<string,unknown>;
    const checked=terminal?{...r,error:this.redact(videoReason(r.error??r.reason??r.message,this.key,prompt)).trim(),
      reason:undefined,message:undefined}:r;
    if(JSON.stringify(checked).includes(this.key)||!terminal&&(
       r.code!=null&&![0,200,'0','200'].includes(r.code as number)||r.success===false||r.error!=null))
      fail('SEED_CONTRACT','牛炸天响应含有错误或矛盾字段。');
    if(query||key){
      const task=TaskId.safeParse(r.id);
      if(!task.success)fail('SEED_CONTRACT','牛炸天回执缺少任务号。');
      const target=endpoint+'/'+task.data,location=res.headers.get('location');
      if(location!==null&&location!==target&&location!==origin+target)
        fail('SEED_CONTRACT','牛炸天回执中的任务地址不一致。');
      checkTaskEcho(r,task.data,!!terminal,target,origin);
    }
    return checked;
  }
  private async models(id:NztModel=NZT){
    const list=z.object({data:z.array(z.looseObject({id:z.string()}))}).safeParse(await this.callTT('/v1/models'));
    if(!list.success)fail('NZT_MODEL','模型清单格式未知。');
    const rows=list.data.data.filter(r=>r.id===id);
    if(rows.length!==1)fail('NZT_MODEL',rows.length?id+' 型号记录冲突。':'账号缺少 '+id);
    const match=modelSchema.safeParse(rows[0]);
    if(!match.success)fail('NZT_MODEL',id+' 能力格式未知。');
    return match.data;
  }
  private async balance(){
    const data=z.object({balance:z.number()}).safeParse(await this.callTT('/v1/balance'));
    if(!data.success)fail('NZT_BALANCE','未确认账户余额。');
    return data.data.balance;
  }
  async diagnostics(){
    const issue=(e:unknown)=>e instanceof ApiError?{http:e.status,message:e.message}:publicError(e);
    const [caps,balance]=await Promise.allSettled([this.models(),this.balance()]);
    const capability=caps.status==='fulfilled'?caps.value:undefined;
    return {modelPresent:capability?true:caps.status==='rejected'&&publicError(caps.reason).message.includes('账号缺少')?false:'未知',
      billing:capability?.price?.unit??'未知',price720p:capability?.price?.by_resolution?.['720p']??'未知',
      capabilities:caps.status==='fulfilled'?Object.fromEntries(Object.keys(modelSchema.shape)
      .map(k=>[k,caps.value[k as keyof Capability]??'未知'])):{issue:issue(caps.reason)},
      balance:balance.status==='fulfilled'?balance.value:{issue:issue(balance.reason)}};
  }
  async prepareTT(root:string,job:State,r:Request,recheck:()=>Promise<unknown>){
    if(!isNztModel(r.model)||isLegacyNzt(r.model)||job.model!==r.model||job.provider!=='nzt'||!Request.safeParse(r).success)
      fail('SEED_CONTRACT','牛炸天型号或冻结请求不符。');
    const files=await verifiedFiles(root,r);
    checkFiles(r,files);
    if(!this.capabilities.has(r.model))this.capabilities.set(r.model,this.models(r.model));
    const model=await this.capabilities.get(r.model)!;
    supported(model,r);
    if(files.length&&await (this.funds??=this.balance())<=0)fail('NZT_BALANCE','牛炸天上传素材要求余额大于零。');
    const {refs,verify}=await resolveMedia(root,this.credentialRef,r,files,(path,file)=>this.callTT(path,{body:file}),this.mediaConflicts);
    await recheck();
    await verifiedFiles(root,r);
    await verify();
    const body=JSON.stringify({model:r.model,resolution:'720p',aspect_ratio:'9:16',duration:r.duration,prompt:r.prompt,
      ...(refs.length?{media:refs,...(model.modes?{generation_mode:'reference'}:{})}:{})});
    job.dispatch={key:'nzt-'+job.operationId,bodyHash:sha256Hex(body),body};
    await markGenerating(root,job,this.index);
    return {body,type:'application/json'};
  }
  override async create(model:Model,payload:ReturnType<typeof encodeRequest>,job?:State){
    if(!isNztModel(model)||isLegacyNzt(model)||job?.model!==model||!job.dispatch||job.dispatch.bodyHash!==sha256Hex(job.dispatch.body)||
       job.dispatch.key!=='nzt-'+job.operationId||JSON.parse(job.dispatch.body).model!==model||job.status!=='submitting'||job.dispatch.body!==payload.body||job.credentialRef!==this.credentialRef)
      fail('SEED_CONTRACT','牛炸天发单记录不一致。');
    const parsed=creation.safeParse(await this.callTT(endpoint,{body:job.dispatch.body,key:job.dispatch.key,prompt:JSON.parse(job.dispatch.body).prompt}));
    if(!parsed.success||parsed.data.model!==model||parsed.data.prompt!==undefined&&parsed.data.prompt!==JSON.parse(job.dispatch.body).prompt)
      fail('SEED_CONTRACT','牛炸天创建回执缺失或冲突。');
    job.cost=parsed.data.cost;job.rawStatus=parsed.data.status;
    return parsed.data.id;
  }
  override async query(id:string,model:Model,_requireIdentity=false,request?:Request,job?:State){
    let prompt=request?.prompt;
    if(job){
      this.completed.delete(job.operationId);
      const d=job.dispatch;
      if(job.provider!=='nzt'||job.taskId!==id||job.credentialRef!==this.credentialRef||job.model!==model||request?.model!==model||
         !d||d.key!=='nzt-'+job.operationId||d.bodyHash!==sha256Hex(d.body))
        fail('SEED_STATE','牛炸天原账号、操作或冻结请求不一致，未查询。');
      const sent=z.object({model:z.literal(model),prompt:z.string().min(1)}).safeParse(JSON.parse(d.body));
      if(!sent.success||sent.data.prompt!==prompt)fail('SEED_STATE','牛炸天实发正文与原批次内容冲突，未查询。');
      prompt=sent.data.prompt;
    }
    const parsed=observation.safeParse(await this.callTT(endpoint+'/'+encodeURIComponent(TaskId.parse(id)),{query:true,prompt}));
    if(!isNztModel(model)||!parsed.success||parsed.data.id!==id||
      Model.safeParse(parsed.data.model).success&&parsed.data.model!==model)
      fail('SEED_CONTRACT','牛炸天查询任务号、型号或类型与原单不符。');
    const {error,prompt:echo}=parsed.data;
    const status=parsed.data.status==='cancelled'?'canceled':parsed.data.status;
    const hasEcho=echo!==undefined&&/\S/u.test(echo);
    if(hasEcho&&prompt!==undefined&&echo.replaceAll('\r\n','\n')!==prompt.replaceAll('\r\n','\n'))
      fail('SEED_CONTRACT','牛炸天回显提示词与原单实发内容冲突，未取片。');
    if(!['queued','processing','succeeded','failed','canceled'].includes(status))fail('SEED_CONTRACT','牛炸天任务状态待查。');
    if(job){
      job.promptEcho=hasEcho?'matched':'missing';
      if(status==='succeeded')this.completed.add(job.operationId);
    }
    return {status:status==='succeeded'?'completed':status==='canceled'?'cancelled':status,url:undefined,
      reason:typeof error==='string'&&error?error:status==='failed'?'平台生成失败':status==='canceled'?'平台已取消':''};
  }
  override content(id:string){return origin+endpoint+'/'+encodeURIComponent(TaskId.parse(id))+'/content';}
  override download:Fetch=(url,init)=>{
    const headers=new Headers(init?.headers);
    headers.delete('Authorization');
    const target=new URL(publicHttps(String(url)));
    if(target.origin===origin&&/^\/v1\/generations\/[\w-]+\/content$/u.test(target.pathname))headers.set('Authorization','Bearer '+this.key);
    return fetch(target.href,{...init,headers,redirect:'manual'});
  };
}
