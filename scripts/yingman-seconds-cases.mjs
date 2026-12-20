// Run by yingman-smoke.mjs. Every send/collect invocation is a fresh process.
// The receiver inspects the original multipart body and correlates the intent on disk.
import assert from 'node:assert/strict';
import {syntheticThread} from './seedance-turn-fixture.mjs';
import * as fs from 'node:fs/promises';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {YM,YM_LEGACY,YM_SECONDS as S} from '../dist/seedance/request.js';
import {batchAttempt,batchAuthorized,initial,prepare,readPlan,receipt,save,seedPath,seedOperation} from '../dist/seedance/store.js';
import {YingmanClient} from '../dist/yingman/client.js';
import {loadStory} from '../dist/core/project.js';
import {workflowFixture,png} from './image-workflow-fixture.mjs';
import {skillDecision} from './seedance-skill.mjs';

const old='$ym2.5sd720p9:16',sec=old+':s';
const read=async file=>JSON.parse(await fs.readFile(file,'utf8'));
const json=(path,obj)=>fs.writeFile(path,JSON.stringify(obj,null,2));
const command='生成第16集第1段视频',get='取回第16集第1段';
const summary=({model,billing,episodeId,segmentId,operationId,taskId,status,submission,issue,version,output})=>
  ({model,billing,episodeId,segmentId,operationId,taskId,status,submission,issue,version,output});

