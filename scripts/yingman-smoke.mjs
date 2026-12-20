// Real authorization path. Only transport is redirected to the loopback receiver.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {execFileSync,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import * as fs from 'node:fs/promises';
import {runCli} from '../dist/cli/main.js';
import {syntheticThread,withSyntheticTurns} from './seedance-turn-fixture.mjs';
import {YM,YM_LEGACY,YM_SECONDS} from '../dist/seedance/request.js';
import {randomUUID} from 'node:crypto';
import {seedOperation,prepare,initial,save,receipt,seedPath,batchAttempt,readPlan} from '../dist/seedance/store.js';
import {YingmanClient} from '../dist/yingman/client.js';
import {canonicalSha256,sha256Hex as hash} from '../dist/storage/canonical.js';
import {initializeStory,importStory} from '../dist/core/project.js';
import {skillDecision} from './seedance-skill.mjs';
import {png, workflowFixture} from './image-workflow-fixture.mjs';
import {tmpdir} from 'node:os';

const base=resolve(process.argv[2]??'.work/ymBD');
delete process.env.CODEX_THREAD_ID;
await fs.mkdir(base,{recursive:true});
const work=await fs.mkdtemp(join(base,'http-')),key='fixture-only-local-secret';
const ff=process.env.METASOCLI_FFMPEG??'ffmpeg';
process.env.METASOCLI_YINGMAN_VIDEO_API_KEY=key;
process.env.METASO_RUNTIME_DIR=join(work,'runtime');
const clips={};
for(const [name,duration,sound,shape] of [['4',4,true],['5',5,true],['6',6,true],['29',29,true],['30',30,true],['silent',5,false],['wide',5,true,'1280x720'],['small',5,true,'360x640']]){
 const path=join(work,name+'.mp4');
 execFileSync(ff,['-nostdin','-v','error','-f','lavfi','-i','testsrc2=size='+(shape??'720x1280')+':rate=4',
  ...(sound?['-f','lavfi','-i','sine=frequency=220:sample_rate=16000','-c:a','aac']:[]),
  '-t',String(duration),'-c:v','libx264','-preset','ultrafast','-threads','2',path],{windowsHide:true});
 clips[name]=await fs.readFile(path);
}
const measured=join(work,'30.042.mp4');
execFileSync(ff,['-nostdin','-v','error','-filter_threads','1','-f','lavfi','-i','color=c=blue:s=720x1280:r=24:d=30.041',
 '-f','lavfi','-i','sine=duration=30:sample_rate=16000','-frames:v','721','-c:v','libx264','-preset','ultrafast','-threads','2','-c:a','aac',measured],{windowsHide:true});
clips.measured=await fs.readFile(measured);
clips.corrupt=Buffer.from('invalid');
clips.undecodable=Buffer.from(clips[5]);
const media=clips.undecodable.indexOf('mdat');assert.ok(media>4);
clips.undecodable.fill(0,media+4,media-4+clips.undecodable.readUInt32BE(media-4));
const wave=join(work,'sample.wav');
execFileSync(ff,['-nostdin','-v','error','-f','lavfi','-i','sine=duration=2',wave],{windowsHide:true});
const audio=await fs.readFile(wave);
let c,offset=0;
const orders=[],calls=[],report=[],errors=[],resumes=[],collections=[];
function recordResume(args,before){
 if(!['resume','download','attach-task','status'].includes(args[0])&&!(args[0]==='yingman'&&args[1]==='collect'))return;
 const posts=orders.length-before;
 resumes.push({scenario:c.name,command:args[0],operation:args[args.indexOf('--operation')+1],posts});
 assert.equal(posts,0);
}
const json=(res,data,status=200)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(data));};
async function receive(req,res){
 const path=req.url.split('?')[0];
 const call={event:calls.length+1,scenario:c.name,method:req.method,path};calls.push(call);
 if(path==='/cdn'){
   assert.ok(!req.headers.authorization);
   res.writeHead(200,{'content-type':'video/mp4'});res.end(clips[5]);return;
 }
 if(path==='/v1/images/generations'){
   assert.equal(req.headers.authorization,'Bearer fixture-image-key');
   const chunks=[];for await(const b of req)chunks.push(b);
   const body=JSON.parse(Buffer.concat(chunks));calls.at(-1).promptHash=hash(body.prompt);
   return json(res,{data:[{b64_json:png(c.testColors?80+Number(/完整人物 (\d+)/u.exec(body.prompt)?.[1]??7):77).toString('base64')}]});
 }
 assert.ok(req.headers.authorization==='Bearer '+key);
 if(path.startsWith('/v1/models')||path==='/v1/balance'){
   if(!c.diagnostic)return json(res,{error:'Unavailable'},503);
   if(path==='/v1/models/'+YM_SECONDS)return json(res,{id:YM_SECONDS,available:true});
   if(path==='/v1/models/'+YM)return json(res,{id:YM,available:true});
   if(path==='/v1/balance')return json(res,{available:'2000',frozen:900});
   return json(res,{},404);
 }
 if(req.method==='POST'){
   assert.equal(path,'/v1/videos');
   const buffers=[];for await(const buf of req)buffers.push(buf);
   const body=Buffer.concat(buffers);
   const form=await new Response(body,{headers:{'content-type':req.headers['content-type']}}).formData();
   const files=[],fields={},numbers={},materials={};
   for(const [field,v] of form){
    if(typeof v==='string'){fields[field]=v;continue;}
    const ordinal=numbers[field]=(numbers[field]??0)+1;
    const buf=Buffer.from(await v.arrayBuffer());
    files.push({field,ordinal,name:v.name,type:v.type,sha256:hash(buf)});
    // Independent receiver contract. Read PNG IHDR and the fixture MP4 mvhd.
    const meta={mime_type:v.type,bytes:buf.length};
    if(field==='input_reference'){
      assert.equal(buf.toString('ascii',12,16),'IHDR');
      (materials.input_images??=[]).push({...meta,width:buf.readUInt32BE(16),height:buf.readUInt32BE(20)});
    }else if(field==='input_audio'){
      assert.equal(buf.toString('ascii',8,12),'WAVE');
      (materials.input_audios??=[]).push(meta);
    }else{
      assert.equal(field,'input_video');
      const p=buf.indexOf('mvhd');assert.ok(p>0);assert.equal(buf[p+4],0);
      const duration_ms=Math.round(buf.readUInt32BE(p+20)*1000/buf.readUInt32BE(p+16));
      (materials.input_videos??=[]).push({...meta,duration_ms});
    }
   }
   assert.deepEqual(Object.keys(fields),['model','prompt','seconds','size']);
   if(c.name==='seconds-D-upgrade')assert.equal(fields.model,YM_LEGACY);
   else if(c.name.startsWith('seconds-'))assert.ok([YM,YM_SECONDS].includes(fields.model));
   else assert.equal(fields.model,YM);
   assert.equal(fields.size,'720x1280');
   const id='fixture_'+(orders.length+1);
   const reply=await c.onPost?.({fields,files,id})??{};
   const http=reply.http??c.http??200;
   const validTaskId=(reply.accepted??(http===200))?id:null;
   // Correlate the actual multipart on this socket with the intent already on disk.
   const intents=[];
   for(const root of c.roots){
     const dir=await seedPath(root,'operations');
     for(const filename of await fs.readdir(dir).catch(()=>[])){
       if(!filename.endsWith('.json'))continue;
       const job=await seedOperation(root,filename.slice(0,-5));
       if(job?.status!=='submitting'||job.taskId)continue;
       const plan=await readPlan(root,job.planId),item=plan.items.find(i=>i.requestHash===job.requestHash);
       if(job.model===fields.model&&item?.request?.prompt===fields.prompt&&JSON.stringify(item.request.assets.map(a=>a.sha256))===JSON.stringify(files.map(f=>f.sha256)))
         intents.push({root,episodeId:job.episodeId,segmentId:job.segmentId,operationId:job.operationId,sequence:job.generation?.sequence});
     }
   }
   const intent=intents.length===1?intents[0]:{};
   const captured={scenario:c.name,id,validTaskId,...intent,materials,fields,promptHash:hash(fields.prompt),files,bytes:body.length,http};
   orders.push(captured);
   Object.assign(call,{model:fields.model,http,validTaskId,...intent});
   if((c.name.startsWith('four-')||c.name.startsWith('seconds-'))&&reply.body)call.response=reply.body;
   if(c.lost||reply.lost){call.replyLost=true;res.destroy();return;}
   if(c.blockReply)return;
   if(reply.retryAfter)res.setHeader('Retry-After',reply.retryAfter);
   if(http!==200)return json(res,reply.body??{error:{message:({401:'认证失败',402:'积分不足',422:'素材被拒收',429:'并发超限'}[http]??'错误')+' '+key+' https://example.com/?privateToken=123',filename:'ref-1.png'}},http);
   const response=reply.body??{id,...c.createEcho};
   if(c.name.startsWith('receipt-prompt-')){
     call.response=response;
     captured.returnedTaskId=response.id??null;
   }
   return json(res,response);
 }
 const [,id,content]=/^\/v1\/videos\/(\w+)(\/content)?$/u.exec(path)??[];
 const order=orders.find(o=>o.validTaskId===id)??(c.history?.id===id?c.history:undefined);
 if(!order)return json(res,{error:{message:'Unknown task'}},404);
 Object.assign(call,{model:order.fields.model,taskId:id,operationId:order.operationId,episodeId:order.episodeId,segmentId:order.segmentId});
 if(content){
   if(c.redirect){res.writeHead(302,{location:'https://cdn.example.com/cdn?privateToken=123'});res.end();return;}
   if(c.expired)return json(res,{},403);
   const clip=clips[c.byTask?.[id]?.clip??c.clip??order.fields.seconds];
   res.writeHead(200,{'content-type':'video/mp4','content-length':clip.length});
   if(c.cut){res.write(clip.subarray(0,100));setTimeout(()=>res.destroy(),15);return;}
   call.sha256=hash(clip);res.end(clip);return;
 }
 if(c.queryHTTP){res.setHeader('Retry-After','1');return json(res,{},c.queryHTTP);}
 const status=c.byTask?.[id]?.states?.shift()??c.byTask?.[id]?.status??c.status??'completed';
 const echo={...(status==='completed'&&!c.omit?order.materials:{}),...c.echo,...c.byTask?.[id]?.echo};
 if(c.noDimensions&&echo.input_images)echo.input_images=echo.input_images.map(({width,height,...rest})=>rest);
 call.status=status;
 call.echo=JSON.parse(JSON.stringify(echo,(k,v)=>k==='url'?undefined:v));
 return json(res,{id,...order.fields,status,...echo});
}
const server=createServer((q,s)=>receive(q,s).catch(e=>{errors.push(String(e));s.destroy();}));
await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
const url='http://127.0.0.1:'+server.address().port;
function redirect(url){
 const net=globalThis.fetch;
 globalThis.fetch=(input,init)=>{
   const u=new URL(input);
   if(!['https://yingman.xlapis.com','https://cdn.example.com','https://api.yiciyuang.com'].includes(u.origin))throw Error('External request blocked');
   return net(url+u.pathname,{...init,redirect:'manual'});
 };
}
redirect(url);
const clock=Date.now;
Date.now=()=>clock()+offset;
const preload=join(work,'test-only.mjs');
await fs.writeFile(preload,'('+redirect+')('+JSON.stringify(url)+');');
const emptyInstall=join(work,'empty-install');
await fs.cp('dist',join(emptyInstall,'dist'),{recursive:true});
await fs.copyFile('package.json',join(emptyInstall,'package.json'));
const emptyCLI=join(emptyInstall,'dist/cli/main.js');
for(const pkg of ['zod','yaml','undici'])await fs.cp(join('node_modules',pkg),join(emptyInstall,'node_modules',pkg),{recursive:true});
async function child(args,script='dist/cli/main.js',extra={},cwd=process.cwd()){
 const before=orders.length;
 const env=withSyntheticTurns({...process.env,NODE_OPTIONS:'--import='+pathToFileURL(preload).href,...extra},extra.TEST_TURN_PAIR?extra:undefined);
 const {stdout,stderr,code}=await promisify(execFile)(process.execPath,[resolve(script),...args],{env,cwd,windowsHide:true,timeout:150000,maxBuffer:8*1024*1024}).catch(e=>{
   if(e.code===2||(e.code===1&&e.stdout?.trim().startsWith('{')&&JSON.parse(e.stdout).error))return e;throw e;
 });
 if(args[0]==='video'||script.endsWith('seedance-skill.mjs'))(c.commands??=[]).push({cwd,args,exitCode:code??0,progress:stderr.trim()});
 recordResume(args,before);return JSON.parse(stdout);
}
async function fixture(n=0,duration=5,extra=false,suffix='',parent=work){
 const root=join(parent,c.name+suffix);await initializeStory(root,c.name);c.roots.add(root);
 const assets=[];
 async function add(role,mime,data,ext){
   const path='file'+assets.length+'.'+ext;await fs.writeFile(join(root,path),data);
   assets.push({role,mime,path,sha256:hash(data),url:'https://unused.example.com/never-fetch'});
 }
 for(let i=1;i<=n;i++)await add('reference_image','image/png',png(i),'png');
 const pairs=extra===true?10:Number(extra);
 for(let i=1;i<=pairs;i++){
   const a=Buffer.from(audio);a[a.length-2]=i;await add('reference_audio','audio/wav',a,'wav');
   await add('reference_video','video/mp4',Buffer.concat([clips[5],Buffer.from([0,0,0,9,102,114,101,101,i])]),'mp4');
 }
 const header=n?'图序：'+Array.from({length:n},(_,i)=>'参考图'+(i+1)).join('、')+'\r\n':'';
 const prompt=header+c.name+'\n甲：“请打开参考图1。”\r\n乙：请打开参考图1。\n'+(extra?'@音频'+pairs+'\n'+'动作'.repeat(4000):'');
 const source=join(root,'script.txt');
 await fs.writeFile(source,prompt+'第二段');
 await importStory(root,{source,episodeId:'ep-16',kind:'video-prompts',segments:[
  {id:'s01',prompt,start:0,end:prompt.replaceAll('\r','').length,duration,seedance:{assets,requireAudio:true}},
  {id:'s02',prompt:'第二段',start:prompt.replaceAll('\r','').length,end:prompt.replaceAll('\r','').length+3,duration:5,seedance:{assets:[]}}
 ]});
 const path=join(root,'selection.json');
 await fs.writeFile(path,JSON.stringify({schemaVersion:1,episodes:[{episodeId:'ep-16',segmentIds:['s01']}]}));
 return {root,path,assets,prompt:header.replaceAll('参考图','@图片')+prompt.slice(header.length)};
}

