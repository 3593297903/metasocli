import { z } from 'zod';
import { fail, isCode } from '../core/errors.js';
import { canonicalSha256 } from '../storage/canonical.js';
import { readJson, writeJson } from '../storage/io.js';
import { waitLease } from '../storage/locking.js';
import { exists } from '../storage/paths.js';
import { extension, type Request } from '../seedance/request.js';
import { seedPath } from '../seedance/store.js';

export const origin='https://cn3.niuzhatian.com';
const limits={image:20,audio:15,video:50};
type Kind=keyof typeof limits;
const lifetime=71*3600000;
const media=z.object({id:z.string().min(1).max(1024).regex(/^[^\s\p{C}]+$/u),type:z.enum(['image','audio','video'])});
type Ref=z.infer<typeof media>;
const digest=z.string().regex(/^[0-9a-f]{64}$/);
const stamp=z.number().int().nonnegative();
const base={version:z.literal(2),expiresAt:stamp,checksum:digest};
const forward=media.extend({...base,uploadedAt:stamp,identity:z.record(z.string(),z.unknown())}).strict();
const reverse=z.discriminatedUnion('status',[
  z.strictObject({...base,idKey:digest,status:z.literal('valid'),contentKey:digest,uploadedAt:stamp}),
  z.strictObject({...base,idKey:digest,status:z.literal('conflict'),contentKeys:z.array(digest).min(2)})
]);

// Only absence permits a fresh ID binding. A damaged reverse record may hide a conflict.
async function record<T extends {checksum:string}>(path:string,schema:z.ZodType<T>){
  if(!await exists(path))return undefined;
  const result=schema.safeParse(await readJson(path).catch(e=>{
    if(isCode(e,'INVALID_JSON'))return null;
    throw e;
  }));
  if(!result.success)return null;
  const {checksum,...row}=result.data;
  return canonicalSha256(row)===checksum?result.data:null;
}
async function saveRecord(path:string,row:object){
  const data={version:2,...row};
  await writeJson(path,{...data,checksum:canonicalSha256(data)});
}
async function parallel(count:number,work:(i:number)=>Promise<void>){
  let cursor=0,stopped=false;
  const tasks=await Promise.allSettled(Array.from({length:Math.min(4,count)},async()=>{
    while(!stopped&&cursor<count){
      try{await work(cursor++);}catch(error){stopped=true;throw error;}
    }
  }));
  for(const t of tasks)if(t.status==='rejected')throw t.reason;
}

export function checkFiles(request:Pick<Request,'assets'>,files:Blob[]){
  if(files.length!==request.assets.length)fail('MISSING_ASSET','素材数不符。');
  return request.assets.map((a,i)=>{
    const type=a.mime.split('/')[0] as Kind;
    const file=files[i]!;
    if(!extension[a.mime]||file.type!==a.mime||file.size>limits[type]*1024*1024)
      fail('NZT_FILE',a.path+' 格式不支持或超出 '+limits[type]+' MB。');
    return {file,type,asset:a};
  });
}