export default async function seconds(t){
 const {test,fixture,choose,episode,say,child,cli,flags,attempts,calls,row,clips,hash,work,more,finishTask,crashAt}=t;
 const events=()=>calls.filter(q=>q.scenario===t.c.name);
 const send=(f,msg=command,extra={},env={})=>say(f,sec+' '+msg,'generate',{entry:'ym2s',...extra},env);
 const collect=(f,msg=get)=>say(f,msg,'collect');
 const makeDraft=async(f,episodeId,rows,suffix='')=>{
   let text='';
   const segments=rows.map(({id,duration=5,assets=[],sourceSegment,short=duration<5,prompt})=>{
     const start=text.length;text+=prompt??(episodeId+'/'+id+' '+suffix+' 甲：“请打开参考图1。”\n');
     return {id,start,end:text.length,duration,seedance:{assets,sourceSegment,...(short?{yingmanSeconds:true}:{})}};
   });
   const source=join(f.root,episodeId+suffix+'.txt'),file=source+'.json';
   await fs.writeFile(source,text);await json(file,{episodeId,kind:'video-prompts',source,segments});
   return child(['import','--root',f.root,'--draft',file,...(suffix?['--replace']:[])]);
 };
 await test('seconds-A-selection',0,async()=>{
   const f=await fixture(),b=await fixture(0,5,false,'-other');await choose(f);await choose(b);
   const picks=[];
   for(const [entry,token,model] of [['ym2',old,YM],['ym2',sec,S],['ym2s',sec,S]]){
     const pick=await say(f,token,'select',{entry});
     assert.equal(pick.status,'model_selected');assert.equal(pick.model,model);picks.push(pick);
   }
   const prior=picks.at(-1).prior;assert.equal(prior.projectId,(await loadStory(f.root)).projectId);
   const blocked=[
     [sec+' 生成视频'],[sec+' 生成第99集'],[sec+' 生成第16集第3段'],[sec+' 生成第16集第1段多少钱？'],
     [sec+' '+old+' '+command],['“'+sec+' '+command+'”'],['讨论 '+sec+' '+command],
     ['附件排期\n'+sec+' '+command],['示例：'+sec+' '+command],['$ym2.5sd720p9:16:S '+command],
     [old+'：s '+command],[sec+'s '+command],[sec+'. '+command],[old+': '+command],[sec+' '+command,{selectedInUI:true}],
     [old+' '+command,{selectedInUI:true,entry:'ym2s'}],[command,{prior:{...prior,projectId:randomUUID()}}],
     [command,{prior:{root:f.root,message:sec}}],[command,{entry:'ym2s'}],[sec+' 查状态',{},'status']
   ];
   for(const [message,extra={},intent='generate'] of blocked)
     assert.equal((await say(f,message,intent,extra)).status,'no_submission',message);
   assert.equal((await say(b,command,'generate',{prior})).status,'no_submission');
   for(const [entry,model] of [['ym2',YM],['ym2s',S]]){
     const preview=await say(f,'预览第16集第1段','prepare',{entry,selectedInUI:true});
     assert.equal(row(preview).model,model);
   }
   assert.equal((await say(f,'预览第16集第1段','prepare')).model,YM);
   assert.equal(events().length,0);
   t.c.details={picks,blocked:blocked.map(([message])=>message),crossStory:'blocked',network:0};
 });

 await test('seconds-B-S080',1,async()=>{
   const parent=await fs.mkdtemp(join(work,'S080-'));
   const f=await workflowFixture(parent,1,3,'宠你就好（离线样例）');
   t.c.roots.add(f.root);t.c.testColors=true;
   const pick=await choose(f);
   const entry=f.batch.entries[0],episodeId='ep-17',sourceSegment={id:'S080',ordinal:5,part:'临时制作分部'};
   const [draft,request,recipe]=await Promise.all([entry.draftPath,entry.requestPath,entry.recipePath].map(x=>read(join(f.root,x))));
   for(const obj of [draft,request,recipe,entry])obj.episodeId=episodeId;
   const dir='.metasocli/drafts/ep-17';await fs.mkdir(join(f.root,dir),{recursive:true});
   f.batch.scope.episodes=[episodeId];
   const ids=['asset-2','asset-0','asset-1'];
   const original='图序：参考图1、参考图2、参考图3\r\n窗外雨停，镜头慢慢移向书桌。\n甲：“请打开参考图1。”\r\n乙：“好，我看到了。”';
   const expected=original.replace('参考图1、参考图2、参考图3','@图片1、@图片2、@图片3');
   draft.source=dir+'/原稿.txt';let raw='',offset=0;
   draft.segments=[5,4.9,6,7,5.6].map((duration,i)=>{
     const start=offset,line=i===4?original:'第17集第'+(i+1)+'段，临时测试。\r\n';
     raw+=line;offset+=line.replaceAll('\r','').length;
     return {id:'s0'+(i+1),duration,start,end:offset,
       references:i!==4?[]:ids.map(assetId=>({role:'reference_image',assetId})),
       seedance:{assets:[],ratio:'9:16',...(duration<5?{yingmanSeconds:true}:{}),...(i===4?{sourceSegment,requireAudio:true}:{})}};
   });
   await fs.writeFile(join(f.root,draft.source),raw);
   for(const asset of request.assets)asset.requiredBySegments=['s05'];
   for(const [name,data] of Object.entries({draft,request,recipe})){
     entry[name+'Path']=dir+'/'+name+'.json';await json(join(f.root,entry[name+'Path']),data);
   }
   await json(f.batchPath,f.batch);
   const prep=await child(['images','prepare','--root',f.root,'--batch',f.batchPath]);
   assert.ok(prep.planId,JSON.stringify(prep));
   const generated=await say(f,'生成这部故事需要的全部资产图','assets',{preparation:prep.preparationId},{METASOCLI_IMAGE_API_KEY:'fixture-image-key'});
   assert.ok(!generated.error,JSON.stringify(generated));
   const images=await child(['images','collect','--root',f.root,'--preparation',prep.preparationId]);
   assert.equal(images.complete,true,JSON.stringify(images));
   const afterImages=await read(join(f.root,'.metasocli','image-runs',prep.planId+'-video-check.json'));
   assert.ok(afterImages.ok&&afterImages.segments.every(s=>s.provider==='yingman'));
   assert.equal(afterImages.segments.find(s=>s.segmentId==='s05').promptHash,hash(expected));
   const review=await child(['yingman','checklist','--root',f.root,'--episode',episodeId]);
   assert.deepEqual(review.segments[1].eligibleModels,[S]);
   const checked=review.segments[4];assert.equal(checked.status,'ready');assert.deepEqual(checked.sourceSegment,sourceSegment);
   assert.deepEqual(checked.assets.map(a=>a.assetId),ids);
   const digests=await Promise.all(checked.assets.map(async a=>hash(await fs.readFile(join(f.root,a.path)))));
   assert.equal(new Set(digests).size,3);
   const turn=syntheticThread();
   const selected=await say(f,sec,'select',{entry:'ym2s'},turn(sec));assert.equal(selected.message,'已选 720p 竖屏按秒');
   const opts={prior:selected.prior};
   const preview=await say(f,'预览第17集第5段视频','prepare',opts,turn('预览第17集第5段视频')),segment=row(preview);
   assert.deepEqual([segment.episodeId,segment.segmentId,segment.targetDuration,segment.duration,segment.sourceSegment],
     ['ep-17','s05',5.6,6,sourceSegment]);
   assert.equal(segment.request.prompt,expected);assert.equal(attempts().length,0);
   assert.equal((await say(f,'生成第17集第5段视频','generate',opts,turn('生成第17集第5段视频'))).status,'no_submission');
   const next=await say(f,sec,'select',{entry:'ym2s'},turn(sec));
   const submit=await say(f,'生成第17集第5段视频','generate',{prior:next.prior},turn('生成第17集第5段视频')),sent=row(submit);
   assert.equal(submit.accepted,1,JSON.stringify(sent.issue));assert.equal(submit.batchId,preview.batchId);
   assert.equal(sent.billing,'per_second');assert.deepEqual(sent.counts,{image:3,audio:0,video:0});
   const [wire]=attempts();assert.equal(attempts().length,1);
   assert.deepEqual(wire.fields,{model:S,prompt:expected,seconds:'6',size:'720x1280'});
   assert.deepEqual(wire.files.map(a=>[a.field,a.ordinal,a.type,a.sha256]),digests.map((d,i)=>['input_reference',i+1,'image/png',d]));
   assert.deepEqual([wire.operationId,wire.validTaskId,wire.episodeId,wire.segmentId],[sent.operationId,sent.taskId,episodeId,'s05']);
   assert.equal(events().filter(x=>x.method==='GET').length,0);
   const state=await seedOperation(f.root,sent.operationId),receipt=await read(await seedPath(f.root,'accepted/'+sent.operationId+'.json'));
   const local=await child(['status','--root',f.root,'--operation',sent.operationId]);
   assert.equal(local.model,S);assert.equal(local.billing,'per_second');assert.equal(local.targetDuration,5.6);
   assert.equal(state.model,S);assert.equal(receipt.model,S);assert.equal(receipt.identity.taskId,sent.taskId);
   assert.equal((await readPlan(f.root,state.planId)).model,S);
   const received=row(await collect(f,'取回第17集第5段')),mp4=received.output;
   assert.equal(received.model,S);assert.equal(received.taskId,sent.taskId);
   assert.equal(mp4.path,'outputs/ep-17/s05-'+sent.operationId+'.mp4');
   assert.equal(mp4.sha256,hash(clips[6]));assert.equal(hash(await fs.readFile(mp4.absolutePath)),mp4.sha256);
   const before=calls.length,repeat=row(await collect(f,'取回第17集第5段'));
   assert.deepEqual(repeat.output,mp4);assert.equal(calls.length,before);
   t.c.output=mp4.absolutePath;t.c.details={story:f.root,pick,preparationId:prep.preparationId,afterImages,selected,original,checked,preview:segment,
     submit:summary(sent),receiver:wire,received:summary(received),imagePosts:events().filter(q=>q.path==='/v1/images/generations').length,
     videoPosts:{prepare:0,preview:0,submit:1,collect:0,repeat:0},repeatNetwork:0};
   await json(join(work,'S080.json'),t.c.details);
 });

 await test('seconds-B-boundaries',6,async()=>{
   const f=await fixture();await choose(f);
   const target=[4,4.9,5.6,29.9,30],durations=[4,5,6,30,30];
   const imported=await makeDraft(f,'ep-17',target.map((duration,i)=>({id:'s0'+(i+1),duration})));
   assert.ok(!imported.error,JSON.stringify(imported));
   const invalid=[];
   for(const [duration,short] of [[3.9,true],[30.1,true],[4.9,false]]){
     const reply=await makeDraft(f,'ep-18',[{id:'s01',duration,short}]);
     assert.ok(reply.error,JSON.stringify(reply));invalid.push({duration,short,error:reply.error});
     assert.equal((await send(f,'生成第18集第1段视频')).status,'no_submission');
   }
   const denied=await say(f,old+' 生成第17集第1、2段视频','generate');
   assert.deepEqual(denied.segments.map(s=>s.issue.code),['YINGMAN_SECONDS','YINGMAN_SECONDS']);
   const ycy=await cli(['video','run','--root',f.root,'--model','seedance-2.5-i30-a10-v10-noface-v2-720p','--episodes','ep-17']);
   assert.deepEqual(ycy.segments.slice(0,2).map(s=>s.issue.code),['SEED_SECONDS','SEED_SECONDS']);
   assert.equal(events().length,0);
   assert.equal((await say(f,old+' 生成第17集第3段视频','generate')).accepted,1);
   const actual=await send(f,'生成第17集的视频');
   assert.equal(actual.accepted,5,JSON.stringify(actual.segments.map(summary)));
   assert.deepEqual(actual.segments.map(s=>s.targetDuration),target);
   assert.deepEqual(attempts().map(x=>x.fields.model),[YM,S,S,S,S,S]);
   assert.deepEqual(attempts().slice(1).map(x=>Number(x.fields.seconds)),durations);
   t.c.details={invalid,oldRefused:denied.segments.map(summary),mixedOld:attempts()[0].fields,
     targets:actual.segments.map((s,i)=>({segmentId:s.segmentId,target:s.targetDuration,sent:attempts()[i+1].fields.seconds}))};
 });
 await test('seconds-B-existing-source-id',1,async()=>{
   const f=await fixture();await choose(f);
   const sourceSegment={id:'S080',ordinal:5};
   await makeDraft(f,'ep-17',[{id:'s080',sourceSegment,duration:5.6}]);
   const named=row(await send(f,'生成第17集第5段视频',{entry:'ym2'}));
   assert.equal(named.segmentId,'s080');assert.equal(named.model,S);
   assert.equal(row(await collect(f,'取回第17集第5段')).taskId,named.taskId);
   assert.equal(row(await collect(f,'取回ep-17/s080')).taskId,named.taskId);
   await makeDraft(f,'ep-18',[{id:'s080',sourceSegment},{id:'s05'}]);
   await makeDraft(f,'ep-19',[{id:'s080'}]);
   for(const ep of [18,19])assert.equal((await send(f,'生成第'+ep+'集第5段视频')).status,'no_submission');
   t.c.details={named:summary(named),ambiguousPosts:0,unmappedPosts:0};
 });
 await test('seconds-C-full-multipart',1,async()=>{
   const f=await fixture(30,5,true);await choose(f);
   const review=await cli(['yingman','checklist','--root',f.root,'--episode','ep-16','--segments','s01']);
   assert.equal(row(review).status,'ready');assert.deepEqual(row(review).eligibleModels,[S]);
   assert.match(row(review).perRequestIssue,/reference_image.*reference_audio.*reference_video/u);
   const blocked=row(await say(f,old+' '+command,'generate'));
   assert.equal(blocked.issue.code,'SEED_ASSETS');assert.equal(events().length,0);
   const sent=row(await send(f));assert.equal(sent.submission,'已受理',JSON.stringify(sent.issue));
   const wire=attempts()[0];
   assert.deepEqual(wire.fields,{model:S,prompt:f.prompt,seconds:'5',size:'720x1280'});
   assert.deepEqual(sent.counts,{image:30,audio:10,video:10});
   const ordinal={};
   assert.deepEqual(wire.files.map(a=>[a.field,a.ordinal,a.type,a.sha256]),f.assets.map(a=>{
     const key=a.role==='reference_image'?'input_reference':a.role.replace('reference_','input_');
     return [key,ordinal[key]=(ordinal[key]??0)+1,a.mime,a.sha256];
   }));
   assert.equal(row(await collect(f)).output.sha256,hash(clips[5]));
   t.c.details={counts:sent.counts,originalMatching:true,hashes:wire.files.map(x=>x.sha256),bytes:wire.bytes};
 });
 await test('seconds-C-invalid',0,async()=>{
   const f=await fixture(1);await choose(f);
   const invalid=[];
   for(const [role,n,mime] of [['reference_image',31,'image/png'],['reference_audio',11,'audio/wav'],['reference_video',11,'video/mp4']]){
     const assets=Array.from({length:n},(_,i)=>({...f.assets[0],path:'file'+i,role,mime}));
     const bad=await makeDraft(f,'ep-17',[{id:'s01',assets}]);
     assert.ok(bad.error,JSON.stringify(bad));assert.ok(JSON.stringify(bad.error).includes(role));
     invalid.push({role,n,error:bad.error});
   }
   const path=join(f.root,f.assets[0].path);
   await fs.writeFile(path,png(73));const changed=row(await send(f));
   assert.equal(changed.issue.code,'ASSET_CHANGED');
   await fs.unlink(path);const missing=row(await send(f));assert.equal(missing.issue.code,'MISSING_ASSET');
   const files=[],large=Buffer.alloc(64_000_000);
   try{
     for(const [path,role,mime,bytes] of [['large.png','reference_image','image/png',png(5)],['large.mp4','reference_video','video/mp4',clips[5]]]){
       large.fill(0);bytes.copy(large);await fs.writeFile(join(f.root,path),large);files.push({path,role,mime,sha256:hash(large)});
     }
     await makeDraft(f,'ep-17',[{id:'s01',assets:files,prompt:'@图1'}]);
     const size=row(await send(f,'生成第17集第1段'));
     assert.equal(size.issue.code,'YINGMAN_SIZE');assert.equal(events().length,0);
     t.c.details={invalid,missing:missing.issue,changed:changed.issue,size:size.issue};
   }finally{for(const a of files)await fs.unlink(join(f.root,a.path));}
 });

 await test('seconds-D-404-and-routing',2,async()=>{
   const f=await fixture();await choose(f);
   t.c.onPost=({fields,id})=>fields.model===YM?
     {http:404,body:{error:{code:'model_not_found',message:'旧型号不可用'}}}:{body:{id,model:S}};
   const bare=await child(['video','run','--provider','yingman','--root',f.root,'--selection',f.path]);
   assert.equal(bare.model,YM);
   const rejected=row(await say(f,old+' '+command,'generate'));
   assert.equal(rejected.submission,'拒收');assert.match(rejected.issue.message,/404/u);
   assert.equal(attempts().length,1);assert.equal(attempts()[0].fields.model,YM);
   const explicit=await send(f),accepted=row(explicit);
   assert.equal(accepted.model,S);assert.equal(explicit.accepted,1);
   assert.deepEqual(events().map(e=>e.method),['POST','POST']);
   const mismatch=await child([...flags(f),'--batch',explicit.batchId,'--expect-scope',explicit.scopeHash,'--confirm','--submit-only']);
   assert.equal(mismatch.error.code,'VIDEO_SCOPE_CHANGED');
   for(const params of [['--model',S],['--provider','yingman','--model','seedance-2.5-face-full-5s-720p']]){
     const denied=await child(['video','run','--root',f.root,'--selection',f.path,...params,'--confirm']);
     assert.equal(denied.error.code,'CLI_ARGUMENT');
   }
   const original=row(await collect(f));assert.equal(original.taskId,accepted.taskId);assert.equal(original.output.sha256,hash(clips[5]));
   t.c.details={rejected:summary(rejected),explicit:summary(accepted),mismatch:mismatch.error,prechecks:0};
 });

 await test('max-mixed-limits',1,async()=>{
   const f=await fixture(21);await choose(f);
   const out=await say(f,'生成第16集视频','generate');
   assert.equal(out.accepted,1);assert.equal(out.segments[0].issue.code,'SEED_ASSETS');
   assert.match(out.segments[0].issue.message,/21.*20/u);
   assert.equal(out.segments[1].submission,'已受理');
   assert.deepEqual(attempts().map(o=>[o.segmentId,o.fields.model]),[['s02','seedance-2.5-max']]);
 });
 const before=process.env.METASOCLI_TEST_PRE_SECONDS_CLI;
 await test('seconds-D-upgrade',before?2:0,async()=>{
   const f=await fixture(1);await choose(f);
   let downloaded,pending;
   if(before){
     const args=flags(f).map(x=>x===YM?YM_LEGACY:x);
     downloaded=row(await child([...args,'--selection',f.path,'--confirm'],before));
     const prior=await child([...args,'--episodes','ep-16'],before);
     const batch=await child([...args,'--batch',prior.batchId,'--expect-scope',prior.scopeHash,'--confirm','--submit-only'],before);
     pending=batch.segments[1];
   }else{
     // Populate authentic old plan/receipt shapes without enabling retired POSTs.
     const plan=await prepare(f.root,YM_LEGACY,1,{episodes:['ep-16']});
     const client=await YingmanClient.configured();
     for(const item of plan.items){
       const job={...initial(plan,item),credentialRef:client.credentialRef,status:'submitting'};
       await save(f.root,job);await batchAttempt(f.root,plan,item,job);
       const id='legacy_'+item.segmentId;
       await receipt(f.root,job,id,{status:'queued',rawStatus:'queued'},'create');
       t.c.history={id,materials:{},fields:{model:YM_LEGACY,prompt:item.request.prompt,size:'720x1280',seconds:'5'}};
       if(item.segmentId==='s01')downloaded=row(await collect(f));
       else pending=job;
     }
   }
   assert.ok(downloaded.output);
   assert.ok(pending.taskId);assert.ok(!pending.output);
   const originals=[];
   for(const op of [downloaded,pending]){
     const state=await seedOperation(f.root,op.operationId);
     const file=await seedPath(f.root,'accepted/'+state.operationId+'.json');
     const acceptance=await read(file);
     // The earliest receipts omitted model, later special1 receipts included it.
     if(op===downloaded&&acceptance.model){delete acceptance.model;await json(file,acceptance);}
     assert.equal(acceptance.model??YM_LEGACY,'seedance-2.5-special1');
     const plan=await readPlan(f.root,state.planId);assert.equal(plan.model,YM_LEGACY);
     assert.equal(plan.scopeHash,state.planHash);
     originals.push({file,hash:hash(await fs.readFile(file)),scopeHash:plan.scopeHash});
   }
   const mark=calls.length;
   const duplicate=row(await say(f,'生成第16集第2段','generate'));
   assert.equal(duplicate.issue.code,'OUTSTANDING_ORDER');
   const pick=await say(f,sec,'select');
   const existing=row(await say(f,get,'collect',{prior:pick.prior}));
   assert.equal(calls.length,mark);assert.equal(existing.output.sha256,downloaded.output.sha256);
   const restored=row(await collect(f,'取回第16集第2段'));
   assert.equal(restored.model,YM_LEGACY);assert.equal(restored.taskId,pending.taskId);assert.equal(restored.output.sha256,hash(clips[5]));
   assert.deepEqual(calls.slice(mark).map(q=>q.path),['/v1/videos/'+pending.taskId,'/v1/videos/'+pending.taskId+'/content']);
   for(const original of originals)assert.equal(hash(await fs.readFile(original.file)),original.hash);
   t.c.details={before:before??'legacy envelope fixture',originals,local:summary(existing),restored:summary(restored),recoveryPosts:0};
 });
 await test('max-retired-no-dispatch',0,async()=>{
   const f=await fixture();await choose(f);
   const plan=await prepare(f.root,YM_LEGACY,1,{episodes:['ep-16']});
   await batchAuthorized(f.root,plan,true);
   const legacyFlags=flags(f).map(x=>x===YM?YM_LEGACY:x);
   const explicit=await child([...legacyFlags,'--episodes','ep-16','--confirm']);
   assert.equal(explicit.error.code,'YINGMAN_LEGACY_SCOPE');
   const continued=await child([...legacyFlags,'--batch',plan.batchId,'--expect-scope',plan.scopeHash,'--confirm','--submit-only','--continue-submission']);
   assert.equal(continued.error.code,'YINGMAN_LEGACY_SCOPE');
   const moreResult=await say(f,more,'continue');
   assert.equal(moreResult.batches.length,0);assert.equal(moreResult.held.length,2);
   assert.ok(moreResult.held.every(row=>row.reason.includes('旧型号')));
   assert.equal(events().length,0);
 });
 await test('seconds-D-mixed-and-reverse',6,async()=>{
   const f=await fixture();await choose(f);
   await makeDraft(f,'ep-17',[1,2,3,4,5].map(n=>({id:'s0'+n,duration:n===5?5.6:5})));
   t.c.status='in_progress';
   const first=await say(f,old+' 生成第17集第1至4段视频','generate');
   assert.equal(first.accepted,4,JSON.stringify(first).slice(0,180));
   const fifth=row(await send(f,'生成第17集第5段视频'));
   const other=row(await send(f));assert.ok(other.taskId);
   const sent=[...first.segments,fifth,other];
   assert.deepEqual(attempts().map(o=>o.fields.model),[YM,YM,YM,YM,S,S]);
   const completed=[];
   for(const op of [...sent].reverse())completed.push(await finishTask(op.taskId,op===fifth?'6':op===other?'silent':'5'));
   const mark=calls.length;
   const only=await collect(f,'取回第17集');
   assert.deepEqual(only.segments.map(s=>s.model),[YM,YM,YM,YM,S]);
   assert.deepEqual(only.segments.map(s=>s.taskId),sent.slice(0,5).map(s=>s.taskId));
   for(const s of only.segments){
     assert.equal(s.output.path,'outputs/ep-17/'+s.segmentId+'-'+s.operationId+'.mp4');
     assert.equal(s.output.sha256,hash(clips[s===only.segments[4]?6:5]));
   }
   assert.equal(calls.slice(mark).filter(q=>q.taskId===other.taskId).length,0);
   const last=row(await collect(f));assert.equal(last.taskId,other.taskId);assert.equal(last.output.sha256,hash(clips.silent));
   assert.equal(last.output.path,'outputs/ep-16/s01-'+other.operationId+'.mp4');
   t.c.details={completed,episode17:only.segments.map(summary),episode16:summary(last),otherRequestsDuring17:0,collectionPosts:0};
 });

 await test('seconds-D-versions',3,async()=>{
   const f=await fixture();await choose(f);t.c.status='in_progress';
   const v1=row(await say(f,command,'generate')),batch=await send(f),v2=row(batch);
   assert.ok(v1.taskId&&v2.taskId);assert.notEqual(v1.taskId,v2.taskId);
   await finishTask(v2.taskId,'silent');await finishTask(v1.taskId,'5');
   const newest=await collect(f),second=row(newest);
   assert.equal(second.taskId,v2.taskId);assert.equal(second.version,2);assert.equal(second.output.sha256,hash(clips.silent));
   assert.equal(newest.reminders[0].taskId,v1.taskId);
   assert.equal(events().filter(e=>e.taskId===v1.taskId).length,0);
   const retryArgs=['video','run','--provider','yingman','--root',f.root,'--batch',batch.batchId,
     '--expect-scope',batch.scopeHash,'--confirm','--submit-only','--retry-of',v2.operationId];
   const v3=row(await child(retryArgs));assert.equal(v3.model,S);assert.equal(v3.retryOf,v2.operationId);
   assert.equal(row(await child(retryArgs)).operationId,v3.operationId);
   await finishTask(v3.taskId,'6');
   const third=row(await collect(f));assert.equal(third.version,3);assert.equal(third.taskId,v3.taskId);assert.equal(third.output.sha256,hash(clips[6]));
   const mark=calls.length;
   const again=row(await collect(f,get+'的第二版'));assert.equal(calls.length,mark);
   assert.equal(again.operationId,v2.operationId);assert.deepEqual(again.output,second.output);
   const first=row(await collect(f,newest.reminders[0].command));assert.equal(first.taskId,v1.taskId);
   assert.equal(first.output.sha256,hash(clips[5]));assert.equal(first.version,1);
   t.c.details={v1:summary(first),v2:summary(second),v3:summary(third),reminder:newest.reminders[0],namedSecond:summary(again),repeatRequests:0};
 });

 for(const mode of ['refused','lost','pause'])await test('seconds-E-'+mode,3,async()=>{
   const f=await fixture();await choose(f);await episode(f,'ep-17',['s01','s02','s03']);
   const rejection={error:{scope:'account',message:'整个账号已暂停提交，请稍后再试。本次请求未受理。'}};
   t.c.onPost=({fields})=>!fields.prompt.includes('s02')?{}:
     mode==='lost'?{lost:true,accepted:true}:mode==='pause'?{http:429,body:rejection}:
     {http:422,body:{error:{message:'素材被拒收，本次未受理'}}};
   const initial=await send(f,'生成第17集视频');
   const before=attempts().map(o=>o.segmentId);
   assert.deepEqual(initial.segments.map(s=>s.submission),['已受理',mode==='lost'?'受理待查':'拒收',mode==='pause'?'未提交':'已受理']);
   assert.deepEqual(before,mode==='pause'?['s01','s02']:['s01','s02','s03']);
   const pick=await say(f,old,'select'),resumed=await say(f,more,'continue',{prior:pick.prior});
   if(mode==='pause'){
     assert.equal(resumed.model,S);assert.equal(resumed.batchId,initial.batchId);assert.equal(resumed.accepted,1);assert.equal(resumed.reused,1);
     assert.equal(resumed.segments[1].operationId,initial.segments[1].operationId);
   }
   if(mode==='lost'){
     assert.ok(!initial.segments[1].taskId);
     assert.equal(row(await collect(f,'取回第17集第2段')).status,'submit_unknown');
     await send(f,'生成第17集视频');
   }
   await say(f,more,'continue');
   assert.deepEqual(attempts().map(o=>o.segmentId),['s01','s02','s03']);
   assert.deepEqual(attempts().map(o=>o.fields.model),[S,S,S]);
   assert.equal(events().filter(e=>e.method==='GET').length,0);
   t.c.details={before,additional:attempts().slice(before.length).map(o=>o.segmentId),initial:initial.segments.map(summary),
     resumed:resumed.segments?.map(summary),repeatCreates:0};
 });
 await test('seconds-E-shared-account',2,async()=>{
   const f=await fixture(),g=await fixture(0,5,false,'-new');await choose(f);await choose(g);
   let arrived,release;const first=new Promise(ok=>{arrived=ok;}),gate=new Promise(ok=>{release=ok;});
   t.c.onPost=async({fields})=>{if(fields.model===YM){arrived();await gate;}};
   const pending=say(f,command,'generate');
   let blocked;
   try{
     await Promise.race([first,pending.then(()=>assert.fail('first POST did not reach the receiver'))]);
     const decision=await skillDecision({entry:'ym2s',message:sec+' '+command,root:g.root,intent:'generate'});
     blocked=await child([...decision.args,'--capacity-wait-ms','0']);assert.equal(blocked.accepted,0);assert.equal(events().length,1);
   }finally{release();}
   const original=row(await pending);assert.ok(original.taskId);
   const resumed=await say(g,old+' '+more,'continue');
   assert.equal(resumed.accepted,1);assert.equal(resumed.model,S);
   assert.equal(resumed.batchId,blocked.batchId);assert.deepEqual(attempts().map(o=>o.fields.model),[YM,S]);
   assert.equal(events().length,2);
   t.c.details={first:summary(original),duringPost:blocked.accepted,resumed:summary(row(resumed))};
 });
 await test('seconds-E-receipt-crash',1,async()=>{
   const f=await fixture(1);await choose(f);
   await assert.rejects(send(f,command,{},await crashAt('seedance/store','await writeJson(link, job.operationId);')),{code:83});
   const first=attempts()[0],op=await seedOperation(f.root,first.operationId);
   assert.equal(op.status,'submitting');assert.ok(!op.taskId);assert.equal(op.model,S);
   const saved=await read(await seedPath(f.root,'accepted/'+op.operationId+'.json'));
   assert.equal(saved.model,S);assert.equal(saved.identity.taskId,first.validTaskId);
   const recovered=row(await collect(f));
   assert.equal(recovered.taskId,first.validTaskId);assert.equal(recovered.output.sha256,hash(clips[5]));
   await say(f,old+' '+more,'continue');
   t.c.details={before:op.status,saved,recovered:summary(recovered),recoveryPosts:0};
 });
 await test('seconds-E-query-and-download',1,async()=>{
   const f=await fixture(1);await choose(f);
   const sent=row(await send(f));const blocked=[];
   for(const echo of [{model:YM},{id:'wrong_id'},{prompt:'这不是本段的原文。'}]){
     t.c.echo=echo;
     const held=row(await collect(f));
     assert.ok(!held.output);assert.equal(held.issue.code,'SEED_CONTRACT');blocked.push(summary(held));
   }
   assert.equal(events().filter(e=>e.path.endsWith('/content')).length,0);
   t.c.echo={};t.c.cut=true;
   const cut=row(await collect(f));assert.ok(!cut.output);assert.equal(cut.taskId,sent.taskId);
   t.c.cut=false;
   const restored=row(await collect(f));assert.equal(restored.taskId,sent.taskId);
   assert.equal(restored.output.sha256,hash(clips[5]));
   const mark=calls.length;await collect(f);assert.equal(calls.length,mark);
   t.c.details={blocked,conflictDownloads:0,interrupted:summary(cut),restored:summary(restored),collectionPosts:0};
 });
 await test('seconds-E-create-conflicts',3,async()=>{
   const f=await fixture();await choose(f);await episode(f,'ep-17',['s01','s02','s03']);
   t.c.onPost=({id,fields})=>({body:fields.prompt.includes('s01')?{id,model:YM}:
     fields.prompt.includes('s02')?{id,model:S,prompt:'另一段原文'}:{id,model:S,video_id:'other_id'}});
   const submitted=await send(f,'生成第17集视频');
   assert.deepEqual(submitted.segments.map(s=>s.submission),['受理待查','受理待查','受理待查']);
   await say(f,more,'continue');await send(f,'生成第17集视频');
   const result=await collect(f,'取回第17集');
   assert.ok(result.segments.every(s=>!s.output&&!s.taskId));assert.equal(events().length,3);
   t.c.details={segments:submitted.segments.map(summary),retries:0,queries:0,downloads:0};
 });
}