async function cli(args){
 const before=orders.length;
 const {data}=await runCli(args);recordResume(args,before);
 const raw=JSON.stringify(data);assert.ok(!raw.includes(key)&&!raw.includes('privateToken'));
 return data;
}
const flags=f=>['video','run','--root',f.root,'--provider','yingman','--model',YM,'--poll-ms','0','--capacity-wait-ms','0'];
const run=(f,...opts)=>cli([...flags(f),'--selection',f.path,...opts]);
const create=(f,...opts)=>run(f,'--confirm',...opts);
const resume=(f,id,...opts)=>cli(['resume','--root',f.root,'--operation',id,'--poll-ms','0',...opts]);
const row=d=>{assert.equal(d.segments?.length,1,JSON.stringify(d).slice(0,200));return d.segments[0];};
const issue=d=>row(d).issue?.code;
function done(d){
 assert.equal(d.state,'complete',JSON.stringify(row(d).issue));
 const r=row(d);assert.equal(r.output.width,720);assert.equal(r.output.height,1280);
 assert.equal(r.output.path,'outputs/ep-16/s01-'+r.operationId+'.mp4');
 c.output=r.output.absolutePath;return r;
}
async function test(name,posts,fn){
 if(process.argv[3]&&!new RegExp(process.argv[3],'u').test(name))return;
 c={name,roots:new Set()};offset=0;process.env.METASO_RUNTIME_DIR=join(work,'runtime',name);
 const start=orders.length,begin=calls.length;
 let error;
 try{await fn();assert.equal(orders.length-start,posts);assert.deepEqual(errors,[]);}
 catch(e){error=String(e.stack).slice(0,900);process.exitCode=1;}
 const req=calls.slice(begin);
 report.push({name,pass:!error,posts:orders.length-start,queries:req.filter(r=>/^\/v1\/videos\/\w+$/u.test(r.path)).length,
 accepted:orders.slice(start).filter(o=>o.validTaskId).length,downloads:req.filter(r=>r.path.endsWith('/content')).length,output:c.output,details:c.details,commands:c.commands,error});
 console.log(name,error??'passed');
}
async function say(f,message,intent,extra={},env={}){
 const path=join(f.root,'packet-'+randomUUID()+'.json');
 await fs.writeFile(path,JSON.stringify({entry:'ym2',root:f.root,message,intent,...extra}));
 const start=calls.length,posts=orders.length;
 const result=await child([path],'scripts/seedance-skill.mjs',env,f.root);
 if(intent==='collect'){
   const requests=calls.slice(start);
   collections.push({scenario:c.name,message,posts:orders.length-posts,requests:requests.map(r=>r.path),
     delivered:result.segments?.filter(s=>s.output).map(s=>({taskId:s.taskId,version:s.version,sha256:s.output.sha256}))});
   assert.equal(orders.length-posts,0);
 }
 return result;
}
async function choose(f){
 const picked=await say(f,'$yingman2.5sd 请按这份提示词准备故事','prepare',{entry:'yingman2'});
 assert.equal(picked.status,'prepare_story');assert.ok(picked.projectId);
 return picked;
}
async function episode(f,id,ids=['s01'],suffix='',perSegment=[]){
 const file=join(f.root,id+suffix+'-script.txt');
 let text='';const segments=ids.map((segmentId,index)=>{
   const start=text.length;text+=id+'/'+segmentId+' '+suffix+' 甲：“请打开参考图1。”\n';
   return {id:segmentId,start,end:text.length,duration:5,seedance:{assets:perSegment[index]??[]}};
 });
 await fs.writeFile(file,text);await importStory(f.root,{source:file,episodeId:id,kind:'video-prompts',segments},!!suffix);
}
// The receiver records actual completion transitions independently of the client's GET order.
async function finishTask(taskId,clip){
 const order=orders.find(o=>o.validTaskId===taskId&&o.scenario===c.name);
 assert.ok(order);assert.equal(c.status,'in_progress');assert.ok(!order.completedAt);
 order.completedAt=new Date().toISOString();
 (c.byTask??={})[taskId]={clip,status:'completed',echo:{completed_at:order.completedAt}};
 await new Promise(resolve=>setTimeout(resolve,5));
 return {taskId,at:order.completedAt};
}
async function crashAt(module,point){
 const hook=join(work,randomUUID()+'.mjs');
 const inject=(module,point)=>({load(url,ctx,next){
   const result=next(url,ctx);if(!url.endsWith('/dist/'+module+'.js'))return result;
   const source=Buffer.from(result.source).toString();
   if(!source.includes(point))throw Error('Missing test checkpoint '+point);
   return {...result,source:source.replace(point,'process.exit(83); '+point)};
 }});
 await fs.writeFile(hook,"import {registerHooks} from 'node:module';registerHooks(("+inject+")("+JSON.stringify(module)+","+JSON.stringify(point)+"));");
 return {NODE_OPTIONS:'--import='+pathToFileURL(preload).href+' --import='+pathToFileURL(hook).href};
}
try{
 for(const [n,t] of [[0,5],[1,5],[2,30],[7,28.1],[20,30]])await test('files'+n,1,async()=>{
   const f=await fixture(n,t,n===20?5:0);
   const before=calls.length;
   const checklist=await cli(['yingman','checklist','--root',f.root,'--episode','ep-16','--segments','s01']);
   assert.equal(checklist.segments[0].status,'ready');
   assert.deepEqual(checklist.segments[0].eligibleModels,['seedance-2.5-max','guan-seedance-2.5']);
   const preview=await run(f);assert.equal(row(preview).request.targetDuration,t);
   assert.equal(preview.route,'auto');
   assert.equal(calls.length,before);
   let result;
   if(n===7){
     const packet={message:'生成第16集第1段',entry:'ym2',intent:'generate',root:f.root,selection:f.path,prior:{root:f.root,message:'$ym2.5sd720p9:16'}};
     const path=join(f.root,'packet.json');await fs.writeFile(path,JSON.stringify(packet));
     assert.equal((await child([path],'scripts/seedance-skill.mjs',{},f.root)).status,'no_submission');
     const turn=syntheticThread(),trigger=packet.prior.message;
     packet.prior=(await say(f,trigger,'select',{},turn(trigger))).prior;
     await fs.writeFile(path,JSON.stringify(packet));
     const accepted=await child([path],'scripts/seedance-skill.mjs',turn(packet.message),f.root);
     assert.equal(accepted.state,'submitted');assert.equal(calls.length,before+1);
     result=await child(['yingman','collect','--root',f.root,'--selection',f.path]);
   }else result=await create(f);
   const job=done(result),order=orders.at(-1);
   assert.equal(order.fields.prompt,f.prompt);assert.equal(order.promptHash,(await readPlan(f.root,job.operationBatchId??job.batchId)).items[0].request.promptHash);
   assert.equal(job.materialCheck.result,'matched');
   c.details={check:job.materialCheck,sha256:job.output.sha256,taskId:job.taskId,operationId:job.operationId};
   assert.equal(Number(order.fields.seconds),Math.ceil(t));
   assert.equal(order.bytes,checklist.segments[0].bytes);
   assert.deepEqual(order.files.map(x=>[x.field,x.sha256,x.type]),f.assets.map(x=>[x.role==='reference_image'?'input_reference':x.role.replace('reference_','input_'),x.sha256,x.mime]));
   const state=await seedOperation(f.root,job.operationId);
   const grant=JSON.parse(await fs.readFile(await seedPath(f.root,'accounts/'+state.planId+'.json')));
   assert.equal(grant.route,'auto');assert.equal(grant.scopeHash,state.planHash);
   assert.equal(state.quotedPrice,undefined);assert.equal(state.route,'auto');
   if(n!==7)assert.equal(result.routeLabel,'平台自动选线');
   done(await create(f));
 });
 await test('skill-two',2,async()=>{
   const f=await fixture();
   const source=join(f.root,'two.txt'),segments=[];
   let text='';
   for(const id of ['s03','s04','s05']){
     const start=text.length,prompt='第1集 '+id+' 甲：“请打开参考图1。”\n';
     text+=prompt;segments.push({id,start,end:text.length,duration:5,seedance:{requireAudio:true}});
   }
   await fs.writeFile(source,text);
   await importStory(f.root,{source,episodeId:'ep-1',kind:'video-prompts',segments});
   await fs.writeFile(f.path,JSON.stringify({schemaVersion:1,episodes:[{episodeId:'ep-1',segmentIds:['s03','s05']}]}));
   const packet=join(f.root,'user.json'),trigger='$ym2.5sd720p9:16';
   async function skill(message,intent,entry='ym2'){
     await fs.writeFile(packet,JSON.stringify({root:f.root,message,entry,intent,selection:f.path}));
     return child([packet],'scripts/seedance-skill.mjs');
   }
   const before=calls.length,start=orders.length;
   assert.equal((await skill('$yingman2.5sd 准备第1集','prepare','yingman2')).status,'prepare_story');
   const list=await child(['yingman','checklist','--root',f.root,'--episode','ep-1']);
   assert.equal(list.segments.length,3);
   assert.equal((await skill(trigger,'generate')).status,'model_selected');
   for(const msg of [trigger+'0 生成第1集第3、5段',trigger+' 生成第1集第3段',trigger+' 不要生成第1集第3、5段'])
     assert.equal((await skill(msg,'generate')).status,'no_submission');
   assert.equal((await skill(trigger+' 查状态','status')).status,'no_submission');
   const preview=await skill(trigger+' 预览第1集第3、5段','prepare');
   assert.equal(preview.state,'prepared');
   assert.equal(calls.length,before);
   const instruction=trigger+' 生成第1集第3、5段';
   const out=await skill(instruction,'generate');
   assert.equal(out.state,'submitted');
   assert.deepEqual(out.segments.map(q=>q.segmentId),['s03','s05']);
   const prompts=orders.slice(start).map(o=>o.fields.prompt);
   assert.deepEqual(prompts,[text.slice(segments[0].start,segments[0].end),text.slice(segments[2].start)]);
   c.details={instruction,prepareAndPreviewRequests:0,perSegment:segments.map(({id})=>({id,posts:prompts.filter(p=>p.includes(id)).length})),
     delivered:out.segments.map(({operationId,taskId,output})=>({operationId,taskId,output}))};
   assert.equal((await skill(instruction,'generate')).state,'submitted');
   assert.equal((await cli(['yingman','collect','--root',f.root,'--selection',f.path])).state,'complete');
 });
 await test('missing-key',0,async()=>{
   const f=await fixture();
   const before=calls.length;
   const empty=opts=>child([...flags(f),'--selection',f.path,...opts],emptyCLI,{METASOCLI_YINGMAN_VIDEO_API_KEY:''});
   assert.equal(row(await empty([])).status,'prepared');
   assert.equal(issue(await empty(['--confirm'])),'API_KEY_MISSING');
   assert.equal(calls.length,before);
 });
 await test('partial-scope',1,async()=>{
   const f=await fixture();
   const selection=JSON.parse(await fs.readFile(f.path,'utf8'));
   const source=join(f.root,'horizontal.txt');await fs.writeFile(source,'horizontal');
   await importStory(f.root,{source,episodeId:'other',kind:'video-prompts',segments:[
     {id:'bad',start:0,end:10,duration:5,seedance:{ratio:'16:9'}}]});
   selection.episodes.push({episodeId:'other',segmentIds:['bad']});
   await fs.writeFile(f.path,JSON.stringify(selection));
   const d=await skillDecision({entry:'ym2',message:'$ym2.5sd720p9:16 生成 ep-16/s01、other/bad',intent:'generate',selection:f.path,root:f.root});
   const out=await cli(d.args);
   assert.equal(out.segments[0].submission,'已受理');
   await resume(f,out.segments[0].operationId);
   assert.equal(out.segments[1].issue.code,'YINGMAN_RATIO');
 });
 await test('diagnostic',0,async()=>{
   c.diagnostic=true;
   const before=calls.length;
   const local=await child(['yingman','auth-status']);
   assert.ok(local.configured);assert.equal(local.authenticated,null);assert.equal(calls.length,before);
   const status=await child(['yingman','auth-status','--remote']);
   assert.equal(status.authenticated,true);assert.equal(status.liveGenerationVerified,false);
   assert.deepEqual(status.balance,{available:2000,frozen:900});
   assert.deepEqual(calls.slice(before).map(x=>x.path),['/v1/models/'+YM,'/v1/balance']);
   const diagnostic=await cli(['yingman','auth-status','--remote','--model',YM_SECONDS]);
   assert.equal(diagnostic.authenticated,true);assert.equal(diagnostic.model,YM_SECONDS);
   assert.deepEqual(calls.slice(before+2).map(x=>x.path),['/v1/models/'+YM_SECONDS,'/v1/balance']);
 });
 // Write historical fixtures in the temporary story only. The running CLI has
 // no option for creating these old plans or bypassing authorization.
 for(const mode of ['preview','prepared','running','submit_unknown','downloaded','failed']){
   const unsent=['preview','prepared'].includes(mode);
   await test('old-'+mode,unsent?1:0,async()=>{
     const f=await fixture();
     const view=await run(f),auto=await readPlan(f.root,view.batchId);
     const original=await prepare(f.root,YM_LEGACY,1,{selection:JSON.parse(await fs.readFile(f.path,'utf8'))});
     const {batchId,scopeHash,...body}=original;
     body.route='圆-BD';
     const old={...body,batchId:randomUUID(),scopeHash:canonicalSha256(body)};
     assert.notEqual(old.scopeHash,auto.scopeHash);
     const put=async(path,v)=>fs.writeFile(await seedPath(f.root,path),JSON.stringify(v));
     await put('plans/'+old.batchId+'.json',old);await put('scopes/'+old.scopeHash+'.json',old.batchId);
     const item=old.items[0],job=initial(old,item);
     const args=[...flags(f).map(x=>x===YM?YM_LEGACY:x),'--batch',old.batchId,'--expect-scope',old.scopeHash,'--confirm'];
     c.details={oldBatch:old.batchId,oldScope:old.scopeHash,newBatch:auto.batchId,newScope:auto.scopeHash,requestHash:item.requestHash};
     if(mode!=='preview'){
       job.credentialRef=new YingmanClient(key).credentialRef;job.quotedPrice=470;
       job.status=['running','downloaded'].includes(mode)?'submitting':mode;
       await save(f.root,job);await batchAttempt(f.root,old,item,job);
       c.details.oldOperation=job.operationId;
     }
     const before=calls.length;
     if(unsent){
       assert.equal(issue(await cli(args)),'YINGMAN_LEGACY_SCOPE');
       assert.equal(calls.length,before);
       const newJob=done(await child([...flags(f),'--selection',f.path,'--confirm']));
       c.details.newOperation=newJob.operationId;
       assert.notEqual(job.operationId,newJob.operationId);
       assert.equal(newJob.model,'seedance-2.5-max');
       assert.notEqual(newJob.requestHash,item.requestHash);
       const result=await cli(args);
       assert.equal(issue(result),'YINGMAN_LEGACY_SCOPE');assert.ok(!row(result).taskId&&!row(result).output);
       assert.notEqual(row(result).operationId,newJob.operationId);
       if(mode==='prepared')assert.deepEqual(await seedOperation(f.root,job.operationId),JSON.parse(JSON.stringify(job)));
     }else if(mode==='submit_unknown'||mode==='failed'){
       assert.equal(issue(await cli([...args,'--retry-of',job.operationId,...(mode==='submit_unknown'?['--accept-unknown-result']:[])])),'YINGMAN_LEGACY_SCOPE');
       if(mode==='submit_unknown'){
         const result=row(await create(f));assert.equal(result.issue.code,'OUTSTANDING_ORDER');
         assert.ok(result.issue.message.includes(job.operationId));
       }
       assert.equal(calls.length,before);
     }else{
       const id='legacy_'+mode;
       c.history={id,materials:{},fields:{model:YM_LEGACY,prompt:f.prompt,size:'720x1280',seconds:'5'}};
       await receipt(f.root,job,id,{status:'running',rawStatus:'in_progress'});
       if(mode==='downloaded')done(await resume(f,job.operationId));
       const count=calls.length;
       for(const result of [await run(f),await create(f)]){
         assert.equal(issue(result),'OUTSTANDING_ORDER');
         assert.ok(row(result).issue.message.includes(job.operationId));
       }
       assert.equal(calls.length,count);
       const recovered=await child(['resume','--root',f.root,'--operation',job.operationId]);
       assert.equal(recovered.route,'圆-BD');assert.equal(done(recovered).taskId,id);
       assert.equal((await seedOperation(f.root,job.operationId)).quotedPrice,470);
     }
     assert.deepEqual(await readPlan(f.root,old.batchId),old);
   });
 }
 await test('scope-account',1,async()=>{
   const f=await fixture(),preview=await run(f);
   const wrong=await cli([...flags(f),'--batch',preview.batchId,'--expect-scope','0'.repeat(64),'--confirm']);
   assert.ok(!wrong.segments);
   c.status='in_progress';const job=row(await create(f,'--max-polls','1'));
   const before=calls.length;
   const result=await child([...flags(f),'--selection',f.path,'--confirm'],undefined,{METASOCLI_YINGMAN_VIDEO_API_KEY:'wrong-offline-key'});
   assert.equal(issue(result),'CREDENTIAL_CHANGED');assert.equal(calls.length,before);
   c.status='completed';done(await resume(f,job.operationId));
 });
 await test('bad-format',0,async()=>{
   const f=await fixture(1);
   await fs.writeFile(join(f.root,f.assets[0].path),'not a PNG');
   const before=calls.length;assert.equal(issue(await create(f)),'ASSET_TYPE');assert.equal(calls.length,before);
 });
 await test('oversize',0,async()=>{
   const f=await fixture();
   const files=[],source=join(f.root,'large.txt'),prompt='@图1';
   await fs.writeFile(source,prompt);
   const large=Buffer.alloc(64_000_000);
   for(const [path,role,mime,bytes] of [['large.png','reference_image','image/png',png(5)],
     ['large.mp4','reference_video','video/mp4',clips[5]]]){
     large.fill(0);bytes.copy(large);
     await fs.writeFile(join(f.root,path),large);files.push({path,role,mime,sha256:hash(large)});
   }
   try{
     await importStory(f.root,{source,episodeId:'large',kind:'video-prompts',segments:[
       {id:'s01',duration:5,start:0,end:prompt.length,seedance:{assets:files}}]});
     const before=calls.length;
     const result=await cli([...flags(f),'--episodes','large','--confirm']);
     assert.equal(issue(result),'YINGMAN_SIZE');assert.equal(calls.length,before);
     c.details=row(result).issue;
   }finally{for(const a of files)await fs.unlink(join(f.root,a.path));}
 });
 await test('changed',0,async()=>{
   const f=await fixture(1),path=join(f.root,f.assets[0].path);
   await fs.writeFile(path,png(2));assert.equal(issue(await create(f)),'ASSET_CHANGED');
   await fs.unlink(path);assert.equal(issue(await create(f)),'MISSING_ASSET');
 });
 await test('late',1,async()=>{
   const f=await fixture();c.status='in_progress';
   const original=row(await create(f,'--max-polls','1'));
   const other=await fixture(0,5,false,'-other');
   assert.equal(issue(await create(other)),'WAITING_CAPACITY');
   offset=40*60000;
   const afterRestart=async minutes=>{
     const time=join(work,'clock.mjs');
     await fs.writeFile(time,'const now=Date.now;Date.now=()=>now()+'+(minutes*60000)+';');
     return child(['resume','--root',f.root,'--operation',original.operationId,'--max-polls','1','--poll-ms','0'],
       undefined,{NODE_OPTIONS:'--import='+pathToFileURL(preload).href+' --import='+pathToFileURL(time).href});
   };
   const minute40=row(await afterRestart(40));
   assert.equal(minute40.status,'running');assert.ok(minute40.firstWindowReported);
   offset=41*60000;c.status='completed';
   const final=done(await afterRestart(41));
   assert.equal(final.taskId,original.taskId);
   c.details={operationId:final.operationId,taskId:final.taskId,minute40:minute40.status,minute41:final.status};
 });
 await test('two-process',1,async()=>{
   const f=await fixture();
   const args=[...flags(f),'--selection',f.path,'--confirm'];
   const [a,b]=await Promise.all([child(args),child(args)]);
   assert.equal(done(a).taskId,done(b).taskId);
   const both=await cli([...flags(f),'--episodes','ep-16']);
   assert.equal(both.segments[0].taskId,row(a).taskId);
   assert.equal(both.segments[1].taskId,undefined);
   const result=await cli([...flags(f),'--batch',both.batchId,'--confirm']);
   assert.equal(result.segments[1].issue.code,'GENERATION_NOT_AUTHORIZED');
   done(await child(['resume','--root',f.root,'--operation',row(a).operationId]));
 });
 await test('create-timeout',1,async()=>{
   const f=await fixture();c.blockReply=true;
   const net=globalThis.fetch;
   globalThis.fetch=(url,init)=>net(url,{...init,signal:AbortSignal.any([init.signal,AbortSignal.timeout(1200)])});
   let first;
   try{first=row(await create(f));}finally{globalThis.fetch=net;c.blockReply=false;}
   assert.equal(first.status,'submit_unknown');
   assert.equal(row(await child([...flags(f),'--selection',f.path,'--confirm'])).operationId,first.operationId);
 });
 await test('invalid-receipt',1,async()=>{
   const f=await fixture();c.createEcho={id:null};
   const first=row(await create(f));assert.equal(first.status,'submit_unknown');
   assert.equal(row(await create(f)).operationId,first.operationId);
 });
 await test('account-grant',1,async()=>{
   const f=await fixture(),view=await run(f);
   const file=await seedPath(f.root,'accounts/'+view.batchId+'.json');
   await fs.mkdir(join(f.root,'.metasocli/seedance/accounts'),{recursive:true});
   const grant={credentialRef:new YingmanClient(key).credentialRef,scopeHash:view.scopeHash,provider:'yingman',route:'auto'};
   await fs.writeFile(file,JSON.stringify(grant));
   const args=[...flags(f),'--batch',view.batchId,'--expect-scope',view.scopeHash,'--confirm'];
   const before=calls.length;
   assert.equal(issue(await child(args,undefined,{METASOCLI_YINGMAN_VIDEO_API_KEY:'wrong-offline-key'})),'CREDENTIAL_CHANGED');
   await fs.writeFile(file,JSON.stringify({...grant,route:'圆-BD'}));
   assert.equal(issue(await cli(args)),'CREDENTIAL_CHANGED');
   assert.equal(calls.length,before);
   await fs.writeFile(file,JSON.stringify(grant));
   done(await cli(args));
 });
 await test('lost',1,async()=>{
   const f=await fixture();c.lost=true;
   const r=row(await create(f));assert.equal(r.status,'submit_unknown');c.lost=false;
   assert.equal(row(await create(f)).status,'submit_unknown');
   const args=['attach-task','--root',f.root,'--operation',r.operationId,'--task',orders.at(-1).id,'--confirm-task-link'];
   c.echo={prompt:'wrong'};assert.ok(!(await cli(args)).taskId);
   c.echo={prompt:undefined};assert.ok(!(await cli(args)).taskId);
   c.echo={};assert.equal((await cli(args)).taskId,orders.at(-1).id);
   done(await resume(f,r.operationId));
 });
 await test('retry',2,async()=>{
   const f=await fixture();c.lost=true;const old=await create(f);c.lost=false;
   const args=[...flags(f),'--batch',old.batchId,'--retry-of',row(old).operationId,'--accept-unknown-result','--confirm'];
   const count=orders.length;
   assert.equal(issue(await cli(args.filter(v=>v!=='--accept-unknown-result'))),'RETRY_CONFLICT');
   assert.ok(!(await cli(args.filter(v=>v!=='--confirm'))).segments);
   assert.equal(orders.length,count);
   const successor=done(await cli(args));assert.equal(successor.retryOf,row(old).operationId);
   assert.equal(done(await cli(args)).operationId,successor.operationId);
   c.details={original:successor.retryOf,retry:successor.operationId};
 });
 for(const http of [401,402,422,429,503])await test('http'+http,1,async()=>{
   const f=await fixture(1);c.http=http;
   const r=row(await create(f));assert.equal(r.status,http===503?'submit_unknown':'failed');
   assert.ok(r.issue.message.includes(String(http)));
   if([401,402,429].includes(http))assert.ok(r.issue.message.includes({401:'认证失败',402:'积分不足',429:'并发超限'}[http]));
   if(http===422)assert.match(r.issue.message,/file0.png/u);
   assert.equal(row(await create(f)).operationId,r.operationId);
 });

 await test('query',1,async()=>{
   const f=await fixture();c.status='mystery';const r=row(await create(f));assert.equal(r.status,'query_unknown');
   process.env.METASOCLI_YINGMAN_VIDEO_API_KEY='different-fixture';
   try{assert.equal(issue(await resume(f,r.operationId)),'CREDENTIAL_CHANGED');}
   finally{process.env.METASOCLI_YINGMAN_VIDEO_API_KEY=key;}
   c.status='completed';
   for(const echo of [{id:'wrong'},{model:'wrong'}]){
     c.echo=echo;assert.equal(row(await resume(f,r.operationId)).status,'query_unknown');
   }
   c.echo={};c.queryHTTP=429;assert.equal(row(await resume(f,r.operationId,'--max-polls','1')).status,'query_unknown');
   assert.ok((await seedOperation(f.root,r.operationId)).nextPollAt>Date.now());
   delete c.queryHTTP;offset=1001;c.redirect=true;done(await resume(f,r.operationId));
 });
 await test('download',1,async()=>{
   const f=await fixture();c.cut=true;
   const r=row(await create(f));assert.ok(!r.output&&r.taskId);c.cut=false;
   c.expired=true;assert.ok(!row(await resume(f,r.operationId)).output);
   c.expired=false;done(await child(['resume','--root',f.root,'--operation',r.operationId]));
   await fs.unlink(c.output);offset=86400001;
   assert.equal(issue(await resume(f,r.operationId)),'YINGMAN_EXPIRED');
   offset=0;done(await cli(['download','--root',f.root,'--operation',r.operationId]));
 });
 for(const [clip,note] of [['silent','没有音轨'],['wide','画幅'],['small','360×640'],['30','30 秒']])await test('verify-'+clip,1,async()=>{
   const f=await fixture();c.clip=clip;const r=row(await create(f));
   assert.ok(r.output);assert.ok(r.notes.some(s=>s.includes(note)));
   assert.equal(r.output.sha256,hash(clips[clip]));
   assert.deepEqual(row(await resume(f,r.operationId)).notes,r.notes);
 });
 for(const [clip,code] of [['corrupt','VIDEO_INVALID'],['undecodable','VIDEO_DECODE']])await test('reject-'+clip,1,async()=>{
   const f=await fixture();c.clip=clip;const r=row(await create(f));
   assert.equal(r.issue.code,code);assert.ok(!r.output);
   c.clip='5';done(await resume(f,r.operationId));
 });
 const operation=(f,r,cmd,...opts)=>[cmd,'--root',f.root,'--operation',r.operationId,...opts];
 const received=()=>calls.filter(x=>x.scenario===c.name&&x.path.endsWith('/content')).length;
 // Recreate the exact pre-upgrade on-disk layout after a real original download.
 async function pending(f){
   const r=done(await create(f));
   const job=await seedOperation(f.root,r.operationId);
   const path='.metasocli/yingman-review/'+job.episodeId+'/'+job.segmentId+'-'+job.operationId+'.mp4';
   const reviewPath=join(f.root,path),receiptPath=join(f.root,'.metasocli/receipts',r.operationId+'-download.json');
   await fs.mkdir(join(reviewPath,'..'),{recursive:true});await fs.rename(r.output.absolutePath,reviewPath);
   job.output={...job.output,path};
   const prior=JSON.parse(await fs.readFile(receiptPath));prior.output=job.output;
   await fs.writeFile(receiptPath,JSON.stringify(prior));await save(f.root,job);
   c.details={operationId:r.operationId,taskId:r.taskId,reviewPath,sha256:job.output.sha256};
   return {...r,reviewPath,reviewHash:job.output.sha256};
 }
 async function archived(f,before,out){
   const r=done(out);
   assert.equal(received(),1);assert.equal(r.taskId,before.taskId);assert.equal(r.output.sha256,before.reviewHash);
   assert.equal(hash(await fs.readFile(r.output.absolutePath)),before.reviewHash);
   await assert.rejects(fs.access(before.reviewPath),{code:'ENOENT'});
   const receipt=JSON.parse(await fs.readFile(join(f.root,'.metasocli','receipts',r.operationId+'-download.json')));
   assert.equal(receipt.output.path,r.output.path);
   c.details.final={sha256:r.output.sha256,check:r.materialCheck,output:r.output.absolutePath};
 }
 const jpeg={input_images:[{mime_type:'image/jpeg',width:1024,height:1024,bytes:79,url:'https://cdn.example.com/?privateToken=123'}]};
 await test('seven-one',1,async()=>{
   const f=await fixture(7);c.echo=jpeg;const r=done(await create(f));
   assert.equal(r.materialCheck.result,'conflict');assert.match(r.notes.join(' '),/发送 7.*列出 1.*#1.*PNG.*JPEG/u);
   const start=calls.length;done(await resume(f,r.operationId));assert.equal(calls.length,start);
   assert.equal(hash(await fs.readFile(r.output.absolutePath)),r.output.sha256);
   c.details={operationId:r.operationId,taskId:r.taskId,notes:r.notes,hash:r.output.sha256};
 });
 await test('seven-later',1,async()=>{
   const f=await fixture(7);c.omit=true;const r=await pending(f);c.omit=false;
   await fs.rename(join(f.root,f.assets[0].path),join(f.root,'moved.png'));
   const start=calls.length;
   const get=['yingman','collect','--root',f.root,'--selection',f.path];
   const runs=await Promise.all([child(get),child(get)]);
   for(const out of runs)await archived(f,r,out);
   assert.equal(calls.length,start);
 });
 await test('progress',1,async()=>{
   const f=await fixture(7);c.createEcho=jpeg;c.status='queued';
   const r=row(await create(f,'--max-polls','1'));assert.ok(!r.materialCheck);
   c.status='in_progress';c.echo=jpeg;
   assert.ok(!row(await resume(f,r.operationId,'--max-polls','1')).materialCheck);
   c.status='completed';delete c.echo;
   done(await resume(f,r.operationId));
 });
 for(const [name,echo,expected] of [['upload-field-only',{input_reference:jpeg.input_images},'unverified'],['extra-category',{input_audios:jpeg.input_images},'conflict']]){
   await test(name,1,async()=>{
     const f=await fixture(1);c.omit=true;c.echo=echo;
     const r=done(await create(f));assert.equal(r.materialCheck.result,expected);assert.ok(r.notes.length);
   });
 }
 await test('receipt-account-local',1,async()=>{
   const f=await fixture(1);c.omit=true;const r=await pending(f);
   const grant=await seedPath(f.root,'accounts/'+r.operationBatchId+'.json'),raw=await fs.readFile(grant);
   await fs.writeFile(grant,JSON.stringify({...JSON.parse(raw),credentialRef:'f'.repeat(64)}));
   assert.equal(issue(await resume(f,r.operationId)),'CREDENTIAL_CHANGED');
   await fs.writeFile(grant,raw);
   const begin=calls.length;c.expired=true;offset=25*3600000;
   await archived(f,r,await resume(f,r.operationId));assert.equal(calls.length,begin);
 });
 // Inject process death only into this child, with no checkpoint switches in the shipped CLI.
 for(const [i,point] of ['const saved = await receiptNow();','await checkFile(final);','const published = { ...job, output: final };'].entries())
 await test('crash'+i,1,async()=>{
   const f=await fixture(1);c.omit=true;const r=await pending(f);c.omit=false;
   const hook=join(work,'crash.mjs');
   const inject=(point)=>({load(url,ctx,next){
     const code=next(url,ctx);
     if(!url.endsWith('/dist/jobs/video.js'))return code;
     const source=Buffer.from(code.source).toString();
     if(!source.includes(point))throw Error('Test injection point not found');
     return {...code,source:source.replace(point,'process.exit(83); '+point)};
   }});
   await fs.writeFile(hook,"import {registerHooks} from 'node:module';registerHooks(("+inject+")("+JSON.stringify(point)+"));");
   try{
     await assert.rejects(promisify(execFile)(process.execPath,['--import',pathToFileURL(hook).href,
       '--import',pathToFileURL(preload).href,'dist/cli/main.js',...operation(f,r,'resume')],
       {windowsHide:true,timeout:60000}),{code:83});
   }finally{await fs.unlink(hook);}
   const job=await seedOperation(f.root,r.operationId);
   assert.ok(job.archive);assert.equal(job.output.sha256,r.reviewHash);
   assert.ok(!(await child(operation(f,r,'status'))).output);
   c.details.interruption=point;
   if(i===1){
     const dest=join(f.root,'outputs/ep-16/s01-'+r.operationId+'.mp4');
     await fs.writeFile(dest,clips[29]);
     assert.equal(issue(await resume(f,r.operationId)),'OUTPUT_CHANGED');
     assert.equal(hash(await fs.readFile(dest)),hash(clips[29]));
     await fs.writeFile(dest,clips[5]);
   }
   await archived(f,r,await child(operation(f,r,'resume')));
 });
 await test('archive-conflicts',1,async()=>{
   const f=await fixture(1);c.omit=true;const r=await pending(f);c.omit=false;
   await fs.writeFile(r.reviewPath,clips[29]);
   assert.equal(issue(await resume(f,r.operationId)),'OUTPUT_CHANGED');
   await fs.writeFile(r.reviewPath,clips[5]);
   const receipt=join(f.root,'.metasocli','receipts',r.operationId+'-download.json');
   const raw=await fs.readFile(receipt);
   await fs.writeFile(receipt,JSON.stringify({...JSON.parse(raw),taskId:'other'}));
   assert.equal(issue(await resume(f,r.operationId)),'OUTPUT_CONFLICT');
   await fs.writeFile(receipt,raw);
   const target=join(f.root,'outputs/ep-16/s01-'+r.operationId+'.mp4');
   await fs.mkdir(join(f.root,'outputs/ep-16'),{recursive:true});
   await fs.writeFile(target,'occupied');
   assert.equal(issue(await resume(f,r.operationId)),'OUTPUT_CONFLICT');
   assert.equal(await fs.readFile(target,'utf8'),'occupied');await fs.unlink(target);
   await archived(f,r,await resume(f,r.operationId));
 });
 await test('legacy',1,async()=>{
   const f=await fixture(1);const r=done(await create(f));
   const job=await seedOperation(f.root,r.operationId);delete job.materialCheck;delete job.uploads;
   await save(f.root,job);
   const before=calls.length,s=await cli(operation(f,r,'status'));
   assert.match(s.notes.join(' '),/历史素材回执/u);assert.equal(s.output.absolutePath,r.output.absolutePath);
   assert.equal(calls.length,before);done(await resume(f,r.operationId));
   assert.equal(hash(await fs.readFile(r.output.absolutePath)),r.output.sha256);
 });
 await test('mixed-review',2,async()=>{
   const f=await fixture(1);c.omit=true;
   const both=await cli([...flags(f),'--episodes','ep-16','--confirm']);
   assert.equal(both.state,'complete');assert.ok(both.segments.every(r=>r.output));
   assert.equal(both.segments[0].materialCheck.result,'unverified');
   assert.equal(both.segments[1].materialCheck.result,'matched');
 });
 await test('existing-provider',0,async()=>{
   const f=await fixture();
   const plan=await prepare(f.root,'seedance-2.5-face-full-5s-720p',1,{episodes:['ep-16']});
   const job=initial(plan,plan.items[0]);job.status='submit_unknown';await save(f.root,job);
   assert.equal(issue(await create(f)),'OUTSTANDING_ORDER');
 });
 await test('single-and-measured-original',1,async()=>{
   const parent=await fs.mkdtemp(join(tmpdir(),'ym-story-'));
   const f=await fixture(7,29,false,'',parent);const picked=await choose(f);
   const deliveryRoot=join(work,'delivery');await fs.mkdir(deliveryRoot,{recursive:true});
   const start=calls.length;
   const out=await say(f,'生成第十六集第一段视频','generate',{deliveryRoot});
   const s=row(out);assert.equal(out.state,'submitted');assert.equal(out.accepted,1);
   assert.deepEqual(calls.slice(start).map(x=>x.method+' '+x.path),['POST /v1/videos']);
   const order=orders.at(-1);assert.equal(order.fields.prompt,f.prompt);
   assert.deepEqual(order.files.map(x=>x.sha256),f.assets.map(x=>x.sha256));
   const job=await seedOperation(f.root,s.operationId);
   const link=await seedPath(f.root,'tasks/'+canonicalSha256([job.credentialRef,s.taskId])+'.json');
   assert.equal(JSON.parse(await fs.readFile(link)),s.operationId);
   assert.equal(JSON.parse(await fs.readFile(join(deliveryRoot,'yingman-'+out.batchId+'.json'))).root,f.root);
   assert.equal(JSON.parse(await fs.readFile(join(f.root,'.metasocli/yingman-selection.json'))).projectId,picked.projectId);
   const split=calls.length;
   c.clip='measured';c.noDimensions=true;
   const r=done(await say(f,'取回第十六集第一段','collect'));
   assert.equal(r.output.duration,30.042);assert.equal(r.output.sha256,hash(clips.measured));
   assert.equal(r.materialCheck.result,'unverified');assert.match(r.notes.join(' '),/29 秒，原片 30\.042 秒/u);
   assert.equal(r.materialCheck.summary.match(/width/g)?.length,7);
   assert.equal(r.materialCheck.summary.match(/height/g)?.length,7);
   const beforeRepeat=calls.length;
   await fs.rename(join(f.root,'file0.png'),join(f.root,'moved-reference.png'));
   c.expired=true;offset=25*3600000;
   const repeat=done(await say(f,'取回第十六集第一段','collect'));
   assert.deepEqual(repeat.notes,r.notes);assert.equal(calls.length,beforeRepeat);
   c.details={story:f.root,scope:out.scopeHash,accepted:s,submissionCalls:calls.slice(start,split),collectionCalls:calls.slice(split),repeatRequests:0,
     output:r.output,notes:r.notes,materialCheck:r.materialCheck,receiverPrompt:order.fields.prompt,orderedHashes:order.files.map(x=>x.sha256)};
 });
 await test('cross-episode-originals',3,async()=>{
   const f=await fixture(),other=await fixture(0,5,false,'-other');await choose(f);await choose(other);
   const unrelated=row(await say(other,'生成第16集第1段视频','generate'));
   await episode(f,'ep-17');
   c.status='in_progress';
   const submitted=await say(f,'生成第十六集第一段和第十七集第一段视频','generate');
   assert.deepEqual(submitted.segments.map(r=>r.episodeId),['ep-16','ep-17']);
   const [second,first]=submitted.segments;
   const finished=[await finishTask(first.taskId,'silent'),await finishTask(second.taskId,'5')];
   assert.ok(finished[0].at<finished[1].at);
   const before=calls.length,posts=orders.length;
   const a=done(await say(f,'取回第十六集第一段','collect'));
   assert.equal(a.taskId,second.taskId);assert.equal(a.output.sha256,hash(clips[5]));
   const only=calls.slice(before);assert.ok(only.length>0&&only.every(x=>x.path.includes('/'+second.taskId)));
   const b=row(await say(f,'取回第十七集第一段','collect'));
   assert.equal(b.taskId,first.taskId);assert.equal(b.output.sha256,hash(clips.silent));assert.notEqual(b.output.sha256,a.output.sha256);
   assert.equal(orders.length,posts);assert.ok(!calls.slice(before).some(x=>x.path.includes('/'+unrelated.taskId)));
   const damaged=await seedPath(f.root,'operations/'+first.operationId+'.json');
   await fs.writeFile(damaged,'{"truncated":');
   const mark=calls.length;
   const ep=await say(f,'取回第十六集的视频','collect');
   assert.deepEqual(ep.segments.map(x=>x.segmentId),['s01','s02']);assert.equal(ep.delivered,1);
   assert.equal(ep.segments[0].output.sha256,a.output.sha256);assert.equal(ep.segments[1].submission,'未提交');
   const both=await say(f,'取回第16集至第17集的视频','collect');
   assert.equal(both.segments.at(-1).operationId,first.operationId);assert.equal(both.segments.at(-1).status,'blocked');
   assert.equal(both.segments[0].output.sha256,a.output.sha256);assert.equal(calls.length,mark);
   c.details={batch:submitted.batchId,submittedOrder:submitted.segments.map(r=>r.taskId),platformFinishOrder:finished,collect16:only,collect17:calls.slice(before+only.length,mark),extraPosts:0,
     damagedFile:damaged,wholeEpisode:ep.segments.map(({episodeId,segmentId,status,taskId})=>({episodeId,segmentId,status,taskId})),damagedRecord:both.segments.at(-1),
     otherStory:other.root,unrelated:unrelated.taskId,delivered:[a,b].map(r=>({episodeId:r.episodeId,taskId:r.taskId,operationId:r.operationId,output:r.output}))};
 });
 await test('interrupted-three',3,async()=>{
   const f=await fixture();await episode(f,'ep-1',['s01','s02','s03']);await choose(f);
   await assert.rejects(say(f,'生成第一集的视频','generate',{},await crashAt('seedance/run','submitted.add(key);')),{code:83});
   assert.equal(orders.filter(o=>o.scenario===c.name).length,1);
   const resumed=await say(f,'继续提交上次批次中剩余的段','continue');
   assert.equal(resumed.accepted,2);assert.equal(resumed.reused,1);assert.equal(resumed.state,'submitted');
   assert.equal(calls.filter(x=>x.scenario===c.name).at(-1).method,'POST');
   assert.equal(received(),0);
   const before=calls.length;const replayed=await say(f,'生成第一集的视频','generate');assert.equal(replayed.accepted,0);assert.equal(replayed.reused,3);
   assert.equal(calls.length,before);c.details={resumed,firstPosts:1,resumePosts:2,repeatPosts:0};
 });
 await test('receipt-interruption',1,async()=>{
   const f=await fixture();await choose(f);
   await assert.rejects(say(f,'生成第16集第1段','generate',{},await crashAt('seedance/store','await writeJson(link, job.operationId);')),{code:83});
   const before=calls.length;
   const repaired=row(await say(f,'生成第16集第1段','generate'));
   assert.equal(repaired.submission,'复用原单');assert.equal(calls.length,before);
   assert.equal(done(await say(f,'取回第16集第1段','collect')).taskId,repaired.taskId);
   c.details={operation:repaired.operationId,task:repaired.taskId,recoveryPosts:0};
 });
 await test('unknown-and-preview',1,async()=>{
   const f=await fixture();await choose(f);const view=await say(f,'预览第16集第一段','prepare');
   const params=[...flags(f),'--batch',view.batchId,'--expect-scope',view.scopeHash,'--confirm','--submit-only','--continue-submission'];
   assert.ok(!(await child(params)).segments);assert.equal((await say(f,'继续提交上次批次中剩余的段','continue')).status,'no_pending_submission');
   assert.equal((await say(f,'取回第16集第一段','collect')).segments[0].submission,'未提交');
   c.lost=true;const r=row(await say(f,'生成第16集第1段','generate'));assert.equal(r.submission,'受理待查');c.lost=false;
   assert.equal(row(await say(f,'生成第16集第1段','generate')).operationId,r.operationId);
   const got=row(await say(f,'取回第16集第1段','collect'));assert.equal(got.submission,'受理待查');
   c.details={operation:r.operationId,status:got.status,taskId:got.taskId??null};
 });
 await test('versions-and-ownership',3,async()=>{
   const f=await fixture();await choose(f);
   const one=await say(f,'生成第16集第1段','generate'),a=row(one);
   const all=await say(f,'生成第16集的视频','generate'),b=all.segments[1];
   const implicit=await say(f,'取回第十六集','collect');assert.equal(implicit.segments.length,2);assert.ok(implicit.segments.every(s=>s.output));
   await episode(f,'ep-16',['s01','s02'],'changed');
   const two=await say(f,'生成第16集第1段','generate'),v=row(two);assert.notEqual(v.operationId,a.operationId);
   const start=calls.length,choices=row(await say(f,'取回第16集第1段','collect'));
   assert.equal(choices.operationId,v.operationId);assert.equal(choices.version,2);
   assert.ok(calls.slice(start).every(r=>r.path.includes('/'+v.taskId)));
   assert.equal(done(await say(f,'取回第16集第1段的第二版','collect')).operationId,v.operationId);
   assert.equal((await say(f,'都取回第16集第1段','collect')).segments.length,2);
   assert.equal(done(await child(['yingman','collect','--root',f.root,'--task',a.taskId])).operationId,a.operationId);
   assert.equal(done(await child(['yingman','collect','--root',f.root,'--selection',f.path,'--batch',one.batchId])).operationId,a.operationId);
   const job=await seedOperation(f.root,b.operationId);
   const link=await seedPath(f.root,'tasks/'+canonicalSha256([job.credentialRef,b.taskId])+'.json');
   await fs.writeFile(link,JSON.stringify(a.operationId));
   const mixed=await child(['yingman','collect','--root',f.root,'--episodes','ep-16','--all-versions']);
   assert.ok(mixed.segments.filter(s=>s.segmentId==='s01').every(s=>s.output));
   assert.equal(mixed.segments.at(-1).issue.code,'SEED_STATE');
   c.details={latest:choices,conflict:b.operationId,paths:mixed.segments.filter(s=>s.output).map(s=>s.output.absolutePath)};
 });
 await test('natural-range-and-images',18,async()=>{
   const parent=await fs.mkdtemp(join(tmpdir(),'ym-standalone-'));
   const imageStory=await workflowFixture(parent,1,1),f=imageStory;
   assert.equal((await say(f,'生成第一集第一段视频','generate')).status,'no_submission');
   const draftFile=join(f.root,f.batch.entries[0].draftPath);
   const draft=JSON.parse(await fs.readFile(draftFile));draft.segments[0].duration=5;draft.segments[0].seedance={assets:[]};
   await fs.writeFile(draftFile,JSON.stringify(draft));await choose(f);
   const prep=await child(['images','prepare','--root',imageStory.root,'--batch',imageStory.batchPath]);
   assert.ok(prep.planId,JSON.stringify(prep));
   const begin=calls.length,images=await say(imageStory,'生成这部故事需要的全部资产图','assets',{preparation:prep.preparationId},{METASOCLI_IMAGE_API_KEY:'fixture-image-key'});
   assert.ok(!images.error,JSON.stringify(images));
   assert.deepEqual(calls.slice(begin).map(x=>x.path),['/v1/images/generations']);
   const collected=await child(['images','collect','--root',imageStory.root,'--preparation',prep.preparationId]);
   assert.ok(collected.complete,JSON.stringify(collected));
   for(let i=2;i<16;i++)await episode(f,'ep-'+i);
   await episode(f,'ep-16',['s01','s02','s03']);
   const before=orders.length;
   for(const text of ['示例：生成第一集第一段视频','“生成第一集至第十六集的视频”','生成第一集第一段视频吗？','原文：生成第一集第一段视频'])
     assert.equal((await say(f,text,'generate')).status,'no_submission');
   const initial=row(await say(f,'生成第一集第一段视频','generate'));
   const out=await say(f,'生成第一集至第十六集的视频','generate');
   assert.equal(out.accepted,17);assert.equal(out.reused,1);assert.equal(out.segments[0].operationId,initial.operationId);
   const expected=out.segments.map(s=>s.episodeId+'/'+s.segmentId);
   assert.deepEqual(orders.slice(before).map(o=>o.fields.prompt),out.segments.map(s=>s.request.prompt));
   assert.equal(orders[before].files[0].sha256,hash(png(77)));
   const mark=calls.length;const pairs=await say(f,'取回第一集第一段和第十六集第三段','collect');
   assert.deepEqual(pairs.segments.map(s=>s.episodeId+'/'+s.segmentId),['ep-1/s1','ep-16/s03']);assert.ok(pairs.segments.every(s=>s.output));
   assert.ok(calls.slice(mark).every(call=>pairs.segments.some(s=>call.path.includes('/'+s.taskId))));
   c.details={story:f.root,imagesStory:imageStory.root,imageRequests:1,imagePhaseVideoPosts:0,imagePreparation:prep.preparationId,selected:expected,
     overlappingSingle:initial.operationId,pairedCollect:calls.slice(mark),collectionCreates:0};
 });
 await test('missing-asset-and-recovery',1,async()=>{
   const f=await fixture(1);await choose(f);await fs.rename(join(f.root,'file0.png'),join(f.root,'unused.png'));
   const result=await say(f,'生成第十六集的视频','generate');assert.equal(result.total,2);assert.equal(result.accepted,1);
   assert.deepEqual(result.segments.map(s=>s.submission),['预检跳过','已受理']);assert.equal(result.counts['预检跳过'],1);
   const progress=await say(f,'取回第16集','collect');
   assert.ok(!progress.segments[0].output);assert.ok(progress.segments[1].output);
   c.details={counts:result.counts,selected:result.segments.map(s=>({id:s.segmentId,issue:s.issue,taskId:s.taskId}))};
 });
 await test('untrusted-local-and-cut',1,async()=>{
   const f=await fixture();await choose(f);const s=row(await say(f,'生成第16集第一段视频','generate'));
   const dir=join(f.root,'outputs','ep-16'),name='s01-'+s.operationId+'.mp4';await fs.mkdir(dir,{recursive:true});
   await fs.writeFile(join(dir,name),clips.silent);c.cut=true;
   const bad=row(await say(f,'取回第16集第一段','collect'));assert.ok(!bad.output);assert.ok(['DOWNLOAD_FAILED','DOWNLOAD_TRUNCATED'].includes(bad.issue.code));
   const preserved=(await fs.readdir(dir)).filter(n=>n.startsWith(name+'.unverified-'));assert.equal(preserved.length,1);
   assert.equal(hash(await fs.readFile(join(dir,preserved[0]))),hash(clips.silent));c.cut=false;
   const finish=done(await say(f,'取回第16集第一段','collect'));assert.equal(finish.output.sha256,hash(clips[5]));assert.equal(finish.taskId,s.taskId);
   c.details={operation:s.operationId,task:s.taskId,preserved:join(dir,preserved[0]),interruption:bad.issue,sha256:finish.output.sha256};
 });
 await test('explicit-version-and-concurrent-collect',2,async()=>{
   const f=await fixture();await choose(f);
   const initial=await say(f,'生成第16集第1段','generate'),first=row(initial);
   const get=['yingman','collect','--root',f.root,'--selection',f.path];
   const [a,b]=await Promise.all([child(get),child(get)]);assert.equal(done(a).output.sha256,done(b).output.sha256);assert.equal(received(),1);
   const args=[...flags(f),'--batch',initial.batchId,'--expect-scope',initial.scopeHash,'--retry-of',first.operationId,'--confirm','--submit-only'];
   const next=row(await child(args));assert.equal(next.retryOf,first.operationId);assert.equal(next.submission,'已受理');
   assert.equal(row(await child(args)).operationId,next.operationId);
   assert.equal(row(await child(get)).operationId,next.operationId);
   assert.equal(done(await child([...get,'--batch',initial.batchId])).operationId,first.operationId);
   assert.equal(done(await child([...get,'--version','2'])).operationId,next.operationId);
   c.details={first:first.operationId,second:next.operationId,concurrentDownloads:1,repeatedRetryCreates:0};
 });
 await test('one-round-and-wait',1,async()=>{
   const f=await fixture();await choose(f);const instruction='生成第16集第1段';
   const [a,b]=await Promise.all([say(f,instruction,'generate'),say(f,instruction,'generate')]);
   const r=row(a);assert.equal(r.taskId,row(b).taskId);
   c.status='in_progress';const before=calls.length;
   const pending=row(await say(f,'取回第16集第1段','collect'));assert.equal(pending.status,'running');assert.equal(calls.length-before,1);
   const wrong=row(await say(f,'取回第16集第1段','collect',{},{METASOCLI_YINGMAN_VIDEO_API_KEY:'wrong-test-key'}));
   assert.equal(wrong.issue.code,'CREDENTIAL_CHANGED');assert.equal(calls.length-before,1);
   c.byTask={[r.taskId]:{states:['in_progress','completed']}};
   await episode(f,'ep-16',['s05'],'revised');
   const finish=done(await say(f,'等第16集第1段生成完再取回','collect'));
   assert.equal(finish.operationId,r.operationId);assert.equal(calls.length-before,4);
   c.details={oneRoundQueries:1,waitQueries:2,waitDownloads:1,original:r.taskId};
 });
 await test('fifo-three-live',3,async()=>{
   const f=await fixture(3);await choose(f);
   await episode(f,'ep-1',['s01','s02','s03'],'',f.assets.map(a=>[a]));
   c.status='in_progress';
   const checkpoint=[];
   c.onPost=async()=>{
     const previous=orders.filter(o=>o.scenario===c.name).at(-1);if(!previous)return;
     const account=new YingmanClient(key).credentialRef;
     const op=JSON.parse(await fs.readFile(await seedPath(f.root,'tasks/'+canonicalSha256([account,previous.id])+'.json')));
     const prior=await seedOperation(f.root,op);
     const plan=await readPlan(f.root,prior.planId),bound=await batchAttempt(f.root,plan,plan.items.find(i=>i.requestHash===prior.requestHash));
     assert.equal(prior.taskId,previous.id);assert.equal(bound.operationId,op);
     checkpoint.push({beforeNextPost:prior.segmentId,taskId:prior.taskId,operationId:op});
   };
   const start=calls.length,result=await say(f,'生成第一集的视频','generate');
   assert.equal(result.accepted,3);assert.equal(checkpoint.length,2);
   const received=orders.filter(o=>o.scenario===c.name);
   assert.deepEqual(received.map(o=>o.fields.prompt),result.segments.map(s=>s.request.prompt));
   assert.deepEqual(received.map(o=>o.files.map(v=>v.sha256)),f.assets.map(a=>[a.sha256]));
   assert.deepEqual(received.map(o=>o.validTaskId),result.segments.map(s=>s.taskId));
   assert.deepEqual(result.segments.map(s=>s.counts.image),[1,1,1]);
   assert.deepEqual(calls.slice(start).map(r=>r.method),['POST','POST','POST']);
   const count=calls.length;
   const again=await child([...flags(f),'--batch',result.batchId,'--expect-scope',result.scopeHash,'--confirm','--submit-only','--continue-submission']);
   assert.equal(again.accepted,0);assert.equal(again.reused,3);assert.equal(calls.length,count);
   c.details={checkpoint,segments:result.segments.map(({segmentId,operationId,taskId,counts})=>({segmentId,operationId,taskId,counts})),
     submitQueries:0,submitDownloads:0,reopenPosts:0};
 });

 await test('live-post-and-historical-slot',2,async()=>{
   const a=await fixture(),b=await fixture(0,5,false,'-second');await choose(a);await choose(b);
   // Pause the receiver before sending the first reply. The second story shares the same account.
   let arrived,release;const firstPost=new Promise(ok=>{arrived=ok;}),gate=new Promise(ok=>{release=ok;});
   let held=false;c.onPost=async()=>{if(!held){held=true;arrived();await gate;}};
   const started=say(a,'生成第16集第1段','generate');await firstPost;
   const preview=await say(b,'预览第16集第1段','prepare');
   const args=[...flags(b),'--batch',preview.batchId,'--expect-scope',preview.scopeHash,'--confirm','--submit-only'];
   let blocked;
   try{
     blocked=await child(args);assert.equal(blocked.accepted,0);
     assert.equal(calls.filter(x=>x.scenario===c.name&&x.method==='POST').length,1);
   }finally{release();}
   const original=row(await started),job=await seedOperation(a.root,original.operationId);
   const slots=join(process.env.METASO_RUNTIME_DIR,'yingman',job.credentialRef,'slots.json');
   await fs.writeFile(slots,JSON.stringify([{operation:job.operationId,root:a.root,untilTerminal:true}]));
   c.status='in_progress';const resumed=await say(b,'继续提交上次批次中剩余的段','continue');
   assert.equal(resumed.accepted,1);assert.equal(received(),0);
   assert.deepEqual(calls.filter(x=>x.scenario===c.name).map(x=>x.method),['POST','POST']);
   c.details={liveBlocked:blocked.accepted,first:original.taskId,second:row(resumed).taskId,oldSlotQueries:0,downloads:0};
 });

 const afterCooldown=join(work,'advance-cooldown-only.mjs');
 await fs.writeFile(afterCooldown,'const original=Date.now.bind(Date);Date.now=()=>original()+180000;');
 const advanced={NODE_OPTIONS:'--import='+pathToFileURL(preload).href+' --import='+pathToFileURL(afterCooldown).href};
 const more='继续提交上次批次中剩余的段';
 const attempts=()=>orders.filter(o=>o.scenario===c.name);
 const createCounts=(rows,ids)=>ids.map(id=>rows.filter(o=>o.segmentId===id).length);
 const brief=r=>({segmentId:r.segmentId,operationId:r.operationId,taskId:r.taskId??null,submission:r.submission,issue:r.issue});
 const frozen=(f,plan)=>[...flags(f),'--batch',plan.batchId,'--expect-scope',plan.scopeHash,'--confirm','--submit-only'];
 const retry=(f,plan,parent,unknown=false)=>child([...frozen(f,plan),'--retry-of',parent,...(unknown?['--accept-unknown-result']:[])]);
 const fourCases={test,fixture,choose,episode,say,child,cli,flags,frozen,retry,more,attempts,calls,orders,advanced,row,done,finishTask,crashAt,clips,hash,work,get c(){return c;}};
 await (await import('./yingman-seconds-cases.mjs')).default(fourCases);
 await (await import('./yingman-ownership-cases.mjs')).default(fourCases);
 await (await import('./yingman-continuation-cases.mjs')).default(fourCases);
 await (await import('./yingman-pause-cases.mjs')).default(fourCases);
 const fullRefusal='并发超限，本次请求未受理';
 for(const mode of ['accepted','refused','reclassified'])await test('four-old-receipt-'+mode,1,async()=>{
   const f=await fixture(1);await choose(f);
   const accepted=mode!=='refused',message='并发超限，本次请求未受理';
   c.onPost=({id})=>({http:429,accepted,body:accepted?{id,error:{message}}:{error:{message}}});
   const decision=await skillDecision({entry:'ym2',intent:'generate',root:f.root,message:'生成第16集第1段'});
   const oldCli=process.env.METASOCLI_TEST_LEGACY_YINGMAN_CLI;
   const first=row(await child(decision.args,oldCli)),remote=attempts()[0].validTaskId;
   const old=await seedOperation(f.root,first.operationId);
   if(oldCli){
     assert.equal(old.lastError.code,'CREATE_REJECTED');assert.equal(old.lastError.message,'Seedance HTTP 429 — '+message);
     assert.ok(!old.taskId);assert.ok(!old.candidateTaskId);
   }
   if(!oldCli||mode==='reclassified'){
     // A portable fixture for the two historical writers, both of which lost the response shape.
     old.status='failed';old.lastError={code:mode==='reclassified'?'YINGMAN_CREATE_REJECTED':'CREATE_REJECTED',message:'Seedance HTTP 429 — '+message};
     delete old.candidateTaskId;delete old.createRejectionSource;await save(f.root,old);
   }
   const mark=calls.length;
   const status=await child(['status','--root',f.root,'--operation',old.operationId]);
   assert.equal(status.submission,'受理待查');
   assert.equal(row(await say(f,'取回第16集第1段','collect')).status,'submit_unknown');
   await say(f,more,'continue');await say(f,'生成第16集第1段','generate');
   assert.equal(calls.length,mark);
   let output;
   if(accepted){
     c.byTask={[remote]:{clip:'silent'}};
     const link=await child(['attach-task','--root',f.root,'--operation',old.operationId,'--task',remote,'--confirm-task-link']);
     assert.equal(link.taskId,remote);
     const got=done(await say(f,'取回第16集第1段','collect'));
     assert.equal(got.taskId,remote);assert.equal(got.operationId,old.operationId);
     assert.equal(got.output.sha256,hash(clips.silent));output=got.output;
   }
   assert.ok(calls.slice(mark).every(e=>e.method==='GET'));
   c.details={operationId:old.operationId,legacyClient:oldCli??'record fixture',legacyCode:old.lastError.code,oldSummary:old.lastError.message,
     receivedTask:remote,accepted,upgradedStatus:status.submission,recovery:calls.slice(mark),
     recoveryPosts:calls.slice(mark).filter(r=>r.method==='POST').length,output};
 });
 await test('refused-middle-continues',3,async()=>{
   const f=await fixture();await choose(f);await episode(f,'ep-1',['s01','s02','s03','s04']);
   c.status='in_progress';
   c.onPost=({fields})=>fields.prompt.includes('s02')?{http:422,body:{error:{message:'素材被拒收，本次未受理'}}}:{};
   const out=await say(f,'生成第一集第一、二、三段的视频','generate'),sent=attempts();
   assert.deepEqual(out.segments.map(r=>r.submission),['已受理','拒收','已受理']);
   assert.match(out.segments[1].issue.message,/素材被拒收/u);
   assert.deepEqual(sent.map(o=>o.operationId),out.segments.map(r=>r.operationId));
   assert.deepEqual(sent.map(o=>o.segmentId),['s01','s02','s03']);
   assert.deepEqual(createCounts(sent,['s01','s02','s03','s04']),[1,1,1,0]);
   assert.deepEqual(calls.filter(r=>r.scenario===c.name).map(r=>r.method),['POST','POST','POST']);
   const before=orders.length;await say(f,more,'continue');assert.equal(orders.length,before);
   c.details={counts:[1,1,1,0],segments:out.segments.map(brief),firstTaskStatus:c.status,accepted:out.accepted,repeatPosts:0};
 });
 await test('rate-limit-restart-two-windows',3,async()=>{
   const f=await fixture();await choose(f);await episode(f,'ep-1',['s01','s02','s03']);
   c.onPost=({fields})=>fields.prompt.includes('s02')?{http:429,retryAfter:'120',body:{error:{message:fullRefusal,scope:'account'}}}:{};
   const partial=await say(f,'生成第一集的视频','generate');
   assert.deepEqual(partial.segments.map(s=>s.submission),['已受理','拒收','未提交']);
   assert.ok(Date.parse(partial.retryAfterAt)>Date.now()+90000);assert.equal(attempts().length,2);
   const cooling=await say(f,more,'continue');assert.equal(cooling.accepted,0);assert.equal(cooling.reused,1);assert.equal(attempts().length,2);
   const secondStory=await fixture(0,5,false,'-other');await choose(secondStory);
   const blocked=await say(secondStory,'生成第16集第1段','generate');assert.equal(blocked.accepted,0);assert.equal(attempts().length,2);
   const concurrent=await Promise.all([say(f,more,'continue',{},advanced),say(f,more,'continue',{},advanced)]);
   const resumed=concurrent.find(r=>r.accepted===1&&r.reused===1);assert.ok(resumed,JSON.stringify(concurrent));
   assert.equal(partial.segments[1].operationId,resumed.segments[1].operationId);
   const seen=attempts();assert.deepEqual(seen.map(o=>o.http),[200,429,200]);
   assert.deepEqual(createCounts(seen,['s01','s02','s03']),[1,1,1]);
   assert.deepEqual(seen.map(o=>o.operationId),resumed.segments.map(r=>r.operationId));
   await child([...frozen(f,partial),'--continue-submission'],'dist/cli/main.js',advanced);
   assert.equal(attempts().length,3);
   c.details={partial:partial.segments.map(brief),retryAfterAt:partial.retryAfterAt,otherStoryCoolingPosts:0,
     simultaneous:concurrent.map(r=>r.state??r.status),segments:resumed.segments.map(brief),counts:[1,1,1],resumePosts:1,reopenPosts:0,effective:2};
 });
 await test('rate-limit-persistent',2,async()=>{
   const f=await fixture();await choose(f);
   c.onPost=()=>({http:429,retryAfter:'0.1',body:{error:{message:fullRefusal,scope:'account'}}});
   const out=await say(f,'生成第16集的视频','generate');
   assert.equal(out.accepted,0);assert.equal(out.counts['拒收'],2);
   assert.deepEqual(attempts().map(o=>o.segmentId),['s01','s02']);
   const again=await say(f,more,'continue');assert.equal(again.held.length,2);
   c.details={segments:out.segments.map(brief),held:again.held};
 });
 for(const mode of ['queued','lost','candidate'])await test('ambiguous-refusal-'+mode,3,async()=>{
   const f=await fixture();await choose(f);await episode(f,'ep-1',['s01','s02','s03']);
   c.onPost=({fields,id})=>!fields.prompt.includes('s02')?{}:mode==='lost'?{lost:true,accepted:true}:
     {http:429,accepted:true,body:{error:{message:'并发超限，已进入队列'},...(mode==='candidate'?{task_id:id}:{})}};
   const out=await say(f,'生成第一集的视频','generate'),b=out.segments[1];
   assert.deepEqual(out.segments.map(s=>s.submission),['已受理','受理待查','已受理']);
   assert.deepEqual(attempts().map(o=>o.operationId),out.segments.map(s=>s.operationId));
   const original=attempts()[1].validTaskId;assert.ok(original);assert.ok(!b.taskId);
   assert.equal(calls.filter(x=>x.scenario===c.name&&x.method==='GET').length,0);
   await say(f,'生成第一集的视频','generate');
   assert.ok((await say(f,more,'continue')).held.some(r=>r.operationId===b.operationId));
   await child([...frozen(f,out),'--continue-submission']);
   await child([...flags(f),'--batch',out.batchId,'--expect-scope',out.scopeHash,'--confirm','--max-polls','1']);
   assert.deepEqual(createCounts(attempts(),['s01','s02','s03']),[1,1,1]);
   if(mode==='candidate'){
     const mark=calls.length;
     const denied=row(await say(f,'取回第一集第二段','collect'));assert.equal(denied.status,'submit_unknown');assert.ok(!denied.taskId);
     assert.equal(calls.length,mark);
     const attached=await child(['attach-task','--root',f.root,'--operation',b.operationId,'--task',original,'--confirm-task-link']);
     assert.equal(attached.taskId,original);
     const verified=row(await say(f,'取回第一集第二段','collect'));assert.equal(verified.taskId,original);
   }
   c.details={mode,original,held:b.operationId,counts:[1,1,1],repeatPosts:0,accepted:attempts().filter(o=>o.validTaskId).length,segments:out.segments.map(brief)};
 });
 for(const mode of ['proven','prepared-lossy','failed-lossy','durable'])await test('old-create-429-'+mode,1,async()=>{
   const f=await fixture();await choose(f);
   if(mode!=='durable')c.onPost=()=>({http:429,accepted:mode!=='proven',body:{error:{message:mode==='proven'?fullRefusal:'并发超限'}}});
   const first=await say(f,'生成第16集第1段','generate'),old=await seedOperation(f.root,row(first).operationId);
   const original=old.operationId,remote=attempts()[0].validTaskId;
   old.status=mode==='failed-lossy'||mode==='proven'?'failed':'prepared';
   old.lastError={code:old.status==='prepared'?'CREATE_RATE_LIMITED':'CREATE_REJECTED',
     message:'Seedance HTTP 429 — '+(mode==='proven'?fullRefusal:'并发超限')};
   delete old.taskId;delete old.submittedAt;delete old.generation;delete old.createRejectionSource;await save(f.root,old);
   const before=orders.length;
   if(mode==='failed-lossy'||mode==='durable'){
     const local=await child(['status','--root',f.root,'--operation',original]);
     assert.equal(local.submission,mode==='durable'?'已受理':'受理待查');
   }
   const reselected=row(await say(f,'生成第16集第1段','generate'));
   const resumed=await say(f,more,'continue');assert.equal(resumed.status,'no_pending_submission');
   const result=row(await child([...frozen(f,first),'--continue-submission']));
   assert.equal(result.submission,mode==='durable'?'复用原单':'受理待查');
   assert.equal(result.operationId,original);assert.equal(reselected.operationId,original);assert.equal(orders.length,before);
   if(mode==='durable')assert.equal(result.taskId,remote);
   c.details={original,remote,legacyEvidence:old.lastError,result:brief(result),upgradePosts:0};
 });


 await test('refused-successor-with-and-without-pending',4,async()=>{
   const f=await fixture();await choose(f);
   await assert.rejects(say(f,'生成第16集的视频','generate',{},await crashAt('seedance/run','submitted.add(key);')),{code:83});
   const a=attempts()[0],first=await seedOperation(f.root,a.operationId),plan=await readPlan(f.root,first.planId);
   assert.equal(done(await say(f,'取回第16集第1段','collect')).operationId,a.operationId);
   c.onPost=({fields})=>fields.prompt===f.prompt?{http:422,body:{error:{message:'参考素材被拒收，本次未受理'}}}:{};
   const b=row(await retry(f,plan,a.operationId));assert.equal(b.submission,'拒收');
   assert.equal(b.retryOf,a.operationId);assert.equal((await batchAttempt(f.root,plan,plan.items[0])).operationId,a.operationId);
   c.onPost=undefined;
   const withPending=await say(f,more,'continue');assert.equal(withPending.accepted,1);assert.equal(withPending.reused,1);
   const withoutPending=await say(f,more,'continue');assert.equal(withoutPending.status,'no_pending_submission');
   for(const out of [withPending,withoutPending]){
     assert.ok(out.held.some(r=>r.operationId===b.operationId&&r.retryOf===a.operationId&&r.reason==='拒收'&&r.issue.message.includes('参考素材被拒收')));
   }
   assert.deepEqual(attempts().map(o=>o.segmentId),['s01','s01','s02']);
   const child=row(await retry(f,plan,b.operationId));assert.equal(child.submission,'已受理');assert.equal(child.retryOf,b.operationId);
   assert.equal(row(await retry(f,plan,b.operationId)).operationId,child.operationId);
   assert.equal(row(await retry(f,plan,a.operationId)).operationId,b.operationId);
   assert.deepEqual(attempts().map(o=>o.operationId),[a.operationId,b.operationId,withPending.segments[1].operationId,child.operationId]);
   c.details={original:a.operationId,refused:brief(b),withPending:withPending.held,withoutPending:withoutPending.held,
     withPendingPosts:1,refusedResends:0,noPendingPosts:0,explicitChild:brief(child),authorizationReplayPosts:0};
 });
 for(const cached of [false,true])await test(cached?'fixed-second-cached':'fixed-second-after-earlier-receipt',3,async()=>{
   const f=await fixture();await choose(f);c.lost=true;
   const first=await say(f,'生成第16集第1段','generate'),a=row(first),remoteA=attempts()[0].validTaskId;
   assert.equal(a.status,'submit_unknown');assert.ok(remoteA);c.lost=false;
   const b=row(await retry(f,first,a.operationId,true));assert.equal(b.submission,'已受理');
   c.byTask={[b.taskId]:{clip:'silent'}};
   await child(['status','--remote','--root',f.root,'--operation',b.operationId]);
   assert.equal((await seedOperation(f.root,b.operationId)).status,'generated');
   const third=row(await retry(f,first,b.operationId));assert.equal(third.submission,'已受理');
   c.byTask[third.taskId]={clip:'small'};
   const latest=await say(f,'取回第16集第1段','collect'),deliveredC=row(latest);
   assert.equal(deliveredC.output.sha256,hash(clips.small));assert.equal(deliveredC.version,3);
   const notice=latest.reminders.find(r=>r.operationId===b.operationId);
   assert.equal(notice.command,'取回第16集第1段的第二版');assert.equal(notice.version,2);assert.equal(notice.taskId,b.taskId);
   assert.ok(latest.exceptions.some(r=>r.operationId===a.operationId));assert.equal(latest.reminders.length,1);
   const receiverFile=join(work,'silent.mp4'),expected=hash(await fs.readFile(receiverFile));
   const before=cached?done(await say(f,notice.command,'collect')):undefined;
   if(before){assert.equal(before.operationId,b.operationId);assert.equal(before.output.sha256,expected);}
   else await assert.rejects(fs.access(join(f.root,'outputs','ep-16','s01-'+b.operationId+'.mp4')),{code:'ENOENT'});
   const attach=await child(['attach-task','--root',f.root,'--operation',a.operationId,'--task',remoteA,'--confirm-task-link']);
   assert.equal(attach.taskId,remoteA);assert.equal(attach.operationId,a.operationId);
   const mark=calls.length,after=done(await say(f,notice.command,'collect'));
   assert.deepEqual([after.version,after.operationId,after.taskId,after.output.absolutePath,after.output.sha256],
     [2,b.operationId,b.taskId,join(f.root,'outputs','ep-16','s01-'+b.operationId+'.mp4'),expected]);
   const afterRequests=calls.slice(mark);
   assert.deepEqual(afterRequests.map(q=>q.method+' '+q.path),cached?[]:['GET /v1/videos/'+b.taskId+'/content']);
   assert.equal(hash(await fs.readFile(after.output.absolutePath)),expected);
   const deliveredA=done(await say(f,'取回第16集第1段的第一版','collect'));assert.equal(deliveredA.output.sha256,hash(clips[5]));
   assert.equal(new Set([deliveredA,after,deliveredC].map(r=>r.output.sha256)).size,3);
   const repeat=calls.length;
   assert.equal(row(await say(f,'取回第16集第1段','collect')).operationId,third.operationId);
   assert.equal(done(await say(f,'取回第16集第1段的第二版','collect')).operationId,b.operationId);assert.equal(calls.length,repeat);
   assert.deepEqual(attempts().map(o=>o.operationId),[a.operationId,b.operationId,third.operationId]);
   const identity=r=>({version:r.version,operationId:r.operationId,taskId:r.taskId,path:r.output.absolutePath,sha256:r.output.sha256});
   c.details={notice,expected,attached:attach,before:before?identity(before):{version:notice.version,operationId:notice.operationId,
     taskId:notice.taskId,receiverFile,sha256:expected,downloaded:false},after:identity(after),sameCommand:notice.command,
     versions:[deliveredA,after,deliveredC].map(identity),afterRequests,allLocalRepeatRequests:calls.slice(repeat)};
 });
 await test('legacy-ambiguous-number',3,async()=>{
   const f=await fixture();await choose(f);c.lost=true;
   const first=await say(f,'生成第16集第1段','generate'),a=row(first),remoteA=attempts()[0].validTaskId;c.lost=false;
   const b=row(await retry(f,first,a.operationId,true));const originalFile=done(await child(['yingman','collect','--root',f.root,'--operation',b.operationId]));
   for(const id of [a.operationId,b.operationId]){
     const j=await seedOperation(f.root,id);
     if(id===a.operationId)delete j.generation;else delete j.generation.fixed;
     await save(f.root,j);
   }
   const ambiguous='取回第16集第1段的第一版',mark=calls.length;
   const lookup=row(await say(f,ambiguous,'collect'));
   assert.equal(lookup.status,'version_order_unknown');
   assert.deepEqual(new Set(lookup.operations.map(x=>x.operationId)),new Set([a.operationId,b.operationId]));
   assert.equal(lookup.operations.find(x=>x.operationId===b.operationId).path,originalFile.output.absolutePath);
   for(const candidate of lookup.operations){
     assert.ok(candidate.startedAt);assert.equal(candidate.command,'metasocli yingman collect --root "'+f.root+'" --operation '+candidate.operationId);
   }
   assert.equal(calls.length,mark);
   const exact=lookup.operations.find(x=>x.operationId===b.operationId);
   assert.equal(exact.localCommand,'node "'+resolve('dist/cli/main.js')+'" '+exact.command.slice('metasocli '.length));
   const chosen=row(await child(['yingman','collect','--root',f.root,'--operation',exact.operationId],'dist/cli/main.js',{},f.root));
   assert.equal(chosen.output.sha256,originalFile.output.sha256);assert.equal(calls.length,mark);
   assert.equal((await child(['attach-task','--root',f.root,'--operation',a.operationId,'--task',remoteA,'--confirm-task-link'])).taskId,remoteA);
   const next=row(await retry(f,first,b.operationId));assert.equal(next.submission,'已受理');
   const explicit=row(await say(f,'取回第16集第1段的第三版','collect'));assert.equal(explicit.operationId,next.operationId);
   const repeat=calls.length;assert.equal(row(await say(f,ambiguous,'collect')).status,'version_order_unknown');assert.equal(calls.length,repeat);
   c.details={lookup,earlierRecovered:remoteA,newVersion:explicit.version,ambiguousRequests:0,output:explicit.output};
 });
 await test('three-versions-latest',3,async()=>{
   const f=await fixture();await choose(f);
   const a=row(await say(f,'生成第16集第1段','generate'));const first=done(await say(f,'取回第16集第1段','collect'));
   c.status='in_progress';
   await episode(f,'ep-16',['s01'],'B');const b=row(await say(f,'生成第16集第1段','generate'));
   await episode(f,'ep-16',['s01'],'C');const latest=row(await say(f,'生成第16集第1段','generate'));
   assert.equal((await seedOperation(f.root,b.operationId)).attempt,1);assert.equal((await seedOperation(f.root,latest.operationId)).attempt,1);
   c.byTask={};
   const inFlight=await say(f,'取回第十六集第一段视频','collect');assert.equal(row(inFlight).status,'running');assert.equal(inFlight.delivered,0);
   assert.deepEqual(inFlight.reminders.map(r=>r.taskId),[b.taskId]);assert.equal(row(inFlight).taskId,latest.taskId);
   const finished=[await finishTask(latest.taskId,'small'),await finishTask(b.taskId,'silent')];
   assert.ok(finished[0].at<finished[1].at);
   const start=calls.length,got=await say(f,'取回第16集第1段','collect'),r=row(got);
   assert.equal(r.version,3);assert.equal(r.taskId,latest.taskId);assert.equal(r.output.sha256,hash(clips.small));
   assert.equal(got.delivered,1);assert.deepEqual(got.reminders.map(x=>x.command),['取回第16集第1段的第二版']);
   assert.equal(got.reminders[0].lastKnown,'已受理，未取回');assert.ok(calls.slice(start).every(x=>x.path.includes('/'+latest.taskId)));
   const repeatStart=calls.length;const repeat=await say(f,'取回第16集第1段','collect');
   assert.equal(row(repeat).output.absolutePath,r.output.absolutePath);assert.equal(calls.length,repeatStart);
   const middle=row(await say(f,got.reminders[0].command,'collect'));assert.equal(middle.version,2);assert.equal(middle.taskId,b.taskId);
   assert.equal(middle.output.sha256,hash(clips.silent));assert.notEqual(middle.output.sha256,r.output.sha256);
   assert.deepEqual((await say(f,'取回第16集第1段','collect')).reminders,[]);
   const archived=middle.output.absolutePath,missing=archived+'.test-missing';
   const nextMark=calls.length;await fs.rename(archived,missing);
   const gap=await say(f,'取回第16集第1段','collect');assert.match(gap.reminders[0].lastKnown,/原片缺失/u);assert.equal(row(gap).taskId,latest.taskId);
   await fs.writeFile(archived,clips[5]);const conflict=await say(f,'取回第16集第1段','collect');
   assert.match(conflict.reminders[0].lastKnown,/记录冲突/u);await fs.writeFile(archived,await fs.readFile(missing));await fs.unlink(missing);
   assert.equal(calls.length,nextMark);
   c.details={platformFinishOrder:finished,defaultTask:r.taskId,reminders:got.reminders,repeatDownloads:0,explicitSecond:middle.taskId,
     copies:[first,middle,r].map(({operationId,taskId,version,output})=>({operationId,taskId,version,path:output.absolutePath,sha256:output.sha256}))};
   const local=calls.length;
   assert.equal(row(await say(f,'取回第16集第1段','collect')).taskId,latest.taskId);
   assert.equal(done(await say(f,'取回第16集第1段的第二版','collect')).taskId,b.taskId);
   assert.equal(calls.length,local);c.details.allLocalRequests=calls.slice(local);
 });

 for(const mode of ['durable','lost'])await test('latest-receipt-'+mode,2,async()=>{
   const f=await fixture();await choose(f);const first=row(await say(f,'生成第16集第1段','generate'));
   const old=done(await say(f,'取回第16集第1段','collect'));await episode(f,'ep-16',['s01'],'B');
   if(mode==='durable'){
     await assert.rejects(say(f,'生成第16集第1段','generate',{},await crashAt('seedance/store','await writeJson(link, job.operationId);')),{code:83});
   }else{c.lost=true;assert.equal(row(await say(f,'生成第16集第1段','generate')).submission,'受理待查');c.lost=false;}
   const ops=await fs.readdir(await seedPath(f.root,'operations'));
   const op=ops.map(x=>x.slice(0,-5)).find(id=>id!==first.operationId);
   const before=await seedOperation(f.root,op);assert.ok(!before.taskId);assert.equal(before.status,mode==='durable'?'submitting':'submit_unknown');
   const provider=orders.at(-1).id;c.byTask={[provider]:{clip:'silent'}};const mark=calls.length;
   const collected=await say(f,'取回第16集第1段','collect'),newest=row(collected);
   assert.equal(newest.operationId,op);
   if(mode==='durable'){
     assert.equal(newest.taskId,provider);assert.equal(newest.output.sha256,hash(clips.silent));assert.notEqual(old.output.sha256,newest.output.sha256);
     assert.equal((await seedOperation(f.root,op)).taskId,provider);assert.equal(newest.version,2);
   }else{
     assert.equal(newest.submission,'受理待查');assert.ok(newest.note.includes(op));assert.equal(collected.delivered,0);
     assert.ok(!newest.output);await say(f,more,'continue');await say(f,'生成第16集第1段','generate');assert.equal(calls.length,mark);
   }
   c.details={old:{taskId:first.taskId,output:old.output},newOperation:op,receiverTask:provider,before:before.status,after:newest,recoveryPosts:0};
 });
 const diagnostics=calls.filter(x=>x.path.startsWith('/v1/models')||x.path==='/v1/balance');
 assert.ok(diagnostics.every(x=>x.scenario==='diagnostic'));
 const data={work,report,calls,orders,resumes,collections,diagnostics,generationPrechecks:diagnostics.filter(x=>x.scenario!=='diagnostic').length,unselectedPosts:0,externalUploads:0,paidOrders:0};
 const body=JSON.stringify(data,null,2);
 assert.ok(!body.includes(key)&&!body.includes('privateToken'));await fs.writeFile(join(work,'evidence.json'),body);
 console.log(work,report.filter(r=>r.pass).length+'/'+report.length,'POST',orders.length);
}finally{Date.now=clock;server.closeAllConnections();server.close();await fs.unlink(preload);}
