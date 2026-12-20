import { createHash } from 'node:crypto';
import { realpath,readdir } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { inspectAudioContainer } from '../assets/audio.js';
import { inspectImage } from '../assets/image.js';
import { inspectVideo } from '../jobs/video.js';
import { fail, isCode, publicError } from '../core/errors.js';
import { ApiError } from '../seedance/client.js';
import { extension, type Request } from '../seedance/request.js';
import { seedPath, readPlan, type State } from '../seedance/store.js';
import { loadStory } from '../core/project.js';
import { canonicalSha256, sha256Hex } from '../storage/canonical.js';
import { exists, pathIdentity, projectPath, safePath } from '../storage/paths.js';
import { waitLease, type Lease } from '../storage/locking.js';
import { readJson, writeJson } from '../storage/io.js';
import { isZyModel, zyLines, type ZyModel } from './models.js';
import { api, mediaUrl, zyFetch } from './transport.js';

type Kind=keyof (typeof zyLines)[ZyModel]['maxBytes'];
const fileId=z.string().regex(/^file_[A-Za-z0-9_-]{16,100}$/u);
const prepareSchema=z.object({
  ticket:z.string().min(1).max(32768).regex(/^\S+$/u),
  complete_before:z.union([z.string(),z.number()]).optional(),
  upload:z.object({method:z.literal('PUT'),url:z.string().max(16384),headers:z.record(z.string(),z.string()),content_length:z.number().int()})
});
const completeSchema=z.object({id:fileId,object:z.literal('file'),size:z.number().int(),mime_type:z.string().optional(),md5:z.string().optional()});

export function zyFileLimit(model:ZyModel,kind:Kind){
  return zyLines[model].maxBytes[kind];
}

type Measurement={kind:Kind;seconds:number;bytes:number;md5:string;path:string};
type AccountLimits={maxBytes?:number;maxVideo?:number;maxAudio?:number};
export function checkZyDurations(model:ZyModel,items:Pick<Measurement,'kind'|'seconds'|'path'|'bytes'>[],account:AccountLimits={}){
  const {audioSeconds,videoTotal,audioTotal}=zyLines[model];
  const videoLimit=Math.min(videoTotal,account.maxVideo??Infinity);
  const audioLimit=Math.min(audioTotal??Infinity,account.maxAudio??Infinity);
  const sums={audio:0,video:0};
  for(const {kind,seconds,path,bytes} of items){
    if(bytes>Math.min(zyFileLimit(model,kind),account.maxBytes??Infinity))
      fail('ZY_FILE',path+' 超过智赢单件字节上限。');
    if(kind==='image')continue;
    if(!Number.isFinite(seconds)||seconds<=0)fail('ZY_FILE',path+' 无法确认素材时长。');
    if(kind==='audio'&&audioSeconds&&(seconds<audioSeconds[0]||seconds>audioSeconds[1]))
      fail('ZY_FILE',path+' 音频 '+seconds+' 秒，2.6 满血要求每段 2–45 秒。');
    sums[kind]+=seconds;
    const limit=kind==='audio'?audioLimit:videoLimit;
    if(sums[kind]-limit>1e-10)
      fail('ZY_FILE',path+' '+(kind==='audio'?'音频':'视频')+'累计 '+sums[kind]+' 秒，超过 '+limit+' 秒。');
  }
}

