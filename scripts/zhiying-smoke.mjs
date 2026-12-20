// End-to-end tests. The only endpoints that receive data are created by this process.
import assert from 'node:assert/strict';
import {syntheticThread,withSyntheticTurns} from './seedance-turn-fixture.mjs';
import {execFile,execFileSync} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import {createServer} from 'node:http';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import * as fs from 'node:fs/promises';
import {initializeStory,importStory} from '../dist/core/project.js';
import {registerAsset} from '../dist/assets/registry.js';
import {png} from './image-workflow-fixture.mjs';

const base=resolve(process.argv[2]??'.work/zhiying'), group=process.argv[3]??'all';
const only=process.argv[4]?new RegExp(process.argv[4],'u'):null;
const repo=resolve(import.meta.dirname,'..'),fixtures=join(repo,'tests/fixtures/zhiying');
const read=async file=>JSON.parse((await fs.readFile(file,'utf8')).replace(/^\uFEFF/u,''));
const fixture=await read(join(fixtures,'expected.json'));
const [full26,low26,full25,low25]=fixture.lines;
const prefixes={zy26l1:'video_sd26l1_',zy26l3:'video_sd26l3_',zy25l1:'video_sd25jw1_',zy25l2:'video_sd25fb2_'};
const nzt='https://cn3.niuzhatian.com',ym='https://yingman.xlapis.com',zy='https://zhiyingai.org';
const hash=(bytes,kind='sha256')=>createHash(kind).update(bytes).digest('hex');
assert.equal(fixture.mode,'OFFLINE_FIXTURE_ONLY');
await fs.mkdir(base,{recursive:true});
const work=await fs.mkdtemp(join(base,'run-'));
console.log(work);
const secret={A:randomUUID(),B:randomUUID(),nzt:'nzt-'+randomUUID(),ym:randomUUID()};
const sign=randomUUID();
function safe(data){
  if([...Object.values(secret),sign,'ticket-SECRET-'].some(s=>data.includes(s)))throw Error('Sensitive value in result');
  return data;
}
const write=(file,data)=>fs.writeFile(join(work,file),safe(JSON.stringify(data,null,2))+'\n');
const sandbox=join(work,'sandbox');
await fs.mkdir(sandbox);
const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>/^(?:PATH|SystemRoot|ComSpec|WINDIR|PATHEXT|SystemDrive|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|METASOCLI_FFMPEG|METASOCLI_FFPROBE)$/iu.test(key)));
for(const name of ['USERPROFILE','HOME','APPDATA','LOCALAPPDATA','CODEX_HOME','TEMP','TMP','TMPDIR'])env[name]=sandbox;
env.NODE_COMPILE_CACHE=join(sandbox,'compile-cache');
const ffmpeg=env.METASOCLI_FFMPEG??'ffmpeg';
const clips={};
async function sample(label,seconds,color='blue',audio=true,shape='720x1280'){
 const file=join(work,label+'.mp4');
 execFileSync(ffmpeg,['-nostdin','-v','error','-f','lavfi','-i','color=c='+color+':s='+shape+':r=4:d='+seconds,
  ...(audio?['-f','lavfi','-i','sine=duration='+seconds+':sample_rate=16000','-c:a','aac']:[]),
  '-c:v','libx264','-preset','ultrafast','-threads','2','-t',String(seconds),file],{env,windowsHide:true});
 return clips[label]=await fs.readFile(file);
}
await sample('five',5);await sample('six',6,'green');await sample('three',3,'red',false);
function voice(seed,seconds=3){
 const size=2*Math.round(16000*seconds),buf=Buffer.alloc(size+44);
 buf.write('RIFF');buf.writeUInt32LE(size+36,4);buf.write('WAVEfmt ',8);buf.writeUInt32LE(16,16);
 buf.writeUInt16LE(1,20);buf.writeUInt16LE(1,22);buf.writeUInt32LE(16000,24);buf.writeUInt32LE(32000,28);
 buf.writeUInt16LE(2,32);buf.writeUInt16LE(16,34);buf.write('data',36);buf.writeUInt32LE(size,40);
 for(let i=0;i<size;i+=2)buf.writeInt16LE(Math.round(1600*Math.sin((210+seed)*Math.PI*i/16000)),i+44);
 return buf;
}

