import { z } from 'zod';
import { fail, publicError } from '../core/errors.js';
import { TaskId, retryAfter } from '../metaso/client.js';
import { boundedBody, publicHttps, type Fetch } from '../metaso/transport.js';
import { sha256Hex } from '../storage/canonical.js';
import { ApiError, SeedClient, clearLimitReason, diagnostic, type encodeRequest } from '../seedance/client.js';
import { NZT, verifiedFiles, type Model, type Request } from '../seedance/request.js';
import { markGenerating, type State } from '../seedance/store.js';
import { loadNztApiKey } from './credentials.js';
import { origin, checkFiles, resolveMedia } from './media.js';

const number=z.number().int().nonnegative();
const modelSchema=z.object({
  id:z.literal(NZT),type:z.string().optional(),resolutions:z.array(z.string()).optional(),aspect_ratios:z.array(z.string()).optional(),
  durations:z.union([z.array(number),z.object({min:number,max:number})]).optional(),
  max_duration_by_resolution:z.record(z.string(),number).optional(),
  references:z.object({images:number.optional(),audios:number.optional(),videos:number.optional()}).optional(),
  modes:z.array(z.string()).optional(),price:z.object({unit:z.string().optional(),by_resolution:z.record(z.string(),z.number()).optional()}).optional()
});
type Capability=z.infer<typeof modelSchema>;
export function supported(model:Capability,r:Request){
  if(model.id!==NZT||model.type!=='video'||model.price?.unit!=='per_task'||!model.resolutions?.includes('720p')||
    !model.aspect_ratios?.includes('9:16')||r.model!==NZT||r.ratio!=='9:16')
    fail('NZT_MODEL','未确认 TT 视频型号、按条计价或 720p 竖屏能力。');
  const d=model.durations,t=r.duration;
  if(r.targetDuration<5||r.targetDuration>30||Math.ceil(r.targetDuration)!==t||
    !d||!(Array.isArray(d)?d.includes(t):d.min<=t&&t<=d.max)||t>(model.max_duration_by_resolution?.['720p']??30))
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
const creation=response.extend({model:z.literal(NZT),status:z.enum(['queued','processing','succeeded']),cost:z.number().nonnegative(),
  accepted:z.literal(true).optional(),created:z.literal(true).optional(),success:z.literal(true).optional()}).refine(consistent);
const observation=response.refine(consistent);
const endpoint='/v1/generations';
const errorMessage=z.object({error:z.object({message:z.string()})});
function hasEvidence(value:unknown):boolean{
  return !!value&&typeof value==='object'&&Object.entries(value).some(([k,v])=>
    /^(?:id|task_?id|generation_?id|cost|status|accepted|result_url)$/iu.test(k)&&v!=null||hasEvidence(v));
}

export class NztClient extends SeedClient {
  readonly index=new Map<string,string>();
  private readonly mediaConflicts=new Set<string>();
  private capabilities?:Promise<Capability>;
  private funds?:Promise<number>;
  override readonly credentialRef=sha256Hex('nzt-video:'+this.key);
  static override async configured(){return new NztClient(await loadNztApiKey());}
  private redact(message:string){
    return message.replaceAll(this.key,'[redacted]').replace(/(?:https?:\/\/|Bearer\s+|nzt-|sk-)[^\s]+/giu,'[redacted]').slice(0,300);
  }
  private async callTT(path:string,{body,key,query}:{body?:Blob|string;key?:string;query?:boolean}={}){
    const headers=new Headers({Authorization:'Bearer '+this.key});
    if(body)headers.set('Content-Type',typeof body==='string'?'application/json':body.type);
    if(key)headers.set('Idempotency-Key',key);
    const res=await fetch(origin+path,{method:body?'POST':'GET',headers,body,redirect:'error',signal:AbortSignal.timeout(body?120000:30000)})
      .catch(()=>fail('NZT_NETWORK','TT 请求中断或超时。'));
    let data:unknown;
    try{data=JSON.parse((await boundedBody(res,2*1024*1024)).toString('utf8'));}
    catch{if(res.ok)fail('SEED_CONTRACT','TT 回执不完整。');}
    const err=errorMessage.safeParse(data);
    const detail=err.success?this.redact(err.data.error.message):'';
    if(!res.ok){
      const pause=[401,402,403,429].includes(res.status);
      const delay=retryAfter(res.headers.get('retry-after'))??0;
      const refusal=!!detail&&[400,401,402,403,413,415,422,429].includes(res.status)&&!hasEvidence(data)&&
        (clearLimitReason(detail)||!/(?:受理|已创建|排队|处理中|任务号|未知|accepted|created|queued|processing|unknown|task.?id)/iu.test(detail)&&res.status!==429);
      throw new ApiError(res.status,delay,detail,undefined,false,refusal,pause,pause&&!delay);
    }
    // Only a terminal task query can carry an error as its result. Never expose raw error data.
    if(!data||typeof data!=='object')fail('SEED_CONTRACT','TT 响应格式无效。');
    const terminal=query&&!body&&'status' in data&&(data.status==='failed'||data.status==='canceled');
    const checked=terminal&&'error' in data?{...data,error:this.redact(diagnostic(data.error,this.key)).trim()}:data;
    if(JSON.stringify(checked).includes(this.key)||
       ('code' in data&&![0,200,'0','200'].includes(data.code as number))||('success' in data&&data.success===false)||
       ('error' in data&&!!data.error&&!terminal))
      fail('SEED_CONTRACT','TT 响应含有错误或矛盾字段。');
    return checked;
  }
  private async models(){
    const list=z.object({data:z.array(z.looseObject({id:z.string()}))}).safeParse(await this.callTT('/v1/models'));
    if(!list.success)fail('NZT_MODEL','模型清单格式未知。');
    const rows=list.data.data.filter(r=>r.id===NZT);
    if(rows.length!==1)fail('NZT_MODEL',rows.length?'TT 型号记录冲突。':'账号缺少 '+NZT);
    const match=modelSchema.safeParse(rows[0]);
    if(!match.success)fail('NZT_MODEL','TT 能力格式未知。');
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
    const files=await verifiedFiles(root,r);
    checkFiles(r,files);
    const model=await (this.capabilities??=this.models());
    supported(model,r);
    if(files.length&&await (this.funds??=this.balance())<=0)fail('NZT_BALANCE','TT 上传素材要求余额大于零。');
    const {refs,verify}=await resolveMedia(root,this.credentialRef,r,files,(path,file)=>this.callTT(path,{body:file}),this.mediaConflicts);
    await recheck();
    await verifiedFiles(root,r);
    await verify();
    const body=JSON.stringify({model:NZT,resolution:'720p',aspect_ratio:'9:16',duration:r.duration,prompt:r.prompt,
      ...(refs.length?{media:refs,...(model.modes?{generation_mode:'reference'}:{})}:{})});
    job.dispatch={key:'nzt-'+job.operationId,bodyHash:sha256Hex(body),body};
    await markGenerating(root,job,this.index);
    return {body,type:'application/json'};
  }
  override async create(model:Model,payload:ReturnType<typeof encodeRequest>,job?:State){
    if(model!==NZT||!job?.dispatch||job.status!=='submitting'||job.dispatch.body!==payload.body||job.credentialRef!==this.credentialRef)
      fail('SEED_CONTRACT','TT 发单记录不一致。');
    const parsed=creation.safeParse(await this.callTT(endpoint,{body:job.dispatch.body,key:job.dispatch.key}));
    if(!parsed.success||parsed.data.prompt!==undefined&&parsed.data.prompt!==JSON.parse(job.dispatch.body).prompt)
      fail('SEED_CONTRACT','TT 创建回执缺失或冲突。');
    job.cost=parsed.data.cost;job.rawStatus=parsed.data.status;
    return parsed.data.id;
  }
  override async query(id:string,model:Model){
    const parsed=observation.safeParse(await this.callTT(endpoint+'/'+encodeURIComponent(TaskId.parse(id)),{query:true}));
    if(model!==NZT||!parsed.success||parsed.data.id!==id)
      fail('SEED_CONTRACT','TT 查询任务号或类型与原单不符。');
    const {status,error}=parsed.data;
    if(!['queued','processing','succeeded','failed','canceled'].includes(status))fail('SEED_CONTRACT','TT 任务状态待查。');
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