export async function resolveMedia(root:string,credentialRef:string,request:Request,files:Blob[],
  upload:(path:string,file:Blob)=>Promise<unknown>,conflicts=new Set<string>()){
  const scope={provider:'nzt',origin,credentialRef};
  const inputs=checkFiles(request,files).map(({file,type,asset},i)=>{
    const identity={...scope,type,mime:asset.mime,sha256:asset.sha256,bytes:file.size};
    const label='素材 '+(i+1)+'（'+type+'）';
    return {file,identity,contentKey:canonicalSha256(identity),label};
  });
  const refs:Ref[]=[],expiry:number[]=[];
  const idHash=(id:string)=>canonicalSha256({...scope,id});
  const forwardPath=(key:string)=>seedPath(root,'nzt/media-v2/'+key+'.json');
  const reversePath=(key:string)=>seedPath(root,'nzt/media-ids/'+key+'.json');
  const conflict=(label:string)=>fail('NZT_UPLOAD',label+'编号冲突，未提交。请核对先前可能受影响的原单，恢复后续发未提交段。');
  const blocked=(key:string)=>conflicts.has(root+':'+key);
  for(const {contentKey,label} of inputs)if(blocked(contentKey))conflict(label);

  async function paired(i:number,path:string){
    const {contentKey,identity,label}=inputs[i]!;
    const row=await record(path,forward);
    if(!row||row.type!==identity.type||canonicalSha256(row.identity)!==contentKey||
      row.uploadedAt>Date.now()||row.expiresAt-row.uploadedAt!==lifetime||row.expiresAt<=Date.now())return;
    const idKey=idHash(row.id);
    if(blocked(contentKey)||blocked(idKey))conflict(label);
    const back=await record(await reversePath(idKey),reverse);
    if(back?.status==='valid'&&back.idKey===idKey&&back.contentKey===contentKey&&
      back.uploadedAt===row.uploadedAt&&back.expiresAt===row.expiresAt)return row;
  }

  async function resolve(i:number){
    const {file,identity,contentKey,label}=inputs[i]!,{type,mime}=identity;
    const path=await forwardPath(contentKey);
    const lease=await waitLease(path+'.lock',150000);
    try{
      const cached=await paired(i,path);
      if(cached){refs[i]=media.parse(cached);expiry[i]=cached.expiresAt;return;}
      const name='ref-'+String(i+1).padStart(2,'0')+'.'+extension[mime];
      const uploadedAt=Date.now(),expiresAt=uploadedAt+lifetime;
      const result=media.safeParse(await upload('/v1/media?'+new URLSearchParams({type,name}),file));
      if(!result.success||result.data.type!==type)fail('NZT_UPLOAD',label+'上传回执缺失或类型不符。');
      const idKey=idHash(result.data.id),index=await reversePath(idKey);
      // Fixed order: content lock, then one short ID lock. No network inside this lock.
      const idLease=await waitLease(index+'.lock',150000);
      try{
        const old=await record(index,reverse);
        if(old===null||old&&(old.idKey!==idKey||old.status==='valid'&&old.expiresAt-old.uploadedAt!==lifetime))
          fail('NZT_UPLOAD',label+'编号归属无法核实，未提交。');
        if(old&&old.expiresAt>uploadedAt&&(old.status==='conflict'||old.contentKey!==contentKey)){
          const keys=old.status==='conflict'?old.contentKeys:[old.contentKey];
          const contentKeys=[...new Set([...keys,contentKey])];
          for(const key of [idKey,...contentKeys])conflicts.add(root+':'+key);
          await saveRecord(index,{idKey,status:'conflict',contentKeys,expiresAt:Math.max(old.expiresAt,expiresAt)});
          conflict(label);
        }
        if(blocked(idKey)||blocked(contentKey))conflict(label);
        await saveRecord(index,{idKey,status:'valid',contentKey,uploadedAt,expiresAt});
        await saveRecord(path,{identity,...result.data,uploadedAt,expiresAt});
      }finally{await idLease.release();}
      refs[i]=result.data;expiry[i]=expiresAt;
    }finally{await lease.release();}
  }
  await parallel(inputs.length,resolve);
  const expiresAt=Math.min(...expiry);
  if(inputs.some(({identity},i)=>refs[i]?.type!==identity.type)||new Set(refs.map(r=>r.id)).size!==inputs.length||expiresAt<=Date.now())
    fail('NZT_UPLOAD','素材回执冲突或过期，未创建视频。');
  // Re-read just this segment after the story and file checks, before dispatch is frozen.
  async function verify(){
    await parallel(inputs.length,async i=>{
      const {contentKey,label}=inputs[i]!;
      const row=await paired(i,await forwardPath(contentKey));
      if(!row||row.id!==refs[i]!.id||row.expiresAt!==expiry[i])fail('NZT_UPLOAD',label+'编号对应关系已变，未提交。');
    });
    if(Date.now()>=expiresAt)fail('NZT_UPLOAD','素材已过期，请续发未提交段。');
  }
  return {refs,expiresAt,verify};
}
