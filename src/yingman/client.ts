import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { inspectAudioContainer } from '../assets/audio.js';
import { inspectImage } from '../assets/image.js';
import { inspectVideo } from '../jobs/video.js';
import { projectPath } from '../storage/paths.js';
import { fail, publicError } from '../core/errors.js';
import { TaskId } from '../contracts/task.js';
import { seedCounts } from '../contracts/story.js';
import { canonicalSha256, sha256Hex } from '../storage/canonical.js';
import { publicHttps, type Fetch } from '../metaso/transport.js';
import { SeedClient, ApiError, checkTaskEcho, videoReason, rejectedAsset } from '../seedance/client.js';
import { YM, YM_LEGACY, isYingman, maxReferenceIssue, minimumSeconds, extension, verifiedFiles, type YingmanModel, type Model, type Request } from '../seedance/request.js';
import { markGenerating, type Entry, type State } from '../seedance/store.js';
import { loadYingmanApiKey } from './credentials.js';

const origin='https://yingman.xlapis.com';
const api=origin+'/v1/';
const size='720x1280';
const uploadFields={reference_image:'input_reference',reference_audio:'input_audio',reference_video:'input_video',first_frame:'first_frame',last_frame:'last_frame'};

export function multipart(r:Request,files:Blob[]) {
  if(!isYingman(r.model)||r.ratio!=='9:16'||files.length!==r.assets.length)fail('YINGMAN_REQUEST','萤漫请求不匹配。');
  if(r.model===YM){
    const issue=maxReferenceIssue(seedCounts({references:[],seedance:{assets:r.assets}}));
    if(issue)fail('SEED_ASSETS',issue);
  }
  const boundary='metasocli-'+randomUUID(), parts:(string|Blob)[]=[];
  for(const [name,value] of Object.entries({model:r.model,prompt:r.prompt,seconds:r.duration,size}))
    parts.push('--'+boundary+'\r\nContent-Disposition: form-data; name="'+name+'"\r\n\r\n',String(value),'\r\n');
  r.assets.forEach((a,i)=>{
    if(!a.role.startsWith('reference_'))fail('YINGMAN_SEMANTICS','不支持强制首尾帧。');
    parts.push('--'+boundary+'\r\nContent-Disposition: form-data; name="'+uploadFields[a.role]+'"; filename="ref-'+(i+1)+'.'+extension[a.mime]+'"\r\nContent-Type: '+a.mime+'\r\n\r\n',files[i]!,'\r\n');
  });
  parts.push('--'+boundary+'--\r\n');
  const body=new Blob(parts);
  // Conservative decimal MB. Include UTF-8 text, every part header and boundary.
  if(body.size>128_000_000)fail('YINGMAN_SIZE','整单 '+body.size+' 字节，超过 128 MB。');
  return {body,type:'multipart/form-data; boundary='+boundary};
}

export async function checkedMultipart(root:string,r:Request,files:Blob[]){
  const payload=multipart(r,files);
  const uploads:NonNullable<State['uploads']>=[];
  for(const [i,file] of files.entries()){
    const a=r.assets[i]!;
    try{
      if(file.type.startsWith('video/')){
        const {sha256,width,height,duration}=await inspectVideo(await projectPath(root,a.path));
        if(sha256!==a.sha256)fail('ASSET_CHANGED','视频已变更。');
        uploads.push({bytes:file.size,width,height,durationMs:durationMs(duration)});
      }else{
        const bytes=Buffer.from(await file.arrayBuffer());
        if(file.type.startsWith('audio/')){
          inspectAudioContainer(bytes);
          uploads.push({bytes:file.size});
        }else{
          const {width,height}=inspectImage(bytes);
          uploads.push({bytes:file.size,width,height});
        }
      }
    }catch(e){
      const issue=publicError(e);
      fail(issue.code,a.path+' · '+issue.message);
    }
  }
  return {payload,uploads};
}

const money=z.union([z.number(),z.string().regex(/^\d+(\.\d+)?$/)]).transform(Number).pipe(z.number().nonnegative());
const balance=z.object({available:money,frozen:money});
const modelInfo=z.object({id:z.string(),available:z.boolean().optional()});
const response=z.object({id:TaskId,model:z.string().optional(),status:z.string().optional(),
  prompt:z.string().optional(),seconds:z.coerce.number().optional(),size:z.string().optional(),error:z.unknown().optional()}).passthrough();
