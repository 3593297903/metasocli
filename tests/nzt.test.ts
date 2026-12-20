import {describe,expect,it,vi} from 'vitest';
import {Model,planRequest,isYingman,Request,isLegacyNzt} from '../src/seedance/request.js';
import {canonicalSha256,sha256Hex} from '../src/storage/canonical.js';
import {seedanceEntries,skillDecision} from '../scripts/seedance-skill.mjs';
import {supported,NztClient} from '../src/niuzhatian/client.js';
import {mkdtemp,readFile,writeFile,readdir,rename,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {checkFiles,resolveMedia} from '../src/niuzhatian/media.js';
import {nztCredentialStatus} from '../src/niuzhatian/credentials.js';
const trigger='$nzt2.5gouzi720pi9:16(398)',model='m-1b16a005c2';
function plan(seconds:number,images=0,audio=0,video=0,prompt='她说：“请打开参考图1。”\n继续。'){
  const assets=[images,audio,video].flatMap((n,i)=>Array.from({length:n},(_,k)=>({
    role:['reference_image','reference_audio','reference_video'][i],mime:['image/png','audio/wav','video/mp4'][i],
    path:'assets/'+i+'-'+k+'.png',sha256:sha256Hex(i+'-'+k)})));
  return planRequest({assets:[]} as any,{id:'S080',references:[],targetDurationSeconds:seconds,duration:Math.ceil(seconds),
    prompt,promptHash:sha256Hex(prompt),seedance:{assets,ratio:'9:16'}} as any,model as any);
}
describe('Gouzi 2.5',()=>{
 it('independent entry',()=>{expect(seedanceEntries.nzt2).toMatchObject({trigger,model,provider:'nzt'});expect(Model.parse(model)).toBe(model);expect(isYingman(model)).toBe(false)});
 it.each([3.9,4,4.1,4.9,30.1])('reject raw %s',s=>expect(()=>plan(s)).toThrow());
 it.each([5,5.6,29.9,30])('ceil %s',s=>expect(plan(s).duration).toBe(Math.ceil(s)));
 it.each([20,21,30])('all %s',n=>expect(plan(6,n,10,10).assets).toHaveLength(n+20));
 it.each([[31,0,0],[0,11,0],[0,0,11]])('limits %s %s %s',(i,a,v)=>expect(()=>plan(6,i,a,v)).toThrow());
 it('preserves literals',()=>expect(plan(6,1,1,1,'图序：参考图1\n“请打开参考图1。” @音频1 @视频1').prompt).toBe('图序：@图片1\n“请打开参考图1。” @音频1 @视频1'));
 it.each(['@图2','@图片0','@音频3','@视频1','必须首帧'])('reject %s',p=>expect(()=>plan(6,1,0,0,p)).toThrow());
 it.each(['$nzt2','$nzt2.5xiaoyue720pi9:16(378)','$nzt2.5gouzi720pi9:16(378)','$nzt2.5tt720p9:16(350)',trigger.replace('pi9','p9'),trigger.replace('398','350'),trigger+'x',trigger.slice(0,-1),trigger+' '+trigger,'“'+trigger+'”',trigger+'不要',trigger+' 例如'])('invalid %s',async p=>{
   expect((await skillDecision({entry:'nzt2',intent:'generate',message:p+'生成第一集第一段'})).status).toBe('no_submission')});
});

describe('NZT contract',()=>{
 const capability={id:model,type:'video',resolutions:['720p'],aspect_ratios:['9:16'],durations:[5,6,10],price:{unit:'per_task'}} as const;
 it('reads four-second Xiaoyue receipts without enabling new legacy orders',()=>{
   const r=plan(5,30,10,10);
   expect(()=>supported({...capability,durations:{min:5,max:30},references:{images:30,audios:10,videos:10}} as any,r)).not.toThrow();
   expect(isLegacyNzt(model)).toBe(false);
   const short={...r,duration:4,targetDuration:4};
   expect(Request.safeParse(short).success).toBe(false);
   for(const old of ['sd-2.5-fullblood','m-b7b1964a8a']){
     expect(isLegacyNzt(old)).toBe(true);
     expect(Request.safeParse({...short,model:old}).success).toBe(old==='m-b7b1964a8a');
     expect(Request.safeParse({...r,model:old}).success).toBe(true);
   }
 });
 it('checks discrete values and resolution cap',()=>{
   const r=plan(5.6);
   expect(()=>supported(capability as any,r)).not.toThrow();
   expect(()=>supported({...capability,max_duration_by_resolution:{'720p':5}} as any,r)).toThrow();
 });
 it('isolates bearer credentials',async()=>{
   await expect(nztCredentialStatus({env:{METASOCLI_NZT_VIDEO_API_KEY:'wrong'}})).rejects.toMatchObject({code:'API_KEY_INVALID'});
   const client=new NztClient('nzt-local-test'),headers:string[]=[];
   const original=globalThis.fetch;
   vi.stubGlobal('fetch',async(_:string,opts:RequestInit)=>{
     headers.push(new Headers(opts.headers).has('authorization')?'present':'absent');return new Response('test');
   });
   try{
     await client.download(client.content('sample'));
     await client.download('https://static.example.org/file',{headers:{authorization:'never'}});
     expect(headers).toEqual(['present','absent']);
     expect(()=>client.download('https://127.0.0.1/test')).toThrow();
   }finally{vi.stubGlobal('fetch',original);}
 });
 it('checks files individually',()=>{
   const r=plan(5,1,1,1);
   const files=r.assets.map((a,i)=>({type:a.mime,size:[20,15,50][i]!*1024*1024} as Blob));
   expect(checkFiles(r,files)).toHaveLength(3);
   for(let i=0;i<3;i++)expect(()=>checkFiles(r,files.map((f,k)=>k===i?{...f,size:f.size+1} as Blob:f))).toThrow();
 });
 it('accounts for narration, managed and external media and preserves dialogue',()=>{
   const story={assets:[['actor','character','image/png'],['voice','narration','audio/wav']].map(([assetId,kind,mime])=>({
     recipe:{assetId,kind},media:{mime,path:'refs/'+assetId,sha256:sha256Hex(assetId!)}
   }))};
   const prompt='{{ref:actor}} @图片2\r\n{{ref:voice}}\r\n“请打开参考图1。”';
   const external=plan(5,1).assets;
   const segment={references:[{assetId:'actor',role:'reference_image'}],narration:{assetId:'voice'},duration:5,
     seedance:{assets:external,ratio:'9:16'},prompt,promptHash:sha256Hex(prompt)};
   const request=planRequest(story as any,segment as any,model);
   expect(request.prompt).toBe('@图片1 @图片2\r\n@音频1\r\n“请打开参考图1。”');
   expect(request.assets.map(a=>a.mime)).toEqual(['image/png','audio/wav','image/png']);
   expect(request.requireAudio).toBe(true);
   story.assets[0]!.media.mime='image/webp';
   expect(()=>planRequest(story as any,segment as any,model)).toThrow(/WEBP/u);
 });
 it.each(['@图 1','@图２','@参考视频1','@图1 @图3'])('invalid tag %s',tag=>expect(()=>plan(6,2,0,0,tag)).toThrow());
});

describe('NZT media bindings',()=>{
 async function fixture(){
   const root=await mkdtemp(join(tmpdir(),'tt-pair-'));
   const dir=join(root,'.metasocli','seedance','nzt');
   const r=plan(5,1),account=sha256Hex('test-account');
   const blobs=[new Blob(['0-0'],{type:'image/png'})];
   const upload=vi.fn(async()=>({id:'first:/../opaque',type:'image'}));
   const resolve=()=>resolveMedia(root,account,r,blobs,upload);
   const initial=await resolve();
   const file=async(name:string)=>join(dir,name,(await readdir(join(dir,name))).find(n=>n.endsWith('.json'))!);
   return {resolve,initial,upload,dir,front:await file('media-v2'),back:await file('media-ids'),root,r,blobs,account};
 }
 it.each(['forward missing','reverse missing','forward checksum','reverse checksum','reverse truncated','forward truncated'])('%s',async fault=>{
   const {front,back,resolve,upload,initial}=await fixture();
   const path=fault.startsWith('forward')?front:back;
   if(fault.endsWith('missing'))await rename(path,path+'.bak');
   else if(fault.endsWith('truncated'))await writeFile(path,'{');
   else await writeFile(path,JSON.stringify({...JSON.parse(await readFile(path,'utf8')),checksum:'0'.repeat(64)}));
   await expect(initial.verify()).rejects.toMatchObject({code:'NZT_UPLOAD'});
   upload.mockResolvedValue({id:'fresh',type:'image'});
   const next=await resolve();await next.verify();
   expect(next.refs).toEqual([{id:'fresh',type:'image'}]);expect(upload).toHaveBeenCalledTimes(2);
 });
 it('leaves legacy rows alone and never extends TTL on reads',async()=>{
   const {dir,front,back,resolve,upload}=await fixture();
   const {version,checksum,...row}=JSON.parse(await readFile(front,'utf8'));
   const old=join(dir,'media',canonicalSha256(row.identity)+'.json');
   await mkdir(join(dir,'media'));const body=JSON.stringify({...row,checksum:canonicalSha256(row)});
   await writeFile(old,body);await rename(front,front+'.bak');await rename(back,back+'.bak');
   upload.mockResolvedValue({id:'new',type:'image'});
   const saved=await resolve();expect(saved.refs[0]?.id).toBe('new');expect(await readFile(old,'utf8')).toBe(body);
   const clock=vi.spyOn(Date,'now').mockReturnValue(saved.expiresAt-1);
   try{
     expect((await resolve()).expiresAt).toBe(saved.expiresAt);expect(upload).toHaveBeenCalledTimes(2);
     clock.mockReturnValue(saved.expiresAt);
     await expect(saved.verify()).rejects.toMatchObject({code:'NZT_UPLOAD'});
     upload.mockResolvedValue({id:'renewed',type:'image'});expect((await resolve()).refs[0]?.id).toBe('renewed');
     expect(upload).toHaveBeenCalledTimes(3);
   }finally{clock.mockRestore();}
 });
 it('does not overwrite a damaged reverse binding even when upload returns the same ID',async()=>{
   const {back,resolve,upload}=await fixture();
   await writeFile(back,'{');await expect(resolve()).rejects.toMatchObject({code:'NZT_UPLOAD'});
   expect(await readFile(back,'utf8')).toBe('{');
   upload.mockResolvedValue({id:'different',type:'image'});await (await resolve()).verify();
 });
 it('serializes same-file uploads and detects a later conflict before dispatch',async()=>{
   const {front,root,r,blobs,account,resolve,upload}=await fixture();
   await rename(front,front+'.bak');
   const [a,b]=await Promise.all([resolve(),resolve()]);
   expect(upload).toHaveBeenCalledTimes(2);expect(a.refs).toEqual(b.refs);
   const second=plan(5,0,1);
   const audio=[new Blob(['1-0'],{type:'audio/wav'})];
   await expect(resolveMedia(root,account,second,audio,async()=>({id:a.refs[0]!.id,type:'audio'})))
     .rejects.toMatchObject({code:'NZT_UPLOAD'});
   await expect(a.verify()).rejects.toMatchObject({code:'NZT_UPLOAD'});
   await expect(resolveMedia(root,account,r,blobs,upload)).rejects.toMatchObject({code:'NZT_UPLOAD'});
 });
});

describe('NZT receipt validation',()=>{
 const client=new NztClient('nzt-offline-secret');
 const body=JSON.stringify({model,prompt:'原稿'});
 const job={model,operationId:'test',status:'submitting',dispatch:{body,bodyHash:sha256Hex(body),key:'nzt-test'},credentialRef:client.credentialRef};
 async function mock(data:unknown,run:()=>Promise<unknown>,status=200){
   vi.stubGlobal('fetch',async()=>Response.json(data,{status}));
   try{return await run();}finally{vi.unstubAllGlobals();}
 }
 const create=()=>client.create(model,{body,type:'application/json'},{...job} as any);
 const receipt={id:'a',type:'video',model,status:'queued',cost:23};
 it.each([{accepted:false},{created:false},{success:false},{task_id:'b'},{generation_id:'b'},{video_id:'b'},
   {cost:-1},{prompt:'另一段'},{status:'failed',error:'失败'}])('rejects contradictory creation %j',async patch=>{
   await expect(mock({...receipt,...patch},create)).rejects.toMatchObject({code:'SEED_CONTRACT'});
 });
 it('accepts consistent optional IDs and ignores nested historical IDs',async()=>{
   expect(await mock({...receipt,accepted:true,created:true,success:true,task_id:'a',generation_id:'a',video_id:'a',
     history:{id:'b'}},create)).toBe('a');
 });
 it.each(['已建单，请查询原任务','已进入队列','result unknown','do not resubmit','已扣费','请求异常'])
   ('protects ambiguous POST responses even when accepted=false %s',async message=>{
     await expect(mock({accepted:false,error:{message}},create,400)).rejects.toMatchObject({createRejected:message==='请求异常'});
     await expect(mock({error:{message}},create,400)).rejects.toMatchObject({createRejected:false});
   });
 it('checks the frozen request, operation key, exact prompt and optional echoes on the original query',async()=>{
   const state={...job,taskId:'a',provider:'nzt'} as any;
   const request={model,prompt:'原稿'} as any;
   const query=()=>client.query('a',model,false,request,state);
   const good={...receipt,status:'succeeded',prompt:request.prompt};
   for(const patch of [{prompt:'原稿 '},{generation_id:'b'},{success:false},{error:'failed'}]){
     await expect(mock({...good,...patch},query)).rejects.toMatchObject({code:'SEED_CONTRACT'});
     expect(client.hasCompletion(state)).toBe(false);
   }
   await mock(good,query);expect(state.promptEcho).toBe('matched');expect(client.hasCompletion(state)).toBe(true);
   await mock({...good,prompt:undefined},query);expect(state.promptEcho).toBe('missing');
   state.dispatch={...state.dispatch,key:'nzt-another'};
   await expect(query()).rejects.toMatchObject({code:'SEED_STATE'});
 });
 it('does not infer HTTP rejection from plain text errors',async()=>{
   await expect(mock({error:'bad request'},create,400)).rejects.toMatchObject({createRejected:false});
 });
 it('redacts terminal diagnostics, not other response fields',async()=>{
   const query=()=>client.query('a',model);
   const base={...receipt,status:'failed',error:'失败\nnzt-offline-secret https://example.invalid/?token=123 '+'.'.repeat(500)};
   const result=await mock(base,query);
   expect(result).toMatchObject({status:'failed',reason:expect.stringMatching(/^失败 /u)});
   expect(JSON.stringify(result)).not.toMatch(/secret|example|token/u);
   await expect(mock({...base,model:'nzt-offline-secret'},query)).rejects.toMatchObject({code:'SEED_CONTRACT'});
 });
});
