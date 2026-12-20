import { expect,it,vi } from 'vitest';
import { YM,YM_LEGACY,YM_SECONDS,planRequest,type YingmanModel } from '../src/seedance/request.js';
import { canonicalSha256,sha256Hex } from '../src/storage/canonical.js';
import { YingmanClient,multipart } from '../src/yingman/client.js';
import { loadYingmanApiKey } from '../src/yingman/credentials.js';
import { skillDecision } from '../scripts/seedance-skill.mjs';
import { resolve } from 'node:path';
import { parseYingmanScope,yingmanCommand } from '../src/yingman/instructions.js';
import { versionOrder } from '../src/yingman/history.js';
import { clearLimitReason, SeedClient } from '../src/seedance/client.js';
import { retryAfter } from '../src/metaso/client.js';
import { save, type State } from '../src/seedance/store.js';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCli } from '../src/cli/main.js';
const trigger='$ym2.5sd720p9:16';
const numbered={episodes:Array.from({length:17},(_,i)=>({id:'ep-'+(i+1),segments:[{id:'s01'},{id:'s03'}]}))} as any;
it.each([
  ['生成第一集第一段视频',['ep-1/s01']],
  ['生成第一集至第十六集的视频',numbered.episodes.slice(0,16).flatMap((e:any)=>e.segments.map((s:any)=>e.id+'/'+s.id))],
  ['取回第十六集第一、三段',['ep-16/s01','ep-16/s03']],
  ['取回第十六集的视频',['ep-16/s01','ep-16/s03']],
  ['取回第十六集第一段视频',['ep-16/s01']],
  ['取回第16集至第17集的视频',['ep-16/s01','ep-16/s03','ep-17/s01','ep-17/s03']],
  ['取回第一集第一段和第十六集第三段',['ep-1/s01','ep-16/s03']],
  ['等第16集第1段生成完再取回',['ep-16/s01']],
  ['取回第16集第1段的第二版',['ep-16/s01']],
] as const)('parses only the named episode/segment pairs: %s',(raw,ids)=>{
  const cmd=yingmanCommand(raw);expect(cmd?.scope).toBeTruthy();
  expect(parseYingmanScope(numbered,cmd!.scope!)?.episodes.flatMap(e=>e.segmentIds.map(s=>e.episodeId+'/'+s))).toEqual(ids);
  if(raw.startsWith('等'))expect(cmd).toHaveProperty('wait',true);
  if(raw.endsWith('版'))expect(cmd).toHaveProperty('version',2);
});
it.each(['第一集第一段和丢失的段','第十七集至第一集','第九十九集','第一集第一段吗','“第一集第一段”'])('rejects partial or ambiguous scope %s',text=>{
  expect(parseYingmanScope(numbered,text)).toBeUndefined();
});
it.each([['yingman','collect','--confirm'],['yingman','collect','--retry-of','x'],['video','run','--submit-only'],['video','run','--continue-submission']])('rejects mixed privileges %s',async(...args)=>{
  expect((await runCli([...args,'--root',process.cwd()])).exitCode).not.toBe(0);
});
const asset=(role:string,i:number)=>({role,path:'asset'+i,sha256:sha256Hex(''+i),mime:role==='reference_audio'?'audio/wav':role==='reference_video'?'video/mp4':'image/png'});
it('orders the same segment across equal timestamps and unrelated request hashes without using UUIDs',()=>{
  const stamp='2026-12-03T00:00:00.000Z';
  const a={operationId:'z',taskId:'first',attempt:1,createdAt:stamp,submittedAt:'2026-12-03T00:00:01.000Z'} as State;
  const b={...a,operationId:'a',taskId:'second',submittedAt:'2026-12-03T00:00:02.000Z'};
  let order=versionOrder([b,a]);
  expect(order.latest([a,b])).toBeUndefined();expect(order.version(b)).toBeUndefined();
  b.retryOf=a.operationId;
  order=versionOrder([b,a]);expect(order.version(b)).toBe(2);expect(order.latest([a,b])).toBe(b);
  delete b.retryOf;
  a.generation={startedAt:stamp,sequence:1};b.generation={startedAt:stamp,sequence:2};
  const missing={...a,operationId:'missing',taskId:undefined,generation:{startedAt:stamp,sequence:3}};
  order=versionOrder([b,missing,a]);
  expect(order.version(b)).toBe(2);expect(order.latest([a,b,missing])).toBe(missing);
});
it.each(['并发超限','可能未受理','本次未受理，任务已入队','rejected; task already accepted','并发超限，您的视频任务已进入队列，请勿重复提交。'])('does not infer rejection from a 429 summary: %s',detail=>{
  expect(clearLimitReason(detail)).toBe(false);
});
it('preserves the shared client Retry-After on Chuangyifang queries and creates',async()=>{
  const now=vi.spyOn(Date,'now').mockReturnValue(Date.UTC(2026,11,4));
  const send=vi.spyOn(globalThis,'fetch');
  const stamp='Fri Dec  6 08:49:37 2030', client=new SeedClient('offline-key');
  const model='seedance-2.5-face-full-5s-480p';
  try{
    send.mockResolvedValueOnce(Response.json({},{status:429,headers:{'x-ratelimit-scope':'account','Retry-After':stamp}}));
    await expect(client.query('task-1',model)).rejects.toMatchObject({retryMs:retryAfter(stamp)});
    send.mockResolvedValueOnce(Response.json({error:{context:{limit_scope:'account'}}},{status:429,headers:{'Retry-After':'7200'}}));
    await expect(client.create(model,{body:'{}',type:'application/json'})).rejects.toMatchObject({retryMs:7200000});
  }finally{send.mockRestore();now.mockRestore();}
});
it('keeps version two bound while an earlier receipt is missing and when it is recovered',()=>{
  const startedAt='2026-12-04T00:00:00.000Z';
  const jobs=[1,2,3].map(n=>({operationId:'op'+n,taskId:n===1?undefined:'t'+n,generation:{startedAt,sequence:n,fixed:true}} as State));
  expect(versionOrder(jobs).version(jobs[1]!)).toBe(2);
  jobs[0]!.taskId='t1';
  expect(versionOrder(jobs).version(jobs[1]!)).toBe(2);
});
it.each(['本次未受理，未进入队列','request not accepted','素材被拒'])('recognizes a stated rejection: %s',reason=>{
  expect(clearLimitReason(reason)).toBe(true);
});
it('requires a precise operation when old receipts could have appeared in a different order',()=>{
  const jobs=[1,2].map(n=>({operationId:'old'+n,taskId:'t'+n,status:'queued',
    generation:{startedAt:'2026-12-02T00:00:00.000Z',sequence:n},submittedAt:'2026-12-03T00:00:00.000Z'} as State));
  expect(versionOrder(jobs).slots[1]).toEqual(['old1','old2']);
  jobs[0]!.submittedAt='2026-12-03T00:01:00.000Z';
  expect(versionOrder(jobs).slots[1]).toEqual(['old1','old2']);
});
function render(prompt='测试',{assets=[],ratio='9:16',seconds=5,refs=[],registered=[],narration=undefined}:any={},model:YingmanModel=YM){
  return planRequest({assets:registered} as any,{id:'s01',duration:Math.ceil(seconds),targetDurationSeconds:seconds,parameters:{ratio},prompt,promptHash:sha256Hex(prompt),references:refs,narration,seedance:{assets}} as any,model);
}
it.each([[4,4],[4.9,5],[5.6,6],[29.9,30],[30,30]])('checks seconds before rounding %s to %s',(seconds,duration)=>{
  expect(render('原稿',{seconds},YM_SECONDS)).toMatchObject({model:YM_SECONDS,targetDuration:seconds,duration});
  if(seconds<5)expect(()=>render('原稿',{seconds},YM)).toThrow(/5–30/u);
});
it('maps the default and explicit per-request entry to Max only',async()=>{
  expect(YM).toBe('seedance-2.5-max');
  expect((await skillDecision({entry:'ym2',message:trigger,intent:'select'})).model).toBe('seedance-2.5-max');
  expect((await skillDecision({entry:'ym2',message:trigger+':s',intent:'select'})).model).toBe('guan-seedance-2.5');
});
it.each([['reference_image',20,30],['reference_audio',5,10],['reference_video',5,10]] as const)(
  'checks Max %s only and keeps full per-second and historical requests', (role,limit,original)=>{
    function sample(count:number,model:YingmanModel){
      const assets=Array.from({length:count},(_,i)=>asset(role,i));
      return render(role==='reference_image'?assets.map((_,i)=>'@图'+(i+1)).join(' '):'测试',{assets},model);
    }
    expect(sample(limit,YM).assets).toHaveLength(limit);
    expect(()=>sample(limit+1,YM)).toThrow(role);
    expect(sample(original,YM_LEGACY).assets).toHaveLength(original);
    const seconds=sample(original,YM_SECONDS);
    expect(seconds.assets).toHaveLength(original);
    expect(()=>multipart({...seconds,model:YM},seconds.assets.map(()=>new Blob()))).toThrow(role);
  });