const rows=[],results=[],errors=[],tasks=new Map(),uploads=new Map(),tickets=new Map(),stories=new Map();
let scenario='',cfg={},clock=0,serial=0,active=0;
const events=(kind,phase)=>rows.filter(r=>r.scenario===scenario&&(!kind||r.kind===kind)&&(!phase||r.phase===phase));
const kinds=['models','usage','prepare','put','complete','create','query','content','download'];
const tally=phase=>Object.fromEntries(kinds.map(kind=>[kind,events(kind,phase).length]));
const count=kind=>events(kind).length;
const numbers=()=>['put','create','query','download'].map(count);
function catalog(){
  const data=fixture.lines.map(line=>{
    const [min,max]=line.durationSeconds,available=!cfg.snapshot||line.statusAtReview==='available';
    return {id:line.model,media_type:'video',status:available?'available':'maintenance',available,
      resolutions:{'720p':{durations:Array.from({length:max-min+1},(_,i)=>min+i),points_per_generation:line.points720p}},
      aspect_ratios:['9:16'],reference_limits:line.maxReferences,minimum_balance_points:line.minBalance,billing_mode:'per_generation'};
  });
  return {data:cfg.catalog?.(data)??data,unavailable:[]};
}
function statusPath(line,id){return line.statusPath.replace('{task_id}',id);}
function resultURL(line,id){return zy+statusPath(line,id)+'/content?sig='+sign;}
const order=(owner,id)=>owner+'/'+id;
const server=createServer((req,res)=>receive(req,res).catch(error=>{
 errors.push(safe(error.stack));res.destroy();
}));
async function receive(req,res){
 const h=req.headers,p=String(h['x-mock-platform']),url=new URL(req.url,'http://127.0.0.1'),path=url.pathname;
 const owner=Object.keys(secret).find(k=>h.authorization==='Bearer '+secret[k]);
 const kind=path==='/v1/models'?'models':path==='/v1/usage'||path==='/v1/balance'?'usage':
   path==='/v1/files'?url.searchParams.get('media_direct'):req.method==='PUT'?'put':req.method==='POST'?'create':
   path.endsWith('/content')?(p==='zy'&&!url.search?'content':'download'):'query';
 const row={scenario,phase:cfg.phase,at:++clock,kind,platform:p,method:req.method,path:path+(path==='/v1/files'?url.search:''),
   owner,contentType:h['content-type'],taskUrls:h['x-task-urls'],hasAuth:!!h.authorization,hasCookie:!!h.cookie};
 rows.push(row);
 const free=kind==='put'||kind==='download'&&['zy','media'].includes(p);
 assert.ok(!h.cookie);
 if(free)assert.ok(!h.authorization);
 else if(p==='zy')assert.ok(['A','B'].includes(owner));
 else assert.ok(owner===p);
 const source=stories.get(h['x-mock-story']);assert.ok(source);
 const chunks=[];for await(const chunk of req)chunks.push(chunk);
 const body=Buffer.concat(chunks);
 const json=(data,status=200,extra={})=>{row.status=status;res.writeHead(status,{'content-type':'application/json',...extra});res.end(JSON.stringify(data));};
 if(kind==='models')return json(p==='zy'?catalog():{data:['m-1b16a005c2','m-4ba856d394'].map(id=>({id,type:'video',
    resolutions:['720p'],aspect_ratios:['9:16'],durations:[5],price:{unit:'per_task'}}))});
 if(kind==='usage')return json(cfg.usage??{balance:10000000});
 if(kind==='prepare'){
   const data=JSON.parse(body);assert.deepEqual(Object.keys(data).sort(),['filename','md5','mime_type','size']);
   assert.ok(!/[\\/]/u.test(data.filename));assert.match(data.md5,/^[\da-f]{32}$/u);
   const ticket='ticket-SECRET-'+randomUUID(),id='file_'+String(row.at).padStart(24,'0');
   const key='/objects/'+id;
   const record={id,ticket,data,owner,key};
   Object.assign(row,data,{id});tickets.set(key,record);tickets.set(ticket,record);
   if(cfg.uploadFault==='prepare')return json({error:'unavailable'},500);
   return json({ticket,upload:{method:'PUT',url:'https://mock.r2.cloudflarestorage.com'+key+'?sig='+sign,
     headers:{'Content-Type':data.mime_type},content_length:data.size},
     complete_before:new Date(Date.now()+(cfg.uploadFault==='expired'?-1000:900000)).toISOString()});
 }
 if(kind==='put'){
   const record=tickets.get(path);assert.ok(record);assert.equal(p,'media');assert.ok(url.searchParams.get('sig')===sign);
   const {id,data}=record;assert.equal(data.mime_type,h['content-type']);assert.equal(data.size,body.length);
   assert.equal(data.md5,hash(body,'md5'));
   Object.assign(row,{id,bytes:body.length,md5:hash(body,'md5'),sha256:hash(body)});record.upload=row;
   if(cfg.uploadFault==='put')return json({},400);
   if(cfg.uploadFault==='redirect')return json({},307,{location:'https://blocked.invalid/test'});
   if(cfg.delayFirst&&count('put')===1)await delay(250);
   row.returned=++clock;return json({});
 }
 if(kind==='complete'){
   const data=JSON.parse(body);assert.deepEqual(Object.keys(data),['ticket']);
   const record=tickets.get(data.ticket);assert.ok(record?.upload);assert.equal(owner,record.owner);
   const {id}=record;row.id=id;
   if(cfg.uploadFault==='complete')return json({error:'confirmation failed'},400);
   if(cfg.uploadFault==='timeout'&&count('complete')===1){res.destroy();return;}
   if(cfg.mutate)await cfg.mutate();
   uploads.set(id,record);
   const conflict=cfg.conflict instanceof Set?cfg.conflict.has(record.upload.sha256):cfg.conflict;
   row.returnedId=conflict?'file_'+'X'.repeat(24):id;
   uploads.set(row.returnedId,record);
   return json({object:'file',id:row.returnedId,size:record.data.size});
 }
 if(kind==='create'){
   if(p!=='zy')return legacyCreate(p,path,body,h,row,json,res);
   assert.equal(h['content-type'],'application/json');
   const fields=JSON.parse(body),line=fixture.lines.find(l=>l.model===fields.model);
   assert.ok(line);assert.equal(path,line.createPath);assert.equal(fields.resolution,'720p');assert.equal(fields.aspect_ratio,'9:16');
   assert.equal(row.taskUrls,line.sendTaskUrlsHeader?'1':undefined);
   const allowed=['model','prompt','resolution','duration','aspect_ratio','reference_images','reference_audios'];
   if(line.maxReferences.videos)allowed.push('reference_videos');
   if(line.entry.startsWith('zy26'))allowed.push('generate_audio');
   for(const k in fields)assert.ok(allowed.includes(k),k);
   if('generate_audio' in fields)assert.equal(fields.generate_audio,true);
   row.key=h['idempotency-key'];assert.match(row.key,/^zy-[a-f0-9]{32}$/u);
   const op=row.key.slice(3).replace(/^(\w{8})(\w{4})(\w{4})(\w{4})(\w{12})$/u,'$1-$2-$3-$4-$5');
   const root=join(source.root,'.metasocli/seedance');
   const job=await read(join(root,'operations',op+'.json'));
   assert.equal(job.status,'submitting');assert.equal(job.model,fields.model);assert.equal(job.provider,'zhiying');
   assert.equal(job.dispatch.body,body.toString());assert.equal(job.dispatch.bodyHash,hash(body));assert.equal(job.dispatch.key,row.key);
   const prev=events('create').at(-2);
   if(cfg.checkSequence&&prev?.id){
     const receipt=await read(join(root,'accepted',prev.op+'.json'));
     assert.equal(receipt.identity.taskId,prev.id);assert.equal(receipt.identity.operationId,prev.op);
     assert.equal((await read(join(root,'operations',prev.op+'.json'))).taskId,prev.id);
     row.previousConfirmed=prev.id;
   }
   const expected=source.segments.get(job.episodeId+'/'+job.segmentId);assert.ok(expected);
   assert.equal(fields.duration,Math.ceil(expected.seconds));assert.equal(fields.prompt,expected.prompt);
   Object.assign(row,{fields,op,batch:job.planId,ep:job.episodeId,segment:job.segmentId,source:expected.sourceId,
     rawSeconds:expected.seconds,bodyHash:hash(body),promptHash:hash(fields.prompt),story:source.label,sequence:job.generation.sequence,assets:[]});
   for(const type of ['image','audio','video']){
     const refs=fields['reference_'+type+'s'],assets=expected.assets.filter(a=>a.role==='reference_'+type);
     if(!assets.length){assert.equal(refs,undefined);continue;}
     assert.equal(refs.length,assets.length);
     refs.forEach((id,i)=>{
       const rec=uploads.get(id);assert.ok(rec);assert.equal(rec.owner,owner);
       assert.equal(rec.upload.sha256,assets[i].sha256);assert.equal(rec.data.mime_type,assets[i].mime);
       row.assets.push({id,type,ordinal:i+1,sha256:rec.upload.sha256,bytes:rec.upload.bytes,assetId:assets[i].assetId});
     });
   }
   active++;row.simultaneous=active;
   try{
     if(cfg.hold)await delay(cfg.hold);
     const reply=cfg.replies?.shift();
     if(reply==='drop'){row.dropped=true;res.destroy();return;}
     if(typeof reply==='number')return json({error:{message:'mock refusal '+reply}},reply);
     const id=cfg.ids?.shift()??prefixes[line.entry]+String(row.at).padStart(24,'0');
     const receipt={id,status:'queued',model:line.model,prompt:fields.prompt,cost_points:line.points720p};
     const patch=typeof reply==='function'?reply(receipt,line):reply;
     const output=patch?.data??receipt;row.reply=output;
     if(patch?.status&&patch.status!==202)return json(output,patch.status,patch.headers??{});
     row.id=output.id??output.task_id;
     tasks.set(order(owner,id),{id,line,fields,op,owner});
     return json(output,patch?.status??202,patch?.headers??{});
   }finally{active--;}
 }
 const id=path.split('/').at(kind==='query'?-1:-2);row.id=id;
 const key=owner??h['x-mock-owner'];const task=tasks.get(order(key,id));assert.ok(task,'unexpected task '+id);
 if(p==='zy')assert.equal(path,statusPath(task.line,id)+(kind==='query'?'':'/content'));
 if(kind==='query'){
   if(p!=='zy'){
     const patch=cfg.queries?.shift()??{};
     row.taskStatus=patch.status??(p==='nzt'?'succeeded':'completed');
     return json({id,status:row.taskStatus,type:'video',model:task.fields.model,cost:398,...patch});
   }
   const patch=cfg.queries?.shift()??{},status=patch.status??cfg.queryStatus??'succeeded';
   row.taskStatus=status;
   const data={id,model:task.line.model,status,prompt:task.fields.prompt,cost_points:task.line.points720p,
     ...(status==='succeeded'?{result_url:resultURL(task.line,id)}:{}),...patch};
   return json(data);
 }
 if(kind==='content')return json({},307,{location:'https://mock.r2.cloudflarestorage.com/outputs/'+id+'/content?sig='+sign});
 assert.equal(kind,'download');
 if(free)assert.ok(url.searchParams.get('sig')===sign);
 if(cfg.expired)return json({},403);
 const clip=clips[cfg.clip??(task.fields.duration===6?'six':'five')];row.sha256=hash(clip);
 res.writeHead(200,{'content-type':'video/mp4','content-length':clip.length});
 if(cfg.cut){res.write(clip.subarray(0,80));await delay(30);res.destroy();return;}
 return res.end(clip);
}
async function legacyCreate(platform,path,body,headers,row,json,res){
 const nztCall=platform==='nzt';assert.equal(path,nztCall?'/v1/generations':'/v1/videos');
 const fields=nztCall?JSON.parse(body):Object.fromEntries([...(await new Response(body,{headers:{'content-type':headers['content-type']}}).formData())].filter(([,v])=>typeof v==='string'));
 const id='legacy_'+row.at;tasks.set(order(platform,id),{id,fields});Object.assign(row,{id,fields});
 const receipt={id,model:fields.model,type:'video',status:'queued',...(cfg.legacyCost===null?{}:{cost:cfg.legacyCost??398})};
 const reply=cfg.legacyReplies?.shift();
 if(reply==='drop'){row.dropped=true;delete row.id;tasks.delete(order(platform,id));return res.destroy();}
 row.reply=reply?.data??receipt;
 if(reply?.status>=400){delete row.id;tasks.delete(order(platform,id));}
 return json(row.reply,reply?.status??200,reply?.headers??{});
}
await new Promise(done=>server.listen(0,'127.0.0.1',done));
const preload=join(work,'offline.mjs');
function redirect(allowed,port){
 const env=process.env,native=globalThis.fetch,clock=Date.now;
 Date.now=()=>clock()+Number(env.MOCK_OFFSET??0);
 const original=Socket.prototype.connect;
 Socket.prototype.connect=function(...args){
   const {host,port:p}=Array.isArray(args[0])?args[0][0]:args[0];
   if(host!=='127.0.0.1'||Number(p)!==port)throw Error('Blocked non-test socket');
   return original.apply(this,args);
 };
 globalThis.fetch=async(input,init={})=>{
   const u=new URL(input instanceof Request?input.url:input),provider=allowed[u.origin];
   if(!provider)throw Error('Blocked non-test URL');
   const headers=new Headers(init.headers);
   headers.set('x-mock-platform',provider);headers.set('x-mock-story',env.MOCK_STORY);headers.set('x-mock-owner',env.MOCK_OWNER);
   return native('http://127.0.0.1:'+port+u.pathname+u.search,{...init,dispatcher:undefined,redirect:'manual',headers});
 };
 if(env.MOCK_STOP){
   const [file,statement,side]=JSON.parse(env.MOCK_STOP);let tick=0;
   globalThis.stopTestChild=()=>{if(++tick===Number(env.MOCK_AT??1))process.exit(83);};
   registerHooks({load(url,ctx,next){
      const result=next(url,ctx);if(!url.endsWith('/dist/'+file+'.js'))return result;
      const source=Buffer.from(result.source).toString();
      if(!source.includes(statement))throw Error('Missing test checkpoint '+statement);
      const stop='globalThis.stopTestChild();';
      return {...result,source:source.replace(statement,side==='after'?statement+stop:stop+statement)};
   }});
 }
}
const allowed={[zy]:'zy',[ym]:'ym',[nzt]:'nzt','https://mock.r2.cloudflarestorage.com':'media'};
await fs.writeFile(preload,"import {registerHooks} from 'node:module';import {Socket} from 'node:net';("+redirect+")("+JSON.stringify(allowed)+","+server.address().port+");");
const afterReceipt=['seedance/run','submitted.add(key);','after'];
async function child(story,args,{skill,owner='A',stop,at,offset,offline,legacy,turn,nativeHost}={}){
 const n=++serial,start=rows.length;
 const runtime=join(sandbox,'runtime-'+scenario);
 const entry=legacy??join(repo,skill?'scripts/seedance-skill.mjs':'dist/cli/main.js');
 const childEnv={...env,METASO_RUNTIME_DIR:runtime,MOCK_OWNER:owner,MOCK_STORY:story.label,
   METASOCLI_NZT_VIDEO_API_KEY:secret.nzt,METASOCLI_YINGMAN_VIDEO_API_KEY:secret.ym,
   METASOCLI_ZHIYING_VIDEO_API_KEY:secret[owner],NODE_OPTIONS:'--import='+pathToFileURL(preload).href};
 if(stop)Object.assign(childEnv,{MOCK_STOP:JSON.stringify(stop),MOCK_AT:String(at??1)});
 if(offset)childEnv.MOCK_OFFSET=String(offset);
 if(offline)for(const key of Object.keys(childEnv))if(key.endsWith('_API_KEY')&&(offline===true||key.includes(offline)))delete childEnv[key];
 const run=await promisify(execFile)(process.execPath,[entry,...args],{cwd:story.root,env:withSyntheticTurns({...childEnv,...nativeHost},turn),windowsHide:true,
   timeout:5400000,maxBuffer:64*1024*1024}).catch(e=>{if([1,2,83].includes(e.code))return e;throw Error('CLI execution failure '+e.code);});
 const stdout=safe(run.stdout),stderr=safe(run.stderr);
 if(errors.length)throw Error(errors.join('\n'));
 const requests=rows.slice(start);
 const data=stdout?JSON.parse(stdout):undefined;
 await write('run-'+n+'.json',{scenario,phase:cfg.phase,entry,args,stop,data,stderr,exit:run.code??0,
    posts:requests.filter(r=>r.kind==='create').length,uploads:requests.filter(r=>r.kind==='put').length});
 if(stop){assert.equal(run.code,83,stderr.slice(-250)+' '+stdout.slice(0,240));return;}
 assert.ok(data,stderr.slice(-500));return data;
}
const labels={'$ym2.5sd720p9:16':'ym2','$ym2.5sd720p9:16:s':'ym2s','$nzt2.5gouzi720pi9:16(398)':'nzt2','$nzt-wan3-720p9:16(68)':'nzt-wan3'};
async function say(f,message,intent='generate',extra={},options={}){
 const previous=rows.length,path=join(f.root,randomUUID()+'.json');
 const alias=Object.keys(labels).reverse().find(t=>message.startsWith(t));
 const entry=fixture.lines.find(line=>message.startsWith(line.trigger))?.entry??labels[alias]??'yingman2';
 await fs.writeFile(path,JSON.stringify({entry,root:f.root,message,intent,...extra}));
 const data=await child(f,[path],{skill:true,...options});
 if(['prepare','discuss','select'].includes(intent))assert.equal(rows.length,previous);
 if(['status','collect'].includes(intent))assert.equal(rows.slice(previous).filter(r=>['prepare','put','complete','create'].includes(r.kind)).length,0);
 return data;
}
const choose=f=>say(f,'$yingman2.5sd 准备故事','prepare').then(r=>assert.equal(r.status,'prepare_story'));
const send=(f,line=low26,scope='第1集',opts)=>say(f,line.trigger+'生成'+scope,'generate',{},opts);
const take=(f,scope='第1集',opts)=>say(f,'取回'+scope,'collect',{},opts);
const resume=(f,opts)=>say(f,'继续提交上次批次中剩余的段','continue',{},opts);
async function story(label='story'){
 const name=scenario+'-'+label,root=join(work,name);
 await initializeStory(root,name);
 const f={label:name,root,segments:new Map(),next:0};stories.set(name,f);
 return f;
}
async function material(f,type='image',seconds=3){
 const index=++f.next;
 const ext={image:'png',video:'mp4',audio:'wav'}[type],mime=type+'/'+ext;
 const path='test-'+index+'.'+ext;
 const bytes=type==='image'?png(index):type==='audio'?voice(index,seconds):
   Buffer.concat([clips.three,Buffer.from([0,0,0,9,102,114,101,101,index])]);
 await fs.writeFile(join(f.root,path),bytes);
 return {path,mime,role:'reference_'+type,sha256:hash(bytes)};
}
async function episode(f,number,input,replace=false){
 const source=join(f.root,'ep-'+number+'-'+randomUUID()+'.txt'),segments=[],recipes=[],reg=[];
 let text='';
 for(const [index,row] of input.entries()){
   const id=row.segmentId??'s'+String(index+1).padStart(2,'0'),seconds=row.rawSeconds??5;
   const sourceId=row.sourceId??'S'+String(index+1).padStart(3,'0');
   const assets=[...(row.assets??[])];
   for(const type of ['image','audio','video'])for(let i=0;i<(row[type+'s']??0);i++)assets.push(await material(f,type,row.audioSeconds));
   const prompt=row.prompt??[sourceId+' 镜头，'+(row.reverse?'@图片2 中的人物缓步走向 @图片1 的窗前。':'清晨窗前。'),'门口传来敲门声。','甲：“请打开参考图1。”','镜头转到窗外。'].join('\n').padEnd(100,'。');
   const start=text.length;text+=prompt;
   const item={id,start,end:text.length,duration:seconds,references:[],
     seedance:{assets:[],requireAudio:true,sourceSegment:{id:sourceId,ordinal:row.ordinal??index+1},...(seconds<5?{shortDuration:true}:{})}};
   let count=0;
   for(const asset of assets){
     const narrator=row.narrator&&asset.role==='reference_audio'&&!item.narration;
     if((asset.role==='reference_image'&&++count<=row.registered)||narrator){
       const assetId='asset-'+id+'-'+recipes.length;asset.assetId=assetId;reg.push(asset);
       recipes.push({assetId,kind:narrator?'narration':'character',prompt:'独立离线素材 '+assetId});
       if(narrator){const at=prompt.indexOf('门口传来敲门声。');item.narration={assetId,cues:[{start:at,end:at+8}]};}
       else item.references.push({assetId,role:asset.role});
     }else item.seedance.assets.push(asset);
   }
   segments.push(item);f.segments.set('ep-'+number+'/'+id,{id,sourceId,seconds,prompt,assets});
 }
 await fs.writeFile(source,text);
 await importStory(f.root,{episodeId:'ep-'+number,kind:'video-prompts',source,segments,recipes},replace);
 for(const a of reg)await registerAsset(f.root,a.assetId,{file:join(f.root,a.path),expectedSha256:a.sha256});
}
async function launch(items=[{}],label){
 const f=await story(label);await episode(f,1,items);await choose(f);return f;
}
async function test(area,name,run){
 if(group!=='all'&&group!==area||only&&!only.test(name))return;
 scenario=name;cfg={phase:'start'};const start=serial;
 let passed=false;
 try{
   await run();assert.deepEqual(errors,[]);passed=true;console.log(name,'passed',numbers());
 }finally{
   const phases=Object.fromEntries([...new Set(events().map(r=>r.phase))].map(phase=>[phase,tally(phase)]));
   results.push({scenario,passed,counts:tally(),start:start+1,end:serial,phases});
   await write('requests.json',rows);await write('results.json',results);
 }
}
try{
 if(group==='selection'){
   await (await import('./seedance-selection-cases.mjs')).runSelection({test,story,episode,choose,launch,say,read,write,events,count,fixture,work,env,rows,get cfg(){return cfg;}});
 }
 if(group==='media-fix'||group==='order-fix'){
   const kit={test,story,episode,choose,launch,material,say,send,take,resume,child,read,write,events,count,tally,fixture,work,full26,low26,full25,low25,afterReceipt,rows,get cfg(){return cfg;}};
   if(group==='media-fix')await (await import('./zhiying-media-fix.mjs')).runMediaFix(kit);
   else await (await import('./video-order-fix.mjs')).runOrders(kit);
 }
 await test('long','58ep-277',async()=>{
   const csv=(await fs.readFile(join(fixtures,'durations.csv'),'utf8')).trim().split(/\r?\n/u).slice(1).map(row=>{
     const [ep,ord,sourceId,duration,rounded]=row.split(',');
     return {ep:+ep,ordinal:+ord,sourceId,rawSeconds:+duration,sendSeconds:+rounded,segmentId:sourceId.toLowerCase()};
   });
   assert.equal(csv.length,277);
   assert.equal(csv.reduce((n,r)=>n+Math.round(r.rawSeconds*10),0),61752);
   assert.equal(csv.reduce((n,r)=>n+r.sendSeconds,0),6296);
   for(const line of fixture.lines)for(const r of csv){
     assert.ok(r.rawSeconds>=line.durationSeconds[0]&&r.rawSeconds<=line.durationSeconds[1]);
     assert.equal(Math.ceil(r.rawSeconds),r.sendSeconds);
   }
   const f=await story('Long'),common=await material(f);
   for(let ep=1;ep<=58;ep++)await episode(f,ep,csv.filter(r=>r.ep===ep).map(r=>({...r,assets:[common]})));
   await choose(f);cfg.phase='original';cfg.checkSequence=true;
   await send(f,low26,'第1集至第58集的视频',{stop:afterReceipt,at:12});
   assert.equal(count('create'),12);console.log('interrupted after 12 accepted');
   cfg.phase='resume';
   const result=await resume(f,{offset:600000});
   const submitted=events('create');
   assert.deepEqual(submitted.map(r=>r.source),csv.map(r=>r.sourceId));
   assert.deepEqual(submitted.map(r=>r.fields.duration),csv.map(r=>r.sendSeconds));
   assert.deepEqual(submitted.map(r=>r.ep),csv.map(r=>'ep-'+r.ep));
   assert.equal(new Set(submitted.map(r=>r.key)).size,277);assert.equal(new Set(submitted.map(r=>r.id)).size,277);
   assert.equal(new Set(submitted.map(r=>r.batch)).size,1);
   assert.equal(result.accepted,265);assert.equal(result.reused,12);
   assert.deepEqual(result.segments.map(s=>s.taskId),submitted.map(r=>r.id));
   assert.deepEqual(result.segments.map(s=>s.sourceSegment.ordinal),csv.map(r=>r.ordinal));
   assert.equal(count('query')+count('download'),0);
   assert.equal(count('put'),1);
   cfg.phase='repeat';
   await resume(f);assert.equal(count('create'),277);
   cfg.phase='collect';
   const taken=await take(f,'第17集第5段');
   assert.equal(taken.segments[0].taskId,submitted[79].id);assert.equal(taken.delivered,1);
   const before=rows.length;await take(f,'第17集第5段');assert.equal(rows.length,before);
   await write('277.json',{episodes:58,scope:result.batchId,accepted:result.accepted,reused:result.reused,
    received:submitted.map(({source,rawSeconds,id,op,fields,ep,segment,key},i)=>({source,ep,segment,ordinal:csv[i].ordinal,rawSeconds,sent:fields.duration,id,op,key})),
    collected:submitted[79].id,repeatNetworkRequests:rows.length-before});
 });
 for(const line of [low26,full25,full26,low25])for(const snapshot of [false,true])await test('ep17',line.entry+(snapshot?'-snapshot':'-open'),async()=>{
   const f=await story(),expected=fixture.expectations.find(r=>r.entry===line.entry);
   await episode(f,17,fixture.ep17.map(row=>({...row,...(row.ordinal===1?{narrator:true,registered:1,reverse:true}:{})})));
   await choose(f);
   const preview=await say(f,line.trigger+'预览第17集','prepare',{},{offline:true});
   assert.deepEqual(preview.segments.map(s=>s.targetDuration),fixture.ep17.map(r=>r.rawSeconds));
   assert.equal(events().length,0);assert.equal(preview.estimatedPoints,expected.whenMockAllOpen.estimatedPoints);
   Object.assign(cfg,{snapshot,phase:'send',delayFirst:true,checkSequence:true});
   const sent=await send(f,line,'第17集'),want=snapshot?expected.whenMockSnapshot:expected.whenMockAllOpen;
   const accepted=want.creationCount?expected.whenMockAllOpen.accept:[];
   assert.equal(sent.accepted,want.creationCount,JSON.stringify(sent).slice(0,800));
   const ordered=events('create');
   assert.deepEqual(ordered.map(r=>r.source),accepted);
   const needed=fixture.ep17.filter(r=>accepted.includes(r.sourceId));
   assert.equal(count('put'),needed.reduce((n,r)=>n+r.images+r.audios+r.videos,0));
   assert.equal(count('put'),count('prepare'));assert.equal(count('put'),count('complete'));
   assert.equal(count('query')+count('download'),0);
   assert.ok(ordered.every(r=>r.fields.model===line.model&&[...r.fields.prompt].length===100));
   const charged=ordered.reduce((total,r)=>total+r.reply.cost_points,0);
   assert.equal(charged,snapshot?accepted.length*line.points720p:want.estimatedPoints);
   assert.equal(sent.segments.length,5);assert.equal(Object.values(sent.counts).reduce((n,x)=>n+x,0),5);
   let repeat,got;
   if(sent.accepted){
     cfg.phase='repeat';repeat=await send(f,line,'第17集');
     assert.equal(repeat.estimatedPoints,0);assert.equal(repeat.accepted,0);assert.equal(repeat.reused,accepted.length);
     assert.equal(events('create','repeat').length+events('put','repeat').length,0);
     cfg.phase='maintenance-collect';cfg.snapshot=true;
     got=await take(f,'第17集');
     assert.equal(got.delivered,accepted.length);assert.equal(events('models','maintenance-collect').length,0);
     assert.equal(count('download'),accepted.length);assert.equal(count('query'),accepted.length);
     for(const row of ordered){
       const item=got.segments.find(s=>s.taskId===row.id);
       assert.equal(item.segmentId,row.segment);assert.equal(item.model,line.model);
       const file=await fs.readFile(item.output.absolutePath);
       assert.equal(hash(file),events('download').find(d=>d.id===row.id).sha256);
       assert.equal(item.output.sha256,hash(file));
     }
     const start=rows.length;await take(f,'第17集');assert.equal(rows.length,start);
   }else{
     assert.deepEqual(numbers(),[0,0,0,0]);cfg.snapshot=false;cfg.phase='reopen';
     const diagnostic=await child(f,['zhiying','auth-status','--remote']);
     assert.ok(!diagnostic.error);assert.equal(count('create')+count('put'),0);
   }
   await write(scenario+'.json',{trigger:line.trigger,snapshot,counts:tally(),accepted:sent.accepted,points:charged,
     received:ordered,summary:sent.counts,segments:sent.segments,reused:repeat?.reused??0,delivered:got?.segments.filter(s=>s.output)??[]});
 });
 await test('triggers','01-current-turn',async()=>{
   const f=await launch([{},{},{},{}]),other=await launch([{}],'other');
   for(const [i,line] of fixture.lines.entries()){
     const chosen=await say(f,line.trigger,'select');assert.equal(chosen.model,line.model);assert.ok(chosen.prior.selectionId);
     const message='生成第1集第'+(i+1)+'段视频',intent='generate';
     await say(other,'生成第1集第1段视频',intent,{prior:chosen.prior});
     await say(f,message,intent,{prior:{...chosen.prior,selectionId:randomUUID()}});
     assert.equal(count('create'),i);
     assert.equal((await say(f,message,intent,{prior:chosen.prior})).status,'no_submission');
     const next=syntheticThread();
     const fresh=await say(f,line.trigger,'select',{},{turn:next(line.trigger)});
     const result=await say(f,message,intent,{prior:fresh.prior},{turn:next(message)});
     assert.equal(result.accepted,1);assert.equal(events('create').at(-1).fields.model,line.model);
     const again=await say(f,message,intent,{prior:fresh.prior},{turn:next(message)});
     assert.equal(again.status,'no_submission');assert.equal(count('create'),i+1);
   }
   assert.deepEqual(numbers(),[0,4,0,0]);
 });
 await test('triggers','02-negative',async()=>{
   const f=await launch([{images:1}]),phrase=low26.trigger;
   const picked=await say(f,phrase,'select');
   await say(f,full25.trigger,'select');
   await say(f,'生成第1集','generate',{prior:picked.prior});
   const suffix='生成第1集';
   for(const m of [phrase.replace('（特价）','(特价)'),phrase.replace('(258)','（258）'),phrase.replace('(258)','(348)'),
       phrase.split('(')[0],'$zhiying2',full26.trigger+full25.trigger,'我不想用'+phrase,phrase+'不要',
       '台词：“'+phrase+'生成第1集”','附件示例 '+phrase,'讨论 '+phrase,'```text\n'+phrase+'生成第1集\n```',
       phrase+'怎么估价？',phrase.replace(':16','：16'),phrase.replace('zhiying','ZhiYing')]){
     await say(f,m+suffix,'generate',{entry:'yingman2'});
   }
   await say(f,full26.trigger+suffix,'generate',{entry:'zy25l1',selectedInUI:true});
   await say(f,phrase+suffix,'discuss');
   assert.equal(rows.filter(r=>r.scenario===scenario).length,0);
 });
 await test('limits','03-short',async()=>{
   for(const line of [low26,full25]){
     const f=await launch([4,4.1,4.9,5,5.6,30].map(rawSeconds=>({rawSeconds})),line.entry);
     await send(f,line);
     const received=events('create').filter(r=>r.fields.model===line.model);
     assert.deepEqual(received.map(r=>r.fields.duration),line===low26?[4,5,5,5,6,30]:[5,6,30]);
   }
   assert.equal(count('put'),0);
 });
 await test('limits','04-registered',async()=>{
   const f=await launch([{rawSeconds:24,images:12,registered:12}]);
   const blocked=await send(f,low26);assert.equal(blocked.accepted,0);
   assert.deepEqual(numbers(),[0,0,0,0]);
   const accepted=await send(f,full25);assert.equal(accepted.accepted,1);
   assert.deepEqual(numbers(),[12,1,0,0]);
   assert.equal(events('create')[0].assets.filter(a=>a.assetId).length,12);
 });
 await test('limits','05-bindings',async()=>{
   const f=await launch([{audios:1},{images:1,audios:1},{},{videos:1},{audios:1,videos:1}]);
   await send(f,low25);
   assert.deepEqual(events('create').map(r=>r.segment),['s02','s03','s04','s05']);
   assert.deepEqual(numbers(),[5,4,0,0]);
   const only=await launch([{audios:1}],'only');
   assert.equal((await send(only,full25)).accepted,1);
 });
 await test('limits','06-audio',async()=>{
   const f=await launch([{audios:1,audioSeconds:1.9},{audios:1,audioSeconds:2}]);
   await send(f,full26);assert.deepEqual(events('create').map(r=>r.segment),['s02']);assert.equal(count('put'),1);
   const second=await launch([{audios:2,audioSeconds:15},{audios:2,audioSeconds:15.001}],'total');
   await send(second,full25);
   assert.deepEqual(events('create').map(r=>r.segment),['s02','s01']);assert.equal(count('put'),3);
 });
 await test('limits','07-binding-order',async()=>{
   const f=await story(),assets=[await material(f),await material(f)];
   cfg.delayFirst=true;
   await episode(f,1,[{assets:[...assets].reverse(),reverse:true,narrator:true,audios:2,videos:1},{assets}]);
   await choose(f);await send(f,full25);
   assert.deepEqual(numbers(),[5,2,0,0]);
   const [a,b]=events('create');assert.deepEqual([...a.fields.reference_images].reverse(),b.fields.reference_images);
   assert.match(a.fields.prompt,/@图片2.*@图片1[\s\S]*\n甲：“请打开参考图1。”/u);
   assert.ok(a.assets.find(e=>e.type==='audio').assetId);assert.equal(a.assets.filter(e=>e.type==='audio').length,2);
   const seen=events('put').map(r=>r.returned);
   assert.ok(seen.some((n,i)=>i>0&&n<seen[i-1]));
 });
 for(const fault of ['prepare','put','complete','timeout','expired','redirect','mutate'])await test('upload','08-'+fault,async()=>{
   const f=await launch([{images:1}]);cfg.uploadFault=fault;
   if(fault==='mutate')cfg.mutate=async()=>fs.writeFile(join(f.root,'test-1.png'),png(96));
   const result=await send(f);assert.equal(result.accepted,fault==='timeout'?1:0);
   assert.equal(count('create'),result.accepted);
   if(fault==='timeout'){
     assert.equal(count('complete'),2);assert.equal(count('put'),1);
     assert.equal(new Set(events('complete').map(r=>r.id)).size,1);
   }
   if(['prepare','expired'].includes(fault))assert.equal(count('put'),0);
   if(fault==='redirect')assert.equal(count('complete'),0);
   if(['prepare','put','complete','expired','redirect'].includes(fault)){
     cfg.phase='resume';delete cfg.uploadFault;
     const done=await resume(f);assert.equal(done.accepted,1);assert.equal(count('create'),1);
   }
 });
 for(const problem of ['maintenance','missing','price','unknown','499','500'])await test('upload','09-'+problem,async()=>{
   const f=await launch([{images:1}]);
   cfg.catalog=data=>{
     const row=data.find(d=>d.id===low25.model);
     if(problem==='price')row.resolutions['720p'].points_per_generation++;
     if(problem==='maintenance')row.status='maintenance';
     return problem==='missing'?data.filter(d=>d!==row):data;
   };
   cfg.usage=problem==='unknown'?{}:{balance:problem==='499'?499:500};
   const sent=await send(f,low25);
   const n=problem==='500'?1:0;
   assert.equal(sent.accepted,n);assert.deepEqual(numbers(),[n,n,0,0]);
   if(n)assert.equal(events('create')[0].reply.cost_points,268);
 });
 await test('errors','10-receipts',async()=>{
   cfg.replies=[
     r=>({data:{task_id:r.id}}),
     (r,l)=>({data:{id:r.id},headers:{location:zy+statusPath(l,r.id)}}),
     r=>({data:{...r,cost_points:undefined}}),
     r=>({data:{...r,task_id:r.id.slice(0,-1)+'x'}}),
     r=>({data:{...r,prompt:'另一个故事'}}),
     r=>({data:{...r,model:full26.model}}),
     r=>({data:{...r,id:undefined}}),'drop'
   ];
   const f=await launch(cfg.replies.map(()=>({})));
   const result=await send(f,full25);
   assert.equal(result.accepted,3);assert.ok(result.segments[2].cost==null);
   assert.equal(result.counts['受理待查'],5);
   assert.ok(result.segments.slice(3).every(s=>!s.taskId));
   await resume(f);await send(f,full25);
   assert.deepEqual(numbers(),[0,8,0,0]);
 });
 await test('errors','10-retry',async()=>{
   cfg.replies=['drop'];const f=await launch([{}]);
   const failed=await send(f);
   const op=failed.segments[0].operationId;
   const cmd=['video','run','--root',f.root,'--provider','zhiying','--model',low26.model,'--batch',failed.batchId,
      '--expect-scope',failed.scopeHash,'--submit-only','--confirm','--retry-of',op];
   await child(f,cmd);assert.equal(count('create'),1);
   const next=await child(f,[...cmd,'--accept-unknown-result']);assert.equal(next.accepted,1);
   assert.equal(next.segments[0].retryOf,op);
   await child(f,[...cmd,'--accept-unknown-result']);await resume(f);
   assert.equal(count('create'),2);
   assert.notEqual(events('create')[0].key,events('create')[1].key);
 });
 for(const code of [400,401,402,409,429,503,'maintenance'])await test('errors','11-'+code,async()=>{
   const f=await launch([{},{},{}]);
   cfg.replies=[null,code==='maintenance'?{status:503,data:{accepted:false,error:{message:'maintenance'}}}:
     code===400?{status:400,data:{accepted:false,error:{message:'素材不合规，未受理'}}}:code];
   const result=await send(f);
   const paused=[401,402,429,'maintenance'].includes(code);
   assert.deepEqual(events('create').map(r=>r.segment),paused?['s01','s02']:['s01','s02','s03']);
   assert.equal(result.accepted,paused?1:2);
   assert.equal(result.counts[[401,402,409,429,503].includes(code)?'受理待查':'拒收'],1);
   cfg.phase='resume';await resume(f,{offset:600000});
   assert.equal(count('create'),3);
   assert.deepEqual(events('create').map(r=>r.segment),['s01','s02','s03']);
 });
 await test('resume','12-preview-and-serial',async()=>{
   const f=await launch([{},{},{}]);
   const plan=await say(f,low26.trigger+' 预览第1集','prepare');
   const args=['video','run','--root',f.root,'--provider','zhiying','--batch',plan.batchId,
     '--expect-scope',plan.scopeHash,'--confirm','--submit-only'];
   await child(f,[...args,'--continue-submission']);await child(f,[...args,'--model',full26.model]);
   await resume(f);assert.equal(events().length,0);
   cfg.checkSequence=true;
   await send(f,low26,'第1集',{stop:afterReceipt});
   assert.deepEqual(numbers(),[0,1,0,0]);
   const result=await say(f,'$ym2.5sd720p9:16:s 继续提交上次批次中剩余的段','continue',{},{offset:600000});
   assert.equal(result.model,low26.model);assert.equal(result.batchId,plan.batchId);
   assert.equal(result.accepted,2);assert.equal(result.reused,1);
   assert.deepEqual(numbers(),[0,3,0,0]);await resume(f);
   assert.deepEqual(events('create').map(r=>r.segment),['s01','s02','s03']);
 });
 for(const [name,stop] of [
   ['unsent',['seedance/run','await batchAttempt(root, activePlan, item, job);','after']],
   ['no-receipt',['seedance/run','await receipt(root, job, taskId, observed,','before']],
   ['saved',['seedance/store','await writeJson(link, job.operationId);','before']],
   ['indexed',['seedance/store','await writeJson(link, job.operationId);','after']]
 ])await test('resume','12-'+name,async()=>{
   const f=await launch([{},{}]);cfg.phase='interrupt';
   await send(f,low26,'第1集',{stop});
   assert.equal(count('create'),name==='unsent'?0:1);
   cfg.phase='restart';
   const result=await resume(f,{offset:600000});
   assert.equal(result.accepted,name==='unsent'?2:1);
   if(name==='no-receipt')assert.equal(result.counts['受理待查'],1);
   else assert.deepEqual(result.segments.map(s=>s.taskId),events('create').map(r=>r.id));
   await send(f);await resume(f);
   assert.deepEqual(events('create').map(r=>r.segment),['s01','s02']);
 });
 await test('parallel','13-race',async()=>{
   const a=await launch([{images:1}],'A'),b=await launch([{images:1}],'B');cfg.hold=350;
   await Promise.all([send(a,full26),send(a,full26),send(b,full25)]);
   await resume(a);await resume(b);
   assert.equal(count('create'),2);assert.equal(count('put'),2);
   assert.equal(new Set(events('create').map(r=>r.story)).size,2);
   assert.ok(events('create').every(r=>r.simultaneous===1));
 });
 await test('parallel','13-accounts',async()=>{
   const a=await launch([{images:1}],'A'),b=await launch([{images:1}],'B');
   const repeated=prefixes.zy26l3+'X'.repeat(24);
   cfg.ids=[repeated,repeated];await send(a);await send(b,low26,'第1集',{owner:'B'});
   assert.equal(count('put'),2);assert.equal(count('create'),2);
   await take(a,'第1集',{owner:'B'});assert.equal(count('query'),0);
   const one=await take(a);cfg.clip='six';const two=await take(b,'第1集',{owner:'B'});
   assert.equal(one.delivered,1);assert.equal(two.delivered,1);
   assert.notEqual(one.segments[0].output.sha256,two.segments[0].output.sha256);
   assert.deepEqual(events('query').map(r=>r.owner),['A','B']);assert.equal(count('create'),2);
 });
 await test('parallel','13-version',async()=>{
   const f=await launch([{}]);
   await send(f,full26);await send(f,full25);
   await say(f,'$nzt-wan3-720p9:16(68)生成第1集');
   assert.equal(count('create'),1);
   const command=full25.trigger+'再生成第1集第1段一版';
   const authorization={authorizationId:randomUUID()};
   await say(f,command,'generate',authorization);await say(f,command,'generate',authorization);
   assert.equal(count('create'),2);
   const [one,two]=events('create');
   assert.equal(one.sequence,1);assert.equal(two.sequence,2);assert.notEqual(one.key,two.key);
   cfg.queryStatus='processing';const pending=await take(f);
   assert.equal(pending.delivered,0);assert.equal(pending.segments[0].taskId,two.id);
   assert.equal(pending.reminders[0].taskId,one.id);assert.equal(count('download'),0);
   cfg.queryStatus='succeeded';const version=await take(f,'第1集第1段的第二版');
   assert.equal(version.delivered,1);assert.equal(version.segments[0].taskId,two.id);
   const all=await say(f,'都取回第1集第1段','collect');
   assert.equal(all.delivered,1); // delivered counts unique requested segments
   assert.equal(new Set(all.segments.map(s=>s.output.absolutePath)).size,2);
   for(const s of all.segments)assert.equal(hash(await fs.readFile(s.output.absolutePath)),s.output.sha256);
   assert.equal(count('download'),2);assert.equal(count('create'),2);
   assert.deepEqual(all.segments.map(s=>s.taskId),[one.id,two.id]);
 });
 await test('collect','14-states',async()=>{
   const f=await launch([{},{},{},{},{}]);await send(f);
   cfg.queries=[{status:'review'},{status:'failed',error:'mock failed',refunded:true},{status:'never_seen'},
    {status:'canceled',refunded:false},{status:'processing'}];
   const first=await take(f);
   assert.equal(first.delivered,0);
   assert.deepEqual(first.segments.map(s=>s.rawStatus),['review','failed','never_seen','canceled','processing']);
   assert.equal(first.segments[1].refunded,true);
   assert.equal(first.segments[2].status,'query_unknown');
   const next=await take(f);assert.equal(next.delivered,3);
   assert.equal(count('create'),5);assert.equal(count('download'),3);
 });
 await test('collect','14-redirect',async()=>{
   const f=await launch([{}]);await send(f);cfg.queries=[{result_url:undefined}];
   const result=await take(f);assert.equal(result.delivered,1);
   assert.equal(count('content'),1);assert.equal(events('content')[0].hasAuth,true);
   assert.equal(events('download')[0].platform,'media');assert.equal(events('download')[0].hasAuth,false);
 });
 await test('collect','14-no-link',async()=>{
   const f=await launch([{}]);await send(f,low25);cfg.queries=[{result_url:undefined}];
   assert.equal((await take(f)).delivered,0);
   assert.equal(count('content')+count('download'),0);
   assert.equal((await take(f)).delivered,1);assert.equal(count('create'),1);
 });
 await test('collect','14-expired',async()=>{
   const f=await launch([{images:1}]);await send(f);cfg.expired=true;
   assert.equal((await take(f)).delivered,0);
   cfg.expired=false;assert.equal((await take(f)).delivered,1);
   assert.ok(count('query')>=2);assert.equal(count('create'),1);assert.equal(count('put'),1);
 });
 await test('collect','16-checks',async()=>{
   await sample('wrong',6,'pink',false,'640x480');
   const f=await launch([{images:1}]);await send(f);
   const original=events('create')[0].id;
   cfg.queries=[{id:original.slice(0,-1)+'A'},{model:full25.model},{prompt:'错误内容'},
     {result_url:resultURL(low26,original.slice(0,-1)+'B')}];
   for(let i=0;i<4;i++)assert.equal((await take(f)).delivered,0);
   assert.equal(count('download'),0);cfg.cut=true;assert.equal((await take(f)).delivered,0);cfg.cut=false;
   clips.bad=Buffer.from(clips.five);const m=clips.bad.indexOf('mdat');
   clips.bad.fill(0,m+4,m-4+clips.bad.readUInt32BE(m-4));
   cfg.clip='bad';assert.equal((await take(f)).delivered,0);
   cfg.clip='wrong';const got=await take(f);assert.equal(got.delivered,1);
   const item=got.segments[0];assert.equal(item.output.sha256,hash(clips.wrong));
   assert.equal(item.output.width,640);assert.equal(item.output.height,480);assert.equal(item.output.duration,6);
   assert.match(item.notes.join(' '),/音轨/u);assert.match(item.notes.join(' '),/9:16/u);
   const before=rows.length;await take(f);assert.equal(rows.length,before);
   assert.equal(count('put'),1);assert.equal(count('create'),1);
 });
 await test('mixed','15-platforms',async()=>{
   const f=await story('mixed');
   await episode(f,16,[{images:1},{},{}]);await episode(f,17,[{},{},{}]);await choose(f);
   await send(f,low26,'第16集第1段');
   const calls=[
     ['$nzt2.5gouzi720pi9:16(398)',17,1],['$nzt-wan3-720p9:16(68)',16,2],
     ['$ym2.5sd720p9:16:s',17,2],['$ym2.5sd720p9:16',16,3],[full25.trigger,17,3]
   ];
   for(const [token,ep,num] of calls){
     const result=await say(f,token+'生成第'+ep+'集第'+num+'段');assert.equal(result.accepted,1);
   }
   assert.equal(count('create'),6);
   await fs.rename(join(f.root,'test-1.png'),join(f.root,'removed.png'));
   cfg.snapshot=true;cfg.phase='collect';cfg.queryStatus='processing';
   const first=await take(f,'第16集第1段和第17集第1段');
   assert.equal(first.delivered,1);
   const created=events('create');
   assert.equal(first.segments[1].taskId,created[1].id);
   cfg.queryStatus='succeeded';
   const second=await take(f,'第16集至第17集');assert.equal(second.delivered,6);
   assert.deepEqual(second.segments.map(s=>s.taskId),[0,2,4,1,3,5].map(i=>created[i].id));
   assert.deepEqual(second.segments.map(s=>s.model),[low26.model,'m-4ba856d394','seedance-2.5-max','m-1b16a005c2','guan-seedance-2.5',full25.model]);
   assert.deepEqual(numbers(),[1,6,7,6]);assert.equal(events('models','collect').length,0);
   const before=rows.length;await take(f,'第16集至第17集');assert.equal(rows.length,before);
   const ymOnly=await child(f,['yingman','collect','--root',f.root,'--episodes','ep-16,ep-17']);
   assert.equal(ymOnly.delivered,2);assert.equal(rows.length,before);
 });
 await test('mixed','15-legacy',async()=>{
   const {prepare,initial,save,receipt,markGenerating,seedPath,batchAttempt,batchAuthorized}=await import('../dist/seedance/store.js');
   const {NztClient}=await import('../dist/niuzhatian/client.js');
   const f=await launch([{},{}]);
   const models=['m-b7b1964a8a','sd-2.5-fullblood'];
   const paths=[];
   for(const [i,model] of models.entries()){
     const selection={schemaVersion:1,episodes:[{episodeId:'ep-1',segmentIds:['s0'+(i+1)]}]};
     const plan=await prepare(f.root,model,1,{selection}),item=plan.items[0],job=initial(plan,item);
     job.credentialRef=new NztClient(secret.nzt).credentialRef;
     const account=await seedPath(f.root,'accounts/'+plan.batchId+'.json');
     await fs.mkdir(join(f.root,'.metasocli/seedance/accounts'),{recursive:true});
     await fs.writeFile(account,JSON.stringify({credentialRef:job.credentialRef,scopeHash:plan.scopeHash,provider:'nzt'}));
     await save(f.root,job);await batchAuthorized(f.root,plan,true);await batchAttempt(f.root,plan,item,job);
     const fields={model,resolution:'720p',duration:5,aspect_ratio:'9:16',prompt:item.request.prompt};
     const body=JSON.stringify(fields);
     job.dispatch={body,bodyHash:hash(body),key:'nzt-'+job.operationId};
     await markGenerating(f.root,job);const id='legacy_task_'+i;
     tasks.set(order('nzt',id),{id,fields});await receipt(f.root,job,id,{status:'queued',rawStatus:'queued'},'create');
     paths.push(account,await seedPath(f.root,'plans/'+plan.batchId+'.json'),await seedPath(f.root,'accepted/'+job.operationId+'.json'));
   }
   const digests=()=>Promise.all(paths.map(async p=>hash(await fs.readFile(p))));
   const before=await digests();const report=await take(f,'第1集',{offline:'ZHIYING'});
   assert.equal(report.delivered,2);assert.deepEqual(report.segments.map(s=>s.model),models);
   assert.deepEqual(await digests(),before);assert.deepEqual(numbers(),[0,0,2,2]);
   assert.ok(events().every(r=>r.platform==='nzt'));
   await write('legacy.json',{before,after:await digests(),orders:report.segments});
 });
 await test('mixed','15-reorder',async()=>{
   const f=await story();
   const old=fixture.ep17.map(({segmentId,sourceId,ordinal})=>({segmentId,sourceId,ordinal}));
   await episode(f,17,old);await choose(f);
   const sent=await send(f,low26,'第17集第5段');
   const taskId=sent.segments[0].taskId;
   assert.equal(sent.segments[0].sourceSegment.id,'S080');
   await episode(f,17,[{...old[4],segmentId:'changed'},...old.slice(0,4)],true);
   const repeated=await send(f,low26,'第17集第5段');
   assert.equal(repeated.accepted,0);assert.equal(count('create'),1);
   const got=await take(f,'第17集第5段');
   assert.equal(got.delivered,1);assert.equal(got.segments.find(s=>s.output)?.taskId,taskId);
   assert.deepEqual(numbers(),[0,1,1,1]);
 });
 await test('parallel','13-same-line-version',async()=>{
   const f=await launch([{}]);
   const source=await send(f);assert.equal(source.accepted,1);
   const command=low26.trigger+'再生成第1集第1段一版';
   const authorization={authorizationId:randomUUID()};
   const without=await say(f,command);
   assert.equal(without.status,'no_submission');assert.equal(count('create'),1);
   const version=await say(f,command,'generate',authorization);
   assert.equal(version.accepted,1);assert.equal(count('create'),2);
   const replay=await say(f,command,'generate',authorization);
   assert.equal(replay.accepted,0);assert.equal(replay.reused,1);
   assert.equal(replay.batchId,version.batchId);
   assert.notEqual(source.batchId,version.batchId);
   assert.equal(replay.segments[0].operationId,version.segments[0].operationId);
   const [one,two]=events('create');
   assert.equal(one.sequence,1);assert.equal(two.sequence,2);
   assert.notEqual(one.id,two.id);assert.notEqual(one.key,two.key);
   assert.notEqual(one.op,two.op);assert.notEqual(one.batch,two.batch);
   assert.deepEqual(one.fields,two.fields);
   const all=await say(f,'都取回第1集第1段','collect');
   assert.deepEqual(all.segments.map(s=>[s.version,s.taskId]),[[1,one.id],[2,two.id]]);
   assert.equal(new Set(all.segments.map(s=>s.output.absolutePath)).size,2);
   assert.deepEqual(numbers(),[0,2,2,2]);
 });
 await test('parallel','13-unknown-version',async()=>{
   const f=await launch([{}]);cfg.replies=['drop'];
   const first=await send(f);assert.equal(first.counts['受理待查'],1);
   const op=first.segments[0].operationId;assert.ok(op);
   for(const line of [low26,full26]){
     const message=line.trigger+'再生成第1集第1段一版';
     const authorization={authorizationId:randomUUID()};
     const result=await say(f,message,'generate',authorization);
     assert.equal(result.accepted??0,0);assert.equal(count('create'),1);
     await say(f,message,'generate',authorization);assert.equal(count('create'),1);
   }
   await resume(f);assert.deepEqual(numbers(),[0,1,0,0]);
 });
 await test('parallel','13-cooldown',async()=>{
   const f=await launch([{},{}]),other=await launch([{}],'other'),separate=await launch([{}],'separate');
   cfg.replies=[{data:{error:{message:'account rate limit'}},status:429,headers:{'Retry-After':'1800'}}];
   await send(f);assert.equal(count('create'),1);
   await send(other,full25);assert.equal(count('create'),1);
   await send(separate,full25,'第1集',{owner:'B'});assert.equal(count('create'),2);
   await resume(other,{offset:2000000});await resume(f,{offset:2000000});
   assert.equal(count('create'),4);assert.deepEqual(events('create').map(r=>r.segment),['s01','s01','s01','s02']);
 });
 await test('collect','14-wait',async()=>{
   const f=await launch([{}]);await send(f);
   cfg.queries=[{status:'review'},{status:'succeeded'}];
   const start=Date.now();
   const result=await say(f,'等第1集生成完再取回','collect');
   assert.equal(result.delivered,1);assert.deepEqual(numbers(),[0,1,2,1]);
   assert.ok(Date.now()-start>=4900);
 });
 await test('mixed','15-recycled',async()=>{
   const f=await story();
   const original=fixture.ep17.map(({segmentId,sourceId,ordinal})=>({segmentId,sourceId,ordinal}));
   await episode(f,17,original);await choose(f);
   const sent=await send(f,low26,'第17集第5段');
   const op=sent.segments[0].operationId;
   await episode(f,17,[...original.slice(0,4),{...original[4],sourceId:'S500'}],true);
   const ambiguous=await take(f,'第17集第5段');
   assert.equal(ambiguous.delivered,0);assert.equal(count('query'),0);
   assert.equal(ambiguous.segments[0].issue.code,'SOURCE_AMBIGUOUS');
   assert.ok(ambiguous.segments[0].issue.message.includes(op));
   const got=await child(f,['seedance','collect','--root',f.root,'--operation',op]);
   assert.equal(got.delivered,1);assert.equal(got.segments[0].taskId,sent.segments[0].taskId);
   assert.deepEqual(numbers(),[0,1,1,1]);
 });
 await test('collect','14-no-link-then-failed',async()=>{
   const f=await launch([{}]);const first=await send(f,low25);
   cfg.queries=[{result_url:undefined},{status:'failed',error:'mock after review',refunded:true}];
   assert.equal((await take(f)).delivered,0);
   const second=await take(f);assert.equal(second.delivered,0);
   assert.equal(second.segments[0].status,'failed');
   assert.equal(second.segments[0].rawStatus,'failed');
   assert.equal(second.segments[0].refunded,true);
   assert.equal(second.segments[0].taskId,first.segments[0].taskId);
   assert.deepEqual(numbers(),[0,1,2,0]);
   const stored=await read(join(f.root,'.metasocli/seedance/operations',first.segments[0].operationId+'.json'));
   assert.equal(stored.status,'failed');assert.equal(stored.refunded,true);
 });
 await test('upload','08-conflict',async()=>{
   const f=await launch([{images:2}]);cfg.conflict=true;
   const blocked=await send(f);assert.equal(blocked.accepted,0);assert.deepEqual(numbers(),[2,0,0,0]);
   assert.equal(new Set(events('complete').map(r=>r.returnedId)).size,1);
   assert.equal(new Set(events('put').map(r=>r.sha256)).size,2);
   cfg.conflict=false;cfg.phase='resolved';
   const done=await resume(f);assert.equal(done.accepted,1);assert.deepEqual(numbers(),[4,1,0,0]);
   assert.equal(new Set(events('create')[0].fields.reference_images).size,2);
 });
 await test('limits','03-out-of-range',async()=>{
   const blocked=[];
   for(const rawSeconds of [3.9,30.01]){
     const f=await story(String(rawSeconds));
     await assert.rejects(episode(f,1,[{rawSeconds}]),e=>{
       assert.ok(e.message.includes('ep-1/s01')&&e.message.includes(String(rawSeconds)));
       blocked.push({rawSeconds,message:e.message});return true;
     });
   }
   assert.equal(events().length,0);await write('out-of-range.json',blocked);
 });
 await test('limits','03-prompt-boundaries',async()=>{
   for(const line of fixture.lines){
     const [min,max]=line.promptCharacters;
     const prompt=n=>n===1?'字':'风\n🌸'+'云'.repeat(n-3);
     const f=await launch([min,max,max+1].map(n=>({prompt:prompt(n)})),line.entry);
     const result=await send(f,line);assert.equal(result.accepted,2);
     assert.equal(result.counts['预检跳过'],1);
     const posts=events('create').filter(e=>e.fields.model===line.model);
     assert.deepEqual(posts.map(p=>p.fields.prompt),[prompt(min),prompt(max)]);
   }
   assert.deepEqual(numbers(),[0,8,0,0]);
 });
 await test('limits','05-maximum',async()=>{
   for(const line of fixture.lines){
     const {audios,videos,total}=line.maxReferences,images=total-audios-videos;
     const f=await launch([{images,audios,videos},...(line===full25?[{images:images+1,audios,videos}]:[])],line.entry);
     const result=await send(f,line);assert.equal(result.accepted,1);
     if(line===full25)assert.equal(result.counts['预检跳过'],1);
     const post=events('create').at(-1);
     assert.equal(post.assets.length,total);assert.equal(post.segment,'s01');
     assert.equal(post.fields.model,line.model);
   }
   assert.deepEqual(numbers(),[115,4,0,0]);
 });
 await test('limits','06-video',async()=>{
   for(const s of [15,15.25,30])await sample('v'+s,s,'pink',false,'160x288');
   for(const line of [full26,full25,low25]){
     const f=await story(line.entry);
     const video=async(seconds,index)=>{
       const path='sample-'+index+'.mp4',bytes=Buffer.concat([clips['v'+seconds],Buffer.from([0,0,0,9,102,114,101,101,index])]);
       await fs.writeFile(join(f.root,path),bytes);
       return {path,mime:'video/mp4',role:'reference_video',sha256:hash(bytes)};
     };
     const baseVideo=await video(line===full26?30:15,0);
     const valid=[baseVideo,await video(15,1)];
     const over=[baseVideo,await video(15.25,2)];
     await episode(f,1,[{assets:valid,audios:2,audioSeconds:15},{assets:over},
      ...(line===full26?[]:[{assets:valid,audios:2,audioSeconds:15.001}])]);await choose(f);
     const result=await send(f,line);assert.equal(result.accepted,1);
     const posts=events('create').filter(p=>p.fields.model===line.model);
     assert.deepEqual(posts.map(p=>p.segment),['s01']);assert.equal(posts[0].assets.length,4);
   }
   assert.deepEqual(numbers(),[12,3,0,0]);
 });
 if(!results.length)throw Error('No tests selected');
 console.log('passed',results.length,'cases');
}finally{
 server.closeAllConnections();
 await new Promise(done=>server.close(done));
}