type Observation=z.infer<typeof response>;
const responses={
  reference_image:['input_images','图片'],
  reference_audio:['input_audios','音频'],
  reference_video:['input_videos','视频']
} as const;
type Check=NonNullable<State['materialCheck']>;
const positive=(x:unknown):x is number=>typeof x==='number'&&Number.isSafeInteger(x)&&x>0;
// Nearest integer millisecond, positive half ties round up.
export const durationMs=(seconds:number)=>Math.round(seconds*1000);
const samePrompt=(a:string,b:string)=>a.replaceAll('\r\n','\n')===b.replaceAll('\r\n','\n');
function checkLocation(value:string,raw:unknown){
  const parsed=response.safeParse(raw);
  if(!parsed.success)fail('SEED_CONTRACT','萤漫任务号或地址异常。');
  const path='/v1/videos/'+parsed.data.id;
  if(value!==path&&value!==origin+path)fail('SEED_CONTRACT','萤漫任务地址与任务号冲突。');
}
function requestConflict(data:Observation,r:Request,checkPrompt=true){
  return (checkPrompt&&data.prompt!==undefined&&!samePrompt(data.prompt,r.prompt))||(data.seconds!==undefined&&data.seconds!==r.duration)||
    (data.size!==undefined&&data.size!==size);
}
const format=(mime:string)=>['image/png','image/jpeg','image/webp','audio/mpeg','audio/wav','video/mp4'].includes(mime)?
  mime.split('/')[1]!.toUpperCase():'其他格式';

// Only emit controlled labels, counts and numeric measurements. Never persist the raw response.
export function checkMaterials(data:Record<string,unknown>,r:Request,bindings:Entry['bindings'],uploads:State['uploads']):Check{
  const missing:string[]=[],differences:string[]=[],counts:string[]=[];
  for(const [role,[key,name]] of Object.entries(responses)){
    const indices=r.assets.flatMap((a,i)=>a.role===role?[i]:[]);
    const list=data[key];
    if(!indices.length&&list===undefined)continue;
    if(!Array.isArray(list)){
      missing.push(list===undefined?'平台未列出参考'+name:name+'清单无效');
      continue;
    }
    if(indices.length)counts.push(name+' '+indices.length+' 项');
    if(role==='reference_image'){
      const noDimensions=list.slice(0,indices.length).filter(x=>x&&typeof x==='object'&&!Array.isArray(x)&&x.width==null&&x.height==null).length;
      if(noDimensions)missing.push(noDimensions+' 张参考图回执缺宽高');
    }
    if(indices.length!==list.length)
      differences.push(name+'数量不符（发送 '+indices.length+'，平台列出 '+list.length+'）');
    for(const [n,i] of indices.entries()){
      if(n>=list.length)break;
      const item=list[n],asset=r.assets[i]!,binding=bindings?.[i],meta=uploads?.[i];
      const label=name+' #'+(n+1)+' ';
      if(!item||typeof item!=='object'||Array.isArray(item)){missing.push(label+'条目无效');continue;}
      if(!binding||binding.role!==role||binding.ordinal!==n+1||binding.sha256!==asset.sha256)
        missing.push(label+'缺少可靠的本地绑定');
      if(!meta||!positive(meta.bytes))missing.push(label+'缺少上传记录');
      for(const field of ['mime_type','mime'] as const){
        if(field==='mime'&&item.mime==null)continue;
        const mime=item[field];
        if(typeof mime!=='string'||!/^[a-z]+\/[a-z0-9.+-]+$/iu.test(mime))missing.push(label+field+' 缺失或无效');
        else if(mime.toLowerCase()!==asset.mime)
          differences.push(label+'格式不符（发送 '+format(asset.mime)+'，平台列出 '+format(mime.toLowerCase())+'）');
      }
      if(item.type!=null&&item.type!==asset.mime&&item.type!==asset.mime.split('/')[0]){
        if(typeof item.type==='string'&&/^(image|video|audio)(\/[a-z0-9.+-]+)?$/iu.test(item.type))
          differences.push(label+'类型不符');
        else missing.push(label+'类型无效');
      }
      if(item.sha256!=null){
        if(typeof item.sha256!=='string'||!/^[a-f0-9]{64}$/iu.test(item.sha256))missing.push(label+'哈希无效');
        else if(item.sha256.toLowerCase()!==asset.sha256)differences.push(label+'SHA-256 不符');
      }
      for(const [k,expected] of Object.entries({bytes:meta?.bytes,width:meta?.width,height:meta?.height,duration_ms:meta?.durationMs})){
        const required=role==='reference_image'?k!=='duration_ms':role==='reference_video'&&k==='duration_ms';
        if(!required&&(expected===undefined||item[k]==null))continue;
        if(!positive(expected)||!positive(item[k]))missing.push(label+k+' 缺失或无效');
        else if(expected!==item[k])differences.push(label+k+' 不符（发送 '+expected+'，平台列出 '+item[k]+'）');
      }
    }
  }
  const result=differences.length?'conflict':missing.length?'unverified':'matched';
  const summary=result==='matched'?'平台回显信息相符（'+(counts.join('、')||'无参考素材')+'）':
    [...differences,...missing].join('。');
  return {result,checkedAt:new Date(Date.now()).toISOString(),summary};
}