it('includes the managed narration and registered image in Max limits',()=>{
  const registered=[['face','character','reference_image'],['voice','narration','reference_audio']].map(([assetId,kind,role],i)=>
    ({recipe:{assetId,kind},media:asset(role!,i)}));
  const assets=[...Array.from({length:20},(_,i)=>asset('reference_image',i+2)),
    ...Array.from({length:5},(_,i)=>asset('reference_audio',i+22))];
  expect(()=>render('测试',{assets,registered,refs:[{assetId:'face',role:'reference_image'}],narration:{assetId:'voice'}}))
    .toThrow(/reference_image.*21.*reference_audio.*6/u);
});
it.each([3.9,30.1])('rejects the original target %s outside the per-second range',seconds=>{
  expect(()=>render('原稿',{seconds},YM_SECONDS)).toThrow(/4–30/u);
});
it('distinguishes the host dotted-name match from a conflicting explicit selection',async()=>{
  const input={entry:'ym2',message:trigger+':s',intent:'select'};
  expect(await skillDecision(input)).toMatchObject({model:YM_SECONDS,status:'model_selected',message:'已选 720p 竖屏按秒'});
  expect(await skillDecision({...input,selectedInUI:true})).toEqual({status:'no_submission'});
  expect(await skillDecision({...input,entry:'ym2s',message:'只选型号',selectedInUI:true})).toMatchObject({model:YM_SECONDS});
  expect(await skillDecision({...input,message:trigger})).toMatchObject({model:YM});
});
it.each([':S','：s',':s.1',':ss',':s:','/s'])('never maps an invalid per-second suffix %s to a model',async suffix=>{
  const input={entry:'ym2',message:trigger+suffix,intent:'select'};
  expect(await skillDecision(input)).toEqual({status:'no_submission'});
});
it('uses source ordinals for global IDs and refuses ambiguous ordinals',()=>{
  const segment={id:'s080',seedance:{sourceSegment:{ordinal:5}}};
  const story={episodes:[{id:'ep-17',segments:[segment]}]};
  const exact=parseYingmanScope(story,'ep-17/s080');
  expect(exact?.episodes[0]?.segmentIds).toEqual(['s080']);
  expect(parseYingmanScope(story,'第17集第5段')).toEqual(exact);
  expect(parseYingmanScope(story,'第17集第80段')).toBeUndefined();
  expect(parseYingmanScope({episodes:[{id:'ep-17',segments:[segment,{id:'s05'}]}]},'第17集第5段')).toBeUndefined();
});
it.each(['9:160','9：16','9:16extra','9:16.1'])('bad suffix %s beats UI',async suffix=>{
  expect((await skillDecision({entry:'ym2',message:'$ym2.5sd720p'+suffix+' 生成第1集',intent:'generate',selectedInUI:true})).status).toBe('no_submission');
});
it.each(['不要生成第1集','生成第1集吗','示例 生成第1集','“生成第1集”','预览第1集','查状态','生成第1集多少钱','生成第1集 $ycy720sd2.5','生成第1集，别提交','生成第2集','生成第1集第1段'])('reject %s',async command=>{
  expect((await skillDecision({entry:'ym2',message:trigger+' '+command,intent:'generate',root:process.cwd(),episodes:['ep-1']})).status).toBe('no_submission');
});
it('rejects cross-story selection and mixed YCY invocation',async()=>{
  expect((await skillDecision({entry:'ym2',prior:{root:resolve('src'),message:trigger},root:process.cwd(),intent:'generate',message:'生成第1集',selectedInUI:true})).status).toBe('no_submission');
  expect((await skillDecision({entry:'ycy720sd2',intent:'generate',message:'$ycy720sd2.5 '+trigger+' 生成第1集'})).status).toBe('no_submission');
});
function operation(seconds=5){
 const client=new YingmanClient('offline-fixture'),request=render('原文',{seconds});
 const scope={projectId:crypto.randomUUID(),episodeId:'ep-1',segmentId:'s01'};
 const requestHash=canonicalSha256({...scope,request});
 const job:any={...scope,requestHash,inputHash:requestHash,credentialRef:client.credentialRef,
   provider:'yingman',model:YM,route:'auto',status:'prepared',operationId:crypto.randomUUID(),
   planId:crypto.randomUUID(),planHash:sha256Hex('scope'),schemaVersion:1,attempt:1,revision:0,
   createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()};
 return {client,request,job};
}
it.each([5,29,30])('single-use auto submission at %d seconds with no diagnostic GET',async seconds=>{
 const {client,request,job}=operation(seconds);
 const root=await mkdtemp(join(tmpdir(),'ym-post-'));
 const send=vi.spyOn(globalThis,'fetch').mockResolvedValue(Response.json({id:'offline_id'}));
 try{
   await save(root,job);
   const stale={...job},secondClient=new YingmanClient('offline-fixture');
   const other=await secondClient.preflight(root,stale,request);
   const {payload}=await client.preflight(root,job,request);
   expect(await client.create(YM,payload,job)).toBe('offline_id');
   await expect(client.create(YM,payload,job)).rejects.toMatchObject({code:'YINGMAN_AUTHORIZATION'});
   await expect(secondClient.create(YM,other.payload,stale)).rejects.toMatchObject({code:'YINGMAN_DISPATCH_STATE'});
   expect(send).toHaveBeenCalledTimes(1);
   expect(send.mock.calls[0]![1]?.method).toBe('POST');
 }finally{send.mockRestore();await rm(root,{recursive:true,force:true});}
});
it.each(['route','model','provider','requestHash','credentialRef','planHash','operationId','body','type','request','status'])('blocks substituted %s locally',async field=>{
 const {client,request,job}=operation();
 const {payload}=await client.preflight('.',job,request);
 if(field==='body')payload.body=new Blob(['other']);
 else if(field==='type')payload.type='application/json';
 else if(field==='request')request.prompt='other';
 else job[field]='other';
 await expect(client.create(YM,payload,job)).rejects.toMatchObject({code:'YINGMAN_AUTHORIZATION'});
});
it('never grants a legacy or already submitted operation',async()=>{
 const {client,request,job}=operation();
 for(const change of [{route:'圆-BD'},{status:'submitting'},{taskId:'old'}])
   await expect(client.preflight('.',{...job,...change},request)).rejects.toMatchObject({code:'YINGMAN_AUTHORIZATION'});
 const retired={...request,model:YM_LEGACY} as const;
 const {projectId,episodeId,segmentId}=job;
 const requestHash=canonicalSha256({projectId,episodeId,segmentId,request:retired});
 await expect(client.preflight('.',{...job,model:YM_LEGACY,requestHash,inputHash:requestHash},retired))
   .rejects.toMatchObject({code:'YINGMAN_AUTHORIZATION'});
});
it('never falls back to other keys',async()=>{
 await expect(loadYingmanApiKey({file:resolve('missing-test-key.json'),env:{METASO_API_KEY:'dummy',METASOCLI_IMAGE_API_KEY:'dummy'}})).rejects.toMatchObject({code:'API_KEY_MISSING'});
});
it.each([4,4.99,30.01,31])('bad seconds %d',seconds=>expect(()=>render('词',{seconds})).toThrow('5–30'));
it('blocks horizontal, unbound ordinals and unconfirmed frame/video semantics',()=>{
 expect(()=>render('词',{ratio:'16:9'})).toThrow('9:16');
 for(const p of ['@图1','@音频1','@视频1','{{ref:lost}}'])expect(()=>render(p)).toThrow();
 expect(()=>render('词',{assets:[asset('first_frame',1)]})).toThrow();
});
it.each([['reference_image',31],['reference_audio',11],['reference_video',11]] as const)('over %s', (role,count)=>{
 expect(()=>render('词',{assets:Array.from({length:count},(_,i)=>asset(role,i))})).toThrow(role);
});
it('registered character and narration remain ordered and URL-independent',()=>{
 const registered=[['face','character','reference_image'],['voice','narration','reference_audio']].map(([assetId,kind,role],i)=>({recipe:{assetId,kind},media:{...asset(role!,i),url:'https://forbidden.invalid/image'}}));
 const params={registered,refs:[{assetId:'face',role:'reference_image'}],narration:{assetId:'voice'}};
 const p='{{ref:face}}\r\n{{ref:voice}}\n请打开参考图1。';
 const req=render(p,params);
 expect(req.prompt).toContain('@图片1\r\n@音频1\n请打开参考图1。\n素材说明');
 expect(req.assets[0]).not.toHaveProperty('url');
 expect(render(p+'外观参考',params).prompt).not.toContain('素材说明');
});
it('multipart overhead included across image/audio/video',()=>{
 const req=render('@图1',{assets:['reference_image','reference_audio','reference_video'].map(asset)});
 const block=new Blob([Buffer.alloc(1_000_000)]);
 expect(()=>multipart(req,[40,40,48].map(n=>new Blob(Array(n).fill(block))))).toThrow('128 MB');
});
it('keeps literal markers inside spoken quotes',()=>{
 const p='@图1\n甲：“请打开参考图1。@图8 {{ref:abc}}”';
 expect(render(p,{assets:[asset('reference_image',0)]}).prompt).toBe(p.replace('@图1','@图片1'));
});