// A single checklist reuses the same verified Blob when comparing all four lines.
const metadata=new WeakMap<Blob,Promise<{seconds:number;sha256:string;md5:string}>>();
async function inspect(file:Blob,kind:Kind,root:string,path:string){
  const md5=createHash('md5');
  if(kind==='video'){
    const {sha256,duration}=await inspectVideo(await projectPath(root,path));
    for await(const part of file.stream())md5.update(part);
    return {sha256,seconds:duration,md5:md5.digest('hex')};
  }
  const bytes=Buffer.from(await file.arrayBuffer());
  let seconds=0;
  if(kind==='audio'){
    const audio=inspectAudioContainer(bytes);
    if(audio.mime!==file.type)fail('ZY_FILE','音频类型与原始字节不符。');
    seconds=audio.duration;
  }else{
    try{
      if(inspectImage(bytes).mime!==file.type)fail('ZY_FILE','图片类型与原始字节不符。');
    }catch(error){
      // H3 dimensions do not apply. verifiedFiles has already checked the format signature.
      if(!isCode(error,'IMAGE_DIMENSIONS'))throw error;
    }
  }
  return {sha256:sha256Hex(bytes),seconds,md5:md5.update(bytes).digest('hex')};
}
export async function checkZyFiles(request:Pick<Request,'model'|'assets'>,files:Blob[],root:string){
  const {model,assets}=request;
  if(!isZyModel(model)||assets.length!==files.length)fail('ZY_FILE','智赢素材数量或型号不一致。');
  const checked:Measurement[]=[];
  const seen=new Set<string>();
  for(const [i,asset] of assets.entries()){
    const file=files[i]!,kind=asset.mime.split('/')[0] as Kind;
    const limit=zyFileLimit(model,kind);
    if(asset.role!=='reference_'+kind||!extension[asset.mime]||file.type!==asset.mime||file.size<12||file.size>limit)
      fail('ZY_FILE',asset.path+' 类型不符或大小不合规，'+file.size+' 字节，上限 '+limit+' 字节。');
    if(seen.has(asset.sha256))fail('ZY_FILE',asset.path+' 重复绑定。');
    seen.add(asset.sha256);
    try{
      if(!metadata.has(file))metadata.set(file,inspect(file,kind,root,asset.path));
      const {sha256,seconds,md5}=await metadata.get(file)!;
      if(sha256!==asset.sha256)fail('ASSET_CHANGED','内容哈希与登记不符。');
      checked.push({kind,path:asset.path,seconds,bytes:file.size,md5});
    }catch(e){fail('ZY_FILE',asset.path+' · '+publicError(e).message);}
  }
  checkZyDurations(model,checked);
  return checked;
}

function expiry(value:string|number|undefined,start:number){
  const latest=start+900000;
  if(value===undefined)return latest;
  const stamp=typeof value==='number'||/^\d+$/u.test(value)?Number(value)*(Number(value)<1e12?1000:1):Date.parse(value);
  if(!Number.isFinite(stamp)||stamp<=Date.now())fail('ZY_UPLOAD','智赢素材确认票据无效或过期。');
  return Math.min(stamp,latest);
}

export async function uploadZyFile(key:string,file:Blob,filename:string,md5:string){
  const start=Date.now();
  const prepare=await api(key,'/v1/files?media_direct=prepare',{
    body:JSON.stringify({filename,mime_type:file.type,size:file.size,md5})
  });
  const parsed=prepareSchema.safeParse(prepare.row);
  if(!parsed.success)fail('ZY_UPLOAD','智赢上传申请回执无效。');
  const {ticket,upload,complete_before}=parsed.data;
  const target=mediaUrl(upload.url);
  const deadline=expiry(complete_before,start);
  if(!target.hostname.endsWith('.r2.cloudflarestorage.com')||!target.search||target.pathname==='/'||
     Object.keys(upload.headers).length!==1||upload.headers['Content-Type']!==file.type||upload.content_length!==file.size||
     Date.now()>=start+300000)
    fail('ZY_UPLOAD','智赢 R2 地址、有效期、上传头或字节数不一致。');
  const sent=await zyFetch(target.href,{method:'PUT',headers:{'Content-Type':file.type},body:file,
    signal:AbortSignal.timeout(180000)}).catch(()=>fail('ZY_UPLOAD','R2 上传中断，未创建视频。'));
  await sent.body?.cancel().catch(()=>{});
  if(!sent.ok)fail('ZY_UPLOAD','R2 上传失败 HTTP '+sent.status+'，未创建视频。');
  const body=JSON.stringify({ticket});
  for(let step=0;step<4;step++){
    if(Date.now()>=deadline)break;
    try{
      const done=await api(key,'/v1/files?media_direct=complete',{body});
      const result=completeSchema.safeParse(done.row);
      if(!result.success||result.data.size!==file.size||result.data.mime_type!==undefined&&result.data.mime_type!==file.type||
         result.data.md5!==undefined&&result.data.md5!==md5)
        fail('ZY_UPLOAD','智赢文件 ID、类型、字节数或 MD5 回执不符。');
      return result.data.id;
    }catch(e){
      if(!isCode(e,'ZY_NETWORK')&&!(e instanceof ApiError&&[408,409,429,500,502,503,504].includes(e.status)))throw e;
      const wait=Math.max(1000*2**step,e instanceof ApiError?e.retryMs:0);
      if(step===3||Date.now()+wait>=deadline)throw e;
      await delay(wait);
    }
  }
  return fail('ZY_UPLOAD','智赢上传确认票据过期，未创建视频。');
}