export class YingmanClient extends SeedClient {
  override readonly credentialRef=sha256Hex('yingman-video:'+this.key);
  static override async configured(){return new YingmanClient(await loadYingmanApiKey());}
  async account(model:YingmanModel=YM){
    try{return await this.readAccount(model);}
    catch(e){
      if(e instanceof ApiError)fail('YINGMAN_ACCOUNT_HTTP',e.message);
      throw e;
    }
  }
  private async readAccount(requested:YingmanModel){
    const model=modelInfo.safeParse(await this.json(api+'models/'+requested,{method:'GET'}));
    const funds=balance.safeParse(await this.json(api+'balance',{method:'GET'}));
    if(!model.success||model.data.id!==requested||model.data.available===false||!funds.success)
      fail('YINGMAN_ACCOUNT','型号不可用或余额结构无法核实。');
    return {model:model.data,funds:funds.data};
  }
  // Keep the exact file-backed multipart and immutable request identity together.
  // A new preflight or any create attempt consumes the previous capability.
  #authorized?:{root:string;identity:string;request:Request;body:Blob;type:string};
  private identity(job:State,r:Request){
    const {projectId,episodeId,segmentId,operationId,planId,planHash,credentialRef,requestHash}=job;
    if(job.provider!=='yingman'||job.route!=='auto'||!isYingman(r.model)||r.model===YM_LEGACY||job.model!==r.model||
       credentialRef!==this.credentialRef||job.inputHash!==requestHash||
       r.ratio!=='9:16'||!(r.targetDuration>=minimumSeconds(r.model)&&r.targetDuration<=30)||Math.ceil(r.targetDuration)!==r.duration||
       canonicalSha256({projectId,episodeId,segmentId,request:r})!==requestHash)
      fail('YINGMAN_AUTHORIZATION','萤漫操作、账号、型号或冻结请求不匹配，未发送。');
    return canonicalSha256({operationId,planId,planHash,credentialRef,requestHash,retryOf:job.retryOf});
  }
  async preflight(root:string,job:State,r:Request){
    this.#authorized=undefined;
    if(job.status!=='prepared'||job.taskId||job.generation||job.lastError?.code==='CREATE_RATE_LIMITED')fail('YINGMAN_AUTHORIZATION','此操作不能创建新单。');
    const identity=this.identity(job,r);
    const checked=await checkedMultipart(root,r,await verifiedFiles(root,r));
    this.#authorized={root,identity,request:r,...checked.payload};
    return checked;
  }
  override rejection(error:ApiError,item:Entry){return rejectedAsset(error,item,true,uploadFields).replaceAll(this.key,'[redacted]');}
  override async create(model:Model,payload:{body:Blob|string;type:string},job?:State){
    const grant=this.#authorized;
    this.#authorized=undefined;
    if(!grant||!job||job.status!=='prepared'||job.taskId||!isYingman(model)||model!==grant.request.model||
       payload.body!==grant.body||payload.type!==grant.type||grant.identity!==this.identity(job,grant.request))
      fail('YINGMAN_AUTHORIZATION','本次操作缺少匹配的一次性授权，未发送。');
    const request=grant.request;
    await markGenerating(grant.root,job);
    const raw=await this.json(api+'videos',
      {method:'POST',body:payload.body,headers:{'Content-Type':payload.type}},true,checkLocation,request.prompt);
    const d=z.object({id:TaskId,model:z.literal(model).optional(),prompt:z.unknown().optional(),error:z.unknown().optional(),status:z.unknown().optional(),
      accepted:z.boolean().optional(),success:z.boolean().optional(),created:z.boolean().optional(),task_id:TaskId.optional(),video_id:TaskId.optional()}).safeParse(raw);
    if(!d.success||d.data.id===this.key||d.data.error!=null||d.data.accepted===false||d.data.success===false||d.data.created===false||
       d.data.status!=null&&!['queued','in_progress','completed'].includes(String(d.data.status)))
      fail('SEED_CONTRACT','创建回执缺失或冲突。');
    checkTaskEcho(raw as Record<string,unknown>,d.data.id,false,'/v1/videos/'+d.data.id,origin);
    const echoedPrompt=d.data.prompt;
    const hasPromptText=typeof echoedPrompt==='string'&&/\S/u.test(echoedPrompt);
    if(hasPromptText&&!samePrompt(echoedPrompt,request.prompt))
      fail('YINGMAN_CREATE_PROMPT_MISMATCH','创建回执中的提示词与本段实发内容不符，任务号归属待核对。');
    const echo=response.safeParse(raw);
    if(!echo.success||requestConflict(echo.data,request,!hasPromptText))job.echoConflict=true;
    return d.data.id;
  }
  override async query(id:string,model:Model,attach=false,r?:Request,job?:State,bindings?:Entry['bindings']){
    const result=response.safeParse(await this.json(api+'videos/'+encodeURIComponent(id),{method:'GET'},false,checkLocation));
    if(!result.success)fail('SEED_CONTRACT','萤漫查询回执格式错误。');
    const d=result.data;
    if(d.id!==id||d.model!==model||!d.status||!['queued','in_progress','completed','failed','canceled','cancelled'].includes(d.status))
      fail('SEED_CONTRACT','萤漫任务号、型号或状态未核实。');
    const terminal=['failed','canceled','cancelled'].includes(d.status);
    checkTaskEcho(d,id,terminal,'/v1/videos/'+id,origin);
    if(!terminal&&(d.error!=null||d.code!=null&&![0,200,'0','200'].includes(d.code as number)))
      fail('SEED_CONTRACT','萤漫回执中的状态与错误冲突。');
    if(r&&d.prompt&&/\S/u.test(d.prompt)&&!samePrompt(d.prompt,r.prompt))
      fail('SEED_CONTRACT','查询回执中的提示词与本段实发内容不符，未取片。');
    const mismatch=!!(r&&requestConflict(d,r));
    const check=r&&job&&d.status==='completed'?checkMaterials(d,r,bindings,job.uploads):undefined;
    if(attach&&(!r||check?.result==='conflict'||mismatch||d.prompt!==r.prompt||d.seconds!==r.duration||d.size!==size))
      fail('SEED_CONTRACT','无法核实此段的原提示词、时长和尺寸，未绑定。');
    if(job&&mismatch)job.echoConflict=true;
    if(job&&check&&job.materialCheck?.result!=='conflict'){
      if(job.echoConflict){
        check.result='conflict';
        check.summary='原回执或提示词、时长、尺寸存在冲突。'+check.summary;
      }
      job.materialCheck=check;
      if(check.result==='conflict')job.echoConflict=true;
    }
    if(job&&d.status==='completed'){
      const stamp=typeof d.completed_at==='number'?d.completed_at*1000:typeof d.completed_at==='string'?Date.parse(d.completed_at):NaN;
      if(Number.isFinite(stamp)&&stamp>0&&stamp<=Date.now())job.completedAt=new Date(stamp).toISOString();
    }
    const status=d.status==='canceled'?'cancelled':d.status;
    const reason=videoReason(d.error??d.reason??d.message,this.key,r?.prompt);
    return {status,url:undefined,reason:reason||(status==='failed'?'平台生成失败':status==='cancelled'?'平台已取消':'')};
  }
  override content(id:string){return api+'videos/'+encodeURIComponent(id)+'/content';}
  override download:Fetch=(url,init)=>{
    const headers=new Headers(init?.headers);
    headers.delete('Authorization');
    if(new URL(publicHttps(url)).origin===origin)headers.set('Authorization','Bearer '+this.key);
    return fetch(url,{...init,headers,redirect:'manual'});
  };
}