import { checkMaterials,durationMs } from '../src/yingman/client.js';
const roles=['reference_image','reference_audio','reference_video','reference_image'];
const frozen=render('@图1 @图2',{assets:roles.map(asset)});
const pinned=frozen.assets.map((a,i)=>({role:a.role,sha256:a.sha256,ordinal:i===3?2:1}));
const measurements=[{bytes:12,width:5,height:6},{bytes:20},{bytes:28,width:6,height:8,durationMs:1235},{bytes:13,width:5,height:6}];
const first={mime_type:'image/png',bytes:12,width:5,height:6};
const second={...first,bytes:13};
const video={mime_type:'video/mp4',duration_ms:1235};
const good={input_images:[first,second],input_audios:[{mime_type:'audio/wav'}],input_videos:[video]};
const check=(patch={})=>checkMaterials({...good,...patch},frozen,pinned,measurements);
it('matches three categories with no URL, hash or optional metadata',()=>expect(check().result).toBe('matched'));
it.each(['input_images','input_audios','input_videos'] as const)('missing, wrong count, wrong MIME and wrong type for %s',k=>{
 expect(check({[k]:undefined}).result).toBe('unverified');
 expect(check({[k]:[]}).result).toBe('conflict');
 const altered=[{...good[k][0],mime_type:'image/jpeg'},...good[k].slice(1)];
 expect(check({[k]:altered}).result).toBe('conflict');
 expect(check({[k]:{}}).result).toBe('unverified');
});
it.each([undefined,null,[],false,{},'bad',{...first,width:null},{...first,bytes:''},{...first,bytes:'12'},
 {...first,height:0},{...first,width:-1},{...first,width:1.2},{...first,bytes:NaN},{...first,bytes:Infinity},
 {...first,mime_type:' '},{...first,sha256:'not-a-hash'}].map(x=>[x]))('invalid item %# cannot match',x=>{
 expect(check({input_images:[x,second]}).result).toBe('unverified');
});
it('compares by category ordinal, conflict takes priority and leaks no URL',()=>{
 const result=check({input_images:[second,first],input_audios:undefined,input_videos:[{...video,url:'secret?token'}]});
 expect(result.result).toBe('conflict');
 expect(result.summary).toMatch(/图片 #1 bytes.*图片 #2 bytes.*音频/u);
 expect(result.summary).not.toContain('token');
 expect(check({input_images:[{...first,sha256:'f'.repeat(64)},second]}).result).toBe('conflict');
});
it('identical metadata is only a metadata match',()=>{
 const x=checkMaterials({...good,input_images:[first,first]},frozen,pinned,[...measurements.slice(0,3),measurements[0]!]);
 expect(x.result).toBe('matched');expect(x.summary).toContain('平台回显信息相符');
});
it('old or missing local evidence cannot certify matching assets',()=>{
 expect(checkMaterials(good,frozen,pinned,undefined).result).toBe('unverified');
 expect(checkMaterials(good,frozen,undefined,measurements).result).toBe('unverified');
 expect(checkMaterials(good,frozen,pinned,measurements.map(({durationMs,...rest})=>rest)).result).toBe('unverified');
});
it('optional categories and upload-only fields',()=>{
 const empty=render();
 expect(checkMaterials({input_images:[]},empty,[],[]).result).toBe('matched');
 expect(checkMaterials({input_audios:[{}]},empty,[],[]).result).toBe('conflict');
 expect(check({input_images:undefined,input_reference:[first,second]}).result).toBe('unverified');
});
it('video millisecond rounding and optional dimensions',()=>{
 expect([1.23449,1.2345,1.23451].map(durationMs)).toEqual([1234,1235,1235]);
 for(const patch of [{duration_ms:1234},{width:7},{height:5},{bytes:23}])
   expect(check({input_videos:[{...video,...patch}]}).result).toBe('conflict');
 expect(check({input_videos:[{...video,duration_ms:null}]}).result).toBe('unverified');
});

it.each([{generation_id:'other'},{accepted:false},{type:'image'},{error:'失败'}])('checks parallel fields on completed Yingman queries %#',async patch=>{
  const {client,request}=operation();
  const send=vi.spyOn(globalThis,'fetch').mockResolvedValue(Response.json({id:'id',model:YM,status:'completed',...patch}));
  try{await expect(client.query('id',YM,false,request)).rejects.toMatchObject({code:'SEED_CONTRACT'});}
  finally{send.mockRestore();}
});
it('retains Canceled and Cancelled on a matching order',async()=>{
  const {client,request}=operation(),send=vi.spyOn(globalThis,'fetch');
  try{
    for(const status of ['cancelled','canceled']){
      send.mockResolvedValueOnce(Response.json({id:'id',model:YM,status,error:{message:'平台取消'}}));
      expect(await client.query('id',YM,false,request)).toMatchObject({status:'cancelled',reason:'平台取消'});
    }
  }finally{send.mockRestore();}
});