const hash=z.string().regex(/^[a-f0-9]{64}$/u);
const catalog=z.strictObject({scope:hash,files:z.record(hash,fileId),conflicts:z.array(fileId),checksum:hash});
// File IDs are scoped to the actual story and account, never to a particular model or batch.
// A content key commits to kind, actual MIME, byte length and the checked file hash.
const contentKeys=(request:Request,files:Blob[])=>request.assets.map((a,i)=>
  canonicalSha256({kind:a.mime.split('/')[0],sha256:a.sha256,mime:a.mime,size:files[i]!.size}));
async function ownerKey(root:string,credentialRef:string,projectId?:string){
  return canonicalSha256({provider:'zhiying',credentialRef,root:pathIdentity(await realpath(root)),
    projectId:projectId??(await loadStory(root)).projectId});
}
const idPath=(root:string,owner:string,id:string)=>
  seedPath(root,'zhiying/media-ids/'+canonicalSha256({owner,id}));
const batchScope=(owner:string,batch:string,model:string)=>canonicalSha256({owner,batch,model});
const batchPath=(root:string,scope:string)=>seedPath(root,'zhiying/uploads-v2/'+scope+'.json');
const conflict=(label:string)=>fail('ZY_UPLOAD',label+' 智赢素材编号冲突或归属无法确认，未提交。请核对可能受影响的原单，改用新编号续发。');
const claim=z.strictObject({owner:hash,idHash:hash,contents:z.array(hash),conflict:z.boolean(),checksum:hash});

// An existing directory without its committed record is an interrupted or damaged
// claim. It can never be treated as an unused ID, including after a restart.
async function ownership(path:string,owner:string,id:string){
  if(!await exists(path))return;
  if(await exists(path+'/quarantine.json'))return null;
  try{
    const previous=claim.safeParse(await readJson(await safePath(path+'/binding.json')));
    if(!previous.success)return null;
    const {checksum,...row}=previous.data;
    if(row.owner!==owner||row.idHash!==sha256Hex(id)||canonicalSha256(row)!==checksum||
       (!row.conflict&&row.contents.length!==1))return null;
    return row;
  }catch(error){
    if(isCode(error,'INVALID_JSON')||isCode(error,'ENOENT')||isCode(error,'FILE_LIMIT'))return null;
    throw error;
  }
}
async function matches(root:string,owner:string,id:string,identity:string){
  const row=await ownership(await idPath(root,owner,id),owner,id);
  return !!row&&!row.conflict&&row.contents[0]===identity;
}
// Lock order: batch, then individual IDs, then the existing dispatch lock.
// Only the forward cache lease spans a network request. A conflict has no TTL.
async function recordId(root:string,owner:string,id:string,identity?:string){
  const path=await idPath(root,owner,id);
  const lease=await waitLease(path+'.lock',150000);
  try{
    const old=await ownership(path,owner,id);
    if(old===null||old?.conflict)return false;
    if(old&&old.contents[0]===identity)return true;
    const contents=[...(old?.contents??[]),...(identity?[identity]:[])];
    const value={owner,idHash:sha256Hex(id),contents,conflict:!identity||!!old};
    const record={...value,checksum:canonicalSha256(value)};
    // Persist the veto before touching an earlier valid binding. An interrupted
    // replacement must not let the original owner reuse a disputed ID.
    if(value.conflict)await writeJson(path+'/quarantine.json',record);
    await writeJson(path+'/binding.json',record);
    return !value.conflict;
  }finally{await lease.release();}
}
async function loadCatalog(path:string,scope:string){
  const parsed=catalog.safeParse(await readJson(path));
  if(!parsed.success||parsed.data.scope!==scope)fail('ZY_UPLOAD','智赢原批素材归属异常。');
  const {checksum,...data}=parsed.data;
  if(canonicalSha256(data)!==checksum)fail('ZY_UPLOAD','原批素材 ID 索引校验失败。');
  return data;
}

// Legacy catalogs only contain a scope digest. Match it to a locally verified original
// account grant and plan before importing a claim. Leave old files and receipts untouched.
async function upgradeCatalogs(root:string,owner:string,credentialRef:string){
  const old=await seedPath(root,'zhiying/uploads');
  if(!await exists(old))return;
  const marker=await seedPath(root,'zhiying/media-ids/legacy-'+owner+'.json');
  if(await exists(marker)&&await readJson(marker)===owner)return;
  const lease=await waitLease(marker+'.lock',150000);
  try{
    if(await exists(marker)&&await readJson(marker)===owner)return;
    const listing=new Set(await readdir(old));
    const accounts=await seedPath(root,'accounts');
    for(const name of await exists(accounts)?await readdir(accounts):[]){
      const batch=name.slice(0,-5);
      if(!name.endsWith('.json')||!z.uuid().safeParse(batch).success)continue;
      for(const model of Object.keys(zyLines)){
        const scope=canonicalSha256({root,provider:'zhiying',batch,credentialRef,model});
        if(!listing.has(scope+'.json'))continue;
        const plan=await readPlan(root,batch);
        const grant=await readJson(await seedPath(root,'accounts/'+name));
        if(plan.model!==model||canonicalSha256(grant)!==canonicalSha256({credentialRef,scopeHash:plan.scopeHash,provider:'zhiying'}))
          fail('ZY_UPLOAD','旧智赢素材无法核对原批账号。');
        const data=await loadCatalog(await seedPath(root,'zhiying/uploads/'+scope+'.json'),scope);
        for(const id of data.conflicts)await recordId(root,owner,id);
        for(const [identity,id] of Object.entries(data.files))await recordId(root,owner,id,identity);
        const current={...data,scope:batchScope(owner,batch,model)};
        const path=await batchPath(root,current.scope);
        if(!await exists(path))await writeJson(path,{...current,checksum:canonicalSha256(current)});
      }
    }
    await writeJson(marker,owner);
  }finally{await lease.release();}
}

// Only the original batch can reuse a completed file. Tickets and signed URLs stay in memory.
export async function resolveZyMedia(root:string,batch:string,credentialRef:string,request:Request,files:Blob[],
  info:Measurement[],upload:(file:Blob,name:string,md5:string)=>Promise<string>,blocked=new Set<string>(),projectId?:string){
  if(!files.length)return [];
  const owner=await ownerKey(root,credentialRef,projectId);
  await upgradeCatalogs(root,owner,credentialRef);
  const scope=batchScope(owner,batch,request.model);
  const path=await batchPath(root,scope);
  const lease=await waitLease(path+'.lock',150000);
  try{
    const state=await exists(path)?await loadCatalog(path,scope):
      {scope,files:{} as Record<string,string>,conflicts:[] as string[]};
    const keys=contentKeys(request,files);
    // Do not turn a conflict in this submission into an automatic re-upload
    // on a later segment. A fresh explicit continuation may acquire new IDs.
    for(const [i,key] of keys.entries())if(blocked.has(scope+key))conflict(request.assets[i]!.path);
    let cursor=0,stopped=false,changed=false;
    const workers=await Promise.allSettled(Array.from({length:Math.min(files.length,4)},async()=>{
      try{
        while(!stopped&&cursor<files.length){
          const i=cursor++,identity=keys[i]!,asset=request.assets[i]!;
          const previous=state.files[identity];
          if(previous&&!state.conflicts.includes(previous)&&await matches(root,owner,previous,identity))continue;
          const id=await upload(files[i]!,'ref-'+(i+1)+'.'+extension[asset.mime],info[i]!.md5);
          if(!fileId.safeParse(id).success)fail('ZY_UPLOAD','智赢素材编号不合法。');
          changed=true;
          if(!await recordId(root,owner,id,identity)||state.conflicts.includes(id)){
            blocked.add(scope+identity);
            for(const [key,previousId] of Object.entries(state.files))if(previousId===id)blocked.add(scope+key);
            if(!state.conflicts.includes(id))state.conflicts.push(id);
            conflict(asset.path);
          }
          state.files[identity]=id;
        }
      }catch(e){stopped=true;throw e;}
    }));
    if(changed)await writeJson(path,{...state,checksum:canonicalSha256(state)});
    for(const worker of workers)if(worker.status==='rejected')throw worker.reason;
    const ids=keys.map(k=>state.files[k]!);
    if(ids.some(id=>!id||state.conflicts.includes(id))||new Set(ids).size!==ids.length)
      fail('ZY_UPLOAD','智赢素材回执冲突或缺失。');
    return ids;
  }finally{await lease.release();}
}

// Recheck both directions after verifying files and hold the sorted ID leases through
// the durable pre-POST latch. No network, version assignment or dispatch on mismatch.
export async function freezeZyMedia(root:string,batch:string,credentialRef:string,request:Request,files:Blob[],
  ids:string[],freeze:()=>Promise<void>,projectId?:string){
  if(request.assets.length!==ids.length||files.length!==ids.length||new Set(ids).size!==ids.length)conflict('顺序或数量不符。');
  if(!ids.length)return freeze();
  const owner=await ownerKey(root,credentialRef,projectId),scope=batchScope(owner,batch,request.model);
  const path=await batchPath(root,scope);
  const locks:Lease[]=[await waitLease(path+'.lock',150000)];
  try{
    const state=await loadCatalog(path,scope),keys=contentKeys(request,files);
    for(const id of [...ids].sort())locks.push(await waitLease(await idPath(root,owner,id)+'.lock',150000));
    for(const [i,id] of ids.entries()){
      const key=keys[i]!;
      if(state.files[key]!==id||state.conflicts.includes(id)||!await matches(root,owner,id,key))conflict(request.assets[i]!.path);
    }
    await freeze();
  }finally{await Promise.all(locks.reverse().map(lease=>lease.release()));}
}

export async function zyMediaWarnings(root:string,job:Pick<State,'credentialRef'|'provider'|'dispatch'|'projectId'>){
  if(job.provider!=='zhiying'||!job.credentialRef||!job.dispatch)return [];
  try{
    const data=JSON.parse(job.dispatch.body);
    const ids:string[]=[...(data.reference_images??[]),...(data.reference_audios??[]),...(data.reference_videos??[])];
    if(!ids.length)return [];
    const owner=await ownerKey(root,job.credentialRef,job.projectId);
    for(const id of ids){
      const row=await ownership(await idPath(root,owner,id),owner,id);
      if(row===null||row?.conflict)return ['智赢素材编号存在冲突或损坏，请核对已受理原片，不自动重发。'];
    }
    return [];
  }catch{return ['智赢原单素材归属暂未核实，请核对原片。'];}
}
