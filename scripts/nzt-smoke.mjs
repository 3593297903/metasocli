// Isolated real CLI children. The preload only redirects HTTP, advances time or interrupts a process.
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {execFile,execFileSync,spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import * as fs from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import {initializeStory,importStory} from '../dist/core/project.js';
import {sha256Hex as hash} from '../dist/storage/canonical.js';
import {NZT,NZT_WAN3 as WAN,YM,YM_SECONDS} from '../dist/seedance/request.js';
import {png} from './image-workflow-fixture.mjs';
import {seedanceEntries} from './seedance-skill.mjs';
import {syntheticThread,withSyntheticTurns} from './seedance-turn-fixture.mjs';

const base=resolve(process.argv[2]??'.work/nzt'),mode=process.argv[3]??'all';
delete process.env.CODEX_THREAD_ID;
await fs.mkdir(base,{recursive:true});
const work=await fs.mkdtemp(join(base,'nzt-'));
console.log(work);
const token=seedanceEntries.nzt2.trigger,ym=seedanceEntries.ym2.trigger,sec=seedanceEntries.ym2s.trigger;
const legacyToken='$nzt2.5tt720p9:16(350)',legacyTT='sd-2.5-fullblood';
const wan=seedanceEntries['nzt-wan3'].trigger;
const key='nzt-'+randomUUID(),other='nzt-'+randomUUID(),ymKey=randomUUID();
const write=(name,x)=>fs.writeFile(join(work,name),JSON.stringify(x,null,2));
const logs=[],reports=[],orders=new Map(),faults=[];
const timeout=ms=>new Promise(done=>setTimeout(done,ms));
const caps={id:NZT,type:'video',resolutions:['720p'],aspect_ratios:['9:16'],durations:{min:5,max:30},
  references:{images:30,audios:10,videos:10},modes:['reference'],price:{unit:'per_task',by_resolution:{'720p':415}}};
const wanCaps={...caps,id:WAN,modes:undefined,durations:{min:5,max:15},references:{images:10,audios:5,videos:5},price:{unit:'per_task',by_resolution:{'720p':68}}};
let c={},name='start',tick=0;
const clips={};
function sample(label,frames,color,rate=24){
 const path=join(work,label+'.mp4');
 execFileSync(process.env.METASOCLI_FFMPEG??'ffmpeg',['-nostdin','-v','error','-filter_threads','1','-f','lavfi','-i','color=c='+color+':s=720x1280:r='+rate+':d='+Math.floor(frames*1000/rate)/1000,
  '-f','lavfi','-i','sine=duration=30:sample_rate=16000','-frames:v',String(frames),'-c:v','libx264','-preset','ultrafast','-threads','2','-c:a','aac',path],{windowsHide:true});
}
// The installation probe only needs an image, and the long batch never downloads.
if(mode!=='install'&&mode!=='long'){
for(const [label,n,color] of [['5',120,'blue'],['long',721,'green'],['other',120,'red']]){
 sample(label,n,color);clips[label]=await fs.readFile(join(work,label+'.mp4'));
}
if(mode==='wan'||mode==='all'){
 sample('over',376,'yellow',25);clips.over=await fs.readFile(join(work,'over.mp4'));
}
clips.bad=Buffer.from(clips[5]);
const m=clips.bad.indexOf('mdat');clips.bad.fill(0,m+4,m-4+clips.bad.readUInt32BE(m-4));
}
const audio=mode==='install'||mode==='long'?undefined:execFileSync(process.env.METASOCLI_FFMPEG??'ffmpeg',['-nostdin','-v','error','-f','lavfi','-i','sine=duration=1','-f','wav','pipe:1'],{windowsHide:true});
const server=createServer((req,res)=>receive(req,res).catch(e=>{faults.push(e.message);res.destroy();}));
async function receive(req,res){
 const url=new URL(req.url,'http://localhost'),p=url.pathname,provider=req.headers['x-mock-provider'];
 const tt=provider==='nzt';
 if(req.headers.authorization!=='Bearer '+(tt?(c.other?other:key):ymKey))throw Error('credential isolation');
 const parts=[];for await(const part of req)parts.push(part);
 const buf=Buffer.concat(parts),kind=p==='/v1/media'?'upload':req.method==='POST'?'create':p.endsWith('/content')?'download':p==='/v1/models'?'models':p==='/v1/balance'?'balance':'query';
 const row={name,phase:c.phase,provider,kind,path:req.url,at:++tick};
 logs.push(row);
 const json=(data,status=200)=>{row.http=status;res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(data));};
 if(kind==='models')return json({data:c.models??[caps,wanCaps]});
 if(kind==='balance')return json({balance:c.balance??10000});
 if(kind==='upload'){
   const type=url.searchParams.get('type'),file=url.searchParams.get('name'),id=c.mediaId?.(hash(buf))??'asset:'+tick;
   Object.assign(row,{type,file,id,sha256:hash(buf),mime:req.headers['content-type'],bytes:buf.length});
   if(c.delayed&&file==='ref-01.png')await timeout(200);
   row.returned=++tick;
   if(c.failFile===file)return json({error:{message:'upload failed'}},500);
   await c.afterUpload?.(row);
   return json({type,id});
 }
 if(kind==='create'){
   let fields;
   if(tt){
     assert.equal(p,'/v1/generations');assert.equal(req.headers['content-type'],'application/json');
     fields=JSON.parse(buf);row.key=req.headers['idempotency-key'];assert.match(row.key,/^nzt-[\da-f-]{36}$/u);
     if(c.root){
       const op=row.key.slice(4);
       const job=JSON.parse(await fs.readFile(join(c.root,'.metasocli','seedance','operations',op+'.json'),'utf8'));
       assert.equal(job.dispatch.key,row.key);assert.equal(job.dispatch.body,buf.toString());
       assert.equal(job.model,fields.model);assert.equal(job.status,'submitting');assert.equal(job.dispatch.bodyHash,hash(buf));
       row.beforePost={op,batch:job.planId,ep:job.episodeId,segment:job.segmentId,sequence:job.generation.sequence,sha256:job.dispatch.bodyHash};
     }
     assert.equal(fields.model,c.expected??NZT);assert.equal(fields.aspect_ratio,'9:16');assert.equal(fields.resolution,'720p');
     for(const ref of fields.media??[])assert.deepEqual(Object.keys(ref).sort(),['id','type']);
     for(const k of Object.keys(fields))assert.ok(['model','aspect_ratio','resolution','duration','prompt','media','generation_mode'].includes(k));
   }else{
     assert.equal(p,'/v1/videos');
     const form=await new Response(buf,{headers:{'content-type':req.headers['content-type']}}).formData();
     fields=Object.fromEntries([...form].filter(([,v])=>typeof v==='string'));
   }
   row.fields=fields;
   const problem=c.reply?.shift(),id=c.ids?.shift()??'task_'+row.at;
   const receipt={id,model:fields.model,type:'video',cost:fields.model===WAN?74:412,status:'queued'};
   if(problem==='drop'){row.disconnected=true;res.destroy();return;}
   if(typeof problem==='number')return json({...([400,429].includes(problem)?{accepted:false}:{}),error:{message:'拒收 '+key+' https://example.invalid/private'}},problem);
   if(problem){row.receipt={...receipt,...problem};return json(row.receipt);}
   row.id=id;orders.set(provider+id,fields);
   row.receipt=tt?{...receipt,...c.receipts?.shift()}:{id};return json(row.receipt);
 }
 const id=p.split('/')[3];row.id=id;
 const fields=orders.get(provider+id);assert.ok(fields,'wrong order '+id);
 if(kind==='download'){
   if(c.http)return json({},c.http);
   const clip=clips[c.clips?.[id]??c.clip??'5'];row.sha256=hash(clip);
   res.writeHead(200,{'content-type':'video/mp4','content-length':clip.length});
   if(c.cut){res.write(clip.subarray(0,60));await timeout(10);res.destroy();return;}
   return res.end(clip);
 }
 if(c.queryHttp)return json({},c.queryHttp);
 const patch=c.queries?.shift();
 if(patch){
   const {error,...rest}=patch;
   row.reply={...rest,errorType:typeof error};
 }
 row.status=patch?.status??c.statuses?.shift()??c.status??(tt?'succeeded':'completed');
 return json({...(tt?{type:'video',model:fields.model===WAN?'Wan 3':fields.model===legacyTT?'Se2.5 TT':'狗子 2.5',cost:fields.model===WAN?74:412}:fields),id:c.wrong??id,status:row.status,...patch});
}
await new Promise(done=>server.listen(0,'127.0.0.1',done));
const preload=join(work,'offline.mjs');
await fs.writeFile(preload,[
 "import {registerHooks} from 'node:module';",
 "const native=globalThis.fetch;const clock=Date.now;Date.now=()=>clock()+Number(process.env.OFFSET??0);",
 "globalThis.fetch=(url,init)=>{const u=new URL(url),provider=({'https://cn3.niuzhatian.com':'nzt','https://yingman.xlapis.com':'yingman'})[u.origin];",
 "if(!provider)throw Error('Off-site request blocked');const headers=new Headers(init?.headers);headers.set('x-mock-provider',provider);",
 "return native('http://127.0.0.1:"+server.address().port+"'+u.pathname+u.search,{...init,headers});};",
 "if(process.env.STOP)registerHooks({load(url,ctx,next){const result=next(url,ctx);if(!url.endsWith('/dist/'+(process.env.STOP==='media'?'niuzhatian':'seedance')+'/'+process.env.STOP+'.js'))return result;",
 "const source=Buffer.from(result.source).toString(),point=process.env.STOP==='media'?'await saveRecord(path,':process.env.STOP==='store'?'await writeJson(link, job.operationId);':'submitted.add(key);';",
 "if(!source.includes(point))throw Error('missing checkpoint');return {...result,source:source.replace(point,'if(++globalThis.hits===Number(process.env.AT))process.exit(83); '+point)};}});globalThis.hits=0;"
].join('\n'));
const post=()=>logs.filter(r=>['create','upload'].includes(r.kind)).length;
const events=(kind)=>logs.filter(r=>r.name===name&&r.kind===kind);
let serial=0;
async function child(args,env={},script='dist/cli/main.js',cwd=process.cwd()){
 const n=++serial,before=post();
 const result=await promisify(execFile)(process.execPath,[resolve(script),...args],{cwd,windowsHide:true,timeout:1800000,maxBuffer:32*1024*1024,
  env:withSyntheticTurns({...process.env,METASO_RUNTIME_DIR:join(work,'runtime'),METASOCLI_NZT_VIDEO_API_KEY:c.other?other:key,METASOCLI_YINGMAN_VIDEO_API_KEY:ymKey,
    NODE_OPTIONS:'--import='+pathToFileURL(preload).href,...env},env.TEST_TURN_PAIR?env:undefined)}).catch(e=>{if([1,2,83].includes(e.code))return e;throw e;});
 const {stdout,stderr}=result;
 for(const secret of [key,other,ymKey])if((stdout+stderr).includes(secret))throw Error('secret in child output');
 if(env.STOP){
   assert.equal(result.code,83,stderr.slice(-250));
   await write('run-'+n+'.json',{name,args,checkpoint:env.STOP,occurrence:env.AT,exit:result.code,stderr,posts:post()-before});
   return;
 }
 if(!stdout)throw Error(stderr.slice(-500));
 const data=JSON.parse(stdout);
 await write('run-'+n+'.json',{name,args,data,stderr,posts:post()-before});
 if(args[1]==='collect'||args[0]==='status')assert.equal(post(),before);
 return data;
}
async function say(f,message,intent='generate',extra={},env={}){
 const path=join(f.root,randomUUID()+'.json'),before=post();
 const entry=message.startsWith(wan)?'nzt-wan3':message.startsWith(token)?'nzt2':message.startsWith(sec)?'ym2s':message.startsWith(ym)?'ym2':'yingman2';
 await fs.writeFile(path,JSON.stringify({entry,root:f.root,message,intent,...extra}));
 const data=await child([path],env,c.script??'scripts/seedance-skill.mjs',f.root);
 if(['collect','select','prepare','status','discuss'].includes(intent))assert.equal(post(),before);
 return data;
}
const resume=(f,env)=>say(f,'继续提交上次批次中剩余的段','continue',{},env);
const collect=(f,scope='第1集',env)=>say(f,'取回'+scope,'collect',{},env);
async function fixture(label,rows=[{}],count=0,pairs=0){
 const root=join(work,label);await initializeStory(root,label);
 const assets=[];
 async function add(role,mime,data,ext){
   const path='local-'+assets.length+'.'+ext;await fs.writeFile(join(root,path),data);
   assets.push({role,mime,path,sha256:hash(data)});
 }
 for(let i=1;i<=count;i++)await add('reference_image','image/png',png(i),'png');
 for(let i=1;i<=pairs;i++){
   const a=Buffer.from(audio);a[a.length-1]=i;await add('reference_audio','audio/wav',a,'wav');
   await add('reference_video','video/mp4',Buffer.concat([clips[5],Buffer.from([0,0,0,9,102,114,101,101,i])]),'mp4');
 }
 const f={root,assets};
 if(rows.length)await episode(f,1,rows);
 return f;
}
async function episode(f,ep,rows,replace=false){
 const source=join(f.root,'ep-'+ep+'-'+randomUUID()+'.txt');
 let text='';
 const segments=rows.map((r,i)=>{
   const files=r.order?.map(n=>f.assets[n])??f.assets,start=text.length;
   const images=files.filter(a=>a.role==='reference_image').length;
   const header=images?'图序：'+Array.from({length:images},(_,i)=>'参考图'+(i+1)).join('、')+'\n':'';
   const prompt=header+ep+'/'+(i+1)+'\n甲：“请打开参考图1。”\n'+(r.more??'')+'结束。\n';
   text+=prompt;r.files=files;r.prompt=prompt;
   return {id:r.id??'s'+String(i+1).padStart(2,'0'),start,end:text.length,duration:r.seconds??5,
     seedance:{assets:files,requireAudio:true,...(r.seconds<5?{yingmanSeconds:true}:{}),sourceSegment:r.sourceSegment}};
 });
 await fs.writeFile(source,text);await importStory(f.root,{source,episodeId:'ep-'+ep,kind:'video-prompts',segments},replace);
}
const choose=async f=>assert.equal((await say(f,'$yingman2.5sd 准备故事','prepare')).status,'prepare_story');
function received(data,n){
 assert.equal(data?.accepted,n,JSON.stringify(data).slice(0,1200));
}
async function test(title,run){
 if(process.argv[4]&&!new RegExp(process.argv[4],'u').test(title))return;
 name=title;c=title.startsWith('W')?{expected:WAN}:{};const start=serial;
 try{await run();assert.deepEqual(faults,[]);console.log(title,'passed');}
 finally{
   const tally={};
   for(const provider of ['nzt','yingman'])tally[provider]=Object.fromEntries(['models','balance','upload','create','query','download'].map(k=>[k,events(k).filter(r=>r.provider===provider).length]));
   reports.push({title,tally,start:start+1,end:serial});await write('requests.json',logs);await write('counts.json',reports);
 }
}
const launch=async(label,rows,count=0,pairs=0)=>{
  const f=await fixture(label,rows,count,pairs);c.root=f.root;await choose(f);return f;
};
const times=()=>[events('upload').length,events('create').length,events('query').length,events('download').length];
try{
if(mode==='wan'||mode==='all'){
 const send=(f,scope='第1集')=>say(f,wan+'生成'+scope);
 const ids=()=>events('create').map(r=>r.beforePost.segment);
 await test('W01-02-trigger',async()=>{
   const f=await launch('Choose',[{},{},{},{}],1),other=await fixture('Other');await choose(other);
   const selected=await say(f,wan,'select');
   assert.equal(selected.model,WAN);const prior=selected.prior;
   for(const message of [wan.slice(0,-4),wan.replace('68','69'),wan.replace('-wan','wan'),wan.replace('(68)','（68）'),
     wan.replace(':','：'),'$nzt-wan3','$nztwan3-720p9:16(68)',wan+ym,wan+token,'“'+wan+'”',wan+' 示例',wan+' 不要',wan+' 估价'])
     assert.equal((await say(f,message+'生成第1集','generate',{entry:'nzt-wan3'})).status,'no_submission');
   const cmd='生成第一集第一段';
   for(const [story,info] of [[other,prior],[f,{...prior,projectId:randomUUID()}],[f,{...prior,selectionId:randomUUID()}],
      [f,{...prior,selectionId:undefined}],[f,{...prior,message:token}]]){
     assert.equal((await say(story,cmd,'generate',{prior:info})).status,'no_submission');
   }
   assert.equal((await say(f,wan+cmd,'generate',{entry:'ym2',selectedInUI:true})).status,'no_submission');
   await say(f,wan+' 预览第1集','prepare');assert.equal(events('models').length,0);
   assert.deepEqual(times(),[0,0,0,0]);
   assert.equal((await say(f,cmd,'generate',{prior})).status,'no_submission');
   const turn=syntheticThread(),fresh=await say(f,wan,'select',{},turn(wan));
   received(await say(f,cmd,'generate',{prior:fresh.prior},turn(cmd)),1);
   assert.equal((await say(f,'生成第一集第二段','generate',{prior:fresh.prior},turn('生成第一集第二段'))).status,'no_submission');
   received(await say(f,wan+' 生成第一集第二段','generate',{entry:'yingman2'}),1);
   received(await send(f,'第1集第3段'),1);
   received(await say(f,'生成第一集第四段','generate',{entry:'nzt-wan3',selectedInUI:true},turn('生成第一集第四段','nzt-wan3')),1);
   assert.deepEqual(ids(),['s01','s02','s03','s04']);assert.deepEqual(times(),[1,4,0,0]);
 });
 await test('W03-duration',async()=>{
   const rows=[4.9,5,5.6,14.9,15,15.01,16,30].map((seconds,i)=>({seconds,order:[i]}));
   const f=await launch('Duration',rows,8);
   const check=await child(['yingman','checklist','--root',f.root,'--episode','ep-1']);
   const letters=['blocked','ready','ready','ready','ready','blocked','blocked','blocked'];
   assert.deepEqual(check.segments.map(r=>r.wan3Eligibility.status),letters);
   assert.ok(check.segments.every(r=>r.wan3Eligibility.account==='待账号确认'));
   assert.equal(check.segments[7].nztEligibility.status,'ready');
   const out=await send(f);received(out,4);
   assert.deepEqual(ids(),['s02','s03','s04','s05']);assert.deepEqual(times(),[4,4,0,0]);
   assert.deepEqual(events('upload').map(r=>r.sha256),f.assets.slice(1,5).map(a=>a.sha256));
   assert.deepEqual(events('create').map(r=>r.fields.duration),[5,6,15,15]);
   for(const i of [0,5,6,7]){
     const row=out.segments[i];assert.equal(row.submission,'预检跳过');assert.equal(row.targetDuration,rows[i].seconds);
     assert.equal(row.counts.image,1);assert.equal(row.version,undefined);assert.match(row.issue.message,/5–15/u);
   }
   const n=logs.length;received(await send(f,'第1集第6至8段'),0);assert.equal(logs.length,n);
 });
 await test('W04-full',async()=>{
   const imgs=Array.from({length:10},(_,i)=>9-i),aud=Array.from({length:5},(_,i)=>11+2*i),vid=aud.map(i=>i+1);
   const rows=[{order:[...imgs,...aud,...vid],more:'@音频1 @音频2 @音频3 @音频4 @音频5\n@视频1 @视频2 @视频3 @视频4 @视频5\n'},
     {order:[...imgs,10]},{order:[...aud,21]},{order:[...vid,22]},{order:[]}];
   const f=await launch('Limit',rows,11,6);c.delayed=true;
   c.models=[{...caps,id:WAN}];const out=await send(f);received(out,2);
   assert.deepEqual(times(),[20,2,0,0]);assert.deepEqual(ids(),['s01','s05']);
   for(const [i,reason] of ['参考图 11','参考音频 6','参考视频 6'].entries())assert.ok(out.segments[i+1].issue.message.includes(reason));
   const [max,plain]=events('create').map(r=>r.fields),up=events('upload');
   assert.equal(plain.media,undefined);assert.equal(plain.generation_mode,undefined);assert.equal(max.generation_mode,'reference');
   assert.ok(up.find(r=>r.file==='ref-02.png').returned<up.find(r=>r.file==='ref-01.png').returned);
   assert.deepEqual(max.media.map(r=>[r.type,up.find(u=>u.id===r.id).sha256]),rows[0].files.map(a=>[a.mime.split('/')[0],a.sha256]));
   assert.equal(max.prompt,rows[0].prompt.replace(/^图序：.*$/mu,l=>l.replaceAll('参考图','@图片')));
 });
 await test('W05-catalog',async()=>{
   const f=await launch('Catalog',[{seconds:5.6},{seconds:15}],9);
   for(const catalog of [[caps],[wanCaps,wanCaps],[{...wanCaps,price:{unit:'per_second'}}],[{...wanCaps,references:{images:8}}],
     [{...wanCaps,durations:[5,10,15]}],[{...wanCaps,aspect_ratios:['16:9']}],[{...wanCaps,modes:['first_frame']}] ]){
     c.models=catalog;received(await send(f,'第1集第1段'),0);
   }
   c.models=[caps,wanCaps];c.balance=0;received(await send(f),0);c.balance=1;
   assert.deepEqual(times(),[0,0,0,0]);
   c.models=[{...wanCaps,max_duration_by_resolution:{'720p':10}},caps];
   const batch=await send(f);received(batch,1);assert.deepEqual(ids(),['s01']);
   c.models=[caps,{...wanCaps,durations:[5,10,15]}];
   received(await say(f,token+'继续提交原批次 '+batch.batchId,'continue'),1);
   assert.deepEqual(events('create').map(r=>r.fields.duration),[6,15]);assert.deepEqual(times(),[9,2,0,0]);
 });
 await test('W06-assets',async()=>{
   const f=await launch('Files',[[0,1],[0],[1],[2],[3],[4]].map(order=>({order})),5);
   c.mediaId=sha=>f.assets.slice(0,2).some(a=>a.sha256===sha)?'conflict':undefined;
   await fs.rename(join(f.root,f.assets[2].path),join(f.root,'missing.png'));
   await fs.writeFile(join(f.root,f.assets[3].path),png(88));
   const first=await send(f);received(first,1);assert.deepEqual(ids(),['s06']);
   assert.deepEqual(first.segments.slice(0,5).map(s=>s.issue.code),['NZT_UPLOAD','NZT_UPLOAD','NZT_UPLOAD','MISSING_ASSET','ASSET_CHANGED']);
   assert.deepEqual(times(),[3,1,0,0]);
   c.mediaId=null;await fs.rename(join(f.root,'missing.png'),join(f.root,f.assets[2].path));
   await fs.writeFile(join(f.root,f.assets[3].path),png(4));
   received(await resume(f),5);assert.deepEqual(times(),[7,6,0,0]);
   await episode(f,2,[{order:[4]}]);
   received(await say(f,wan+'生成第2集','generate',{},{OFFSET:String(72*3600000)}),1);
   assert.deepEqual(times(),[8,7,0,0]);
 });
 await test('W07-08-S080',async()=>{
   const rows=[25.8,22.6,21.2,27.2,5.6].map((seconds,i)=>({seconds,id:i===4?'s080':'s0'+(i+1),
     order:i===4?[1,0]:[2+i],sourceSegment:{id:'S0'+(76+i),ordinal:i+1}}));
   const f=await launch('Episode17',[],6);await episode(f,17,rows);
   const preview=await say(f,wan+' 预览第17集','prepare');
   assert.deepEqual(preview.segments.map(s=>s.targetDuration),rows.map(r=>r.seconds));assert.deepEqual(times(),[0,0,0,0]);
   c.phase='wan';c.delayed=true;
   const sent=await send(f,'第17集');received(sent,1);
   assert.equal(sent.counts['预检跳过'],4);assert.deepEqual(ids(),['s080']);assert.deepEqual(times(),[2,1,0,0]);
   assert.deepEqual(sent.segments[4].sourceSegment,rows[4].sourceSegment);assert.equal(sent.segments[4].cost,74);
   const r=events('create')[0];assert.equal(r.fields.duration,6);assert.equal(r.fields.generation_mode,undefined);
   assert.equal(r.fields.prompt,rows[4].prompt.replace(/^图序：.*$/mu,'图序：@图片1、@图片2'));
   assert.deepEqual(r.fields.media.map(m=>events('upload').find(x=>x.id===m.id).sha256),rows[4].files.map(a=>a.sha256));
   c.phase='repeat';const repeat=await send(f,'第17集第5段');received(repeat,0);
   assert.equal(repeat.reused,1);assert.deepEqual(times(),[2,1,0,0]);
   c.phase='gouzi';c.expected=NZT;received(await say(f,token+'生成第17集第1至4段视频'),4);
   assert.deepEqual(ids(),['s080','s01','s02','s03','s04']);assert.deepEqual(times(),[6,5,0,0]);
   c.phase='collect';const one=await collect(f,'第17集第5段');assert.equal(one.segments[0].taskId,r.id);
   const all=await collect(f,'第17集');assert.equal(all.delivered,5);
   assert.deepEqual(all.segments.map(s=>s.model),[NZT,NZT,NZT,NZT,WAN]);assert.deepEqual(times(),[6,5,5,5]);
   const n=logs.length;await collect(f,'第17集');assert.equal(logs.length,n);
 });
 await test('W09-faults',async()=>{
   const f=await launch('Faults',Array.from({length:8},()=>({})));
   c.reply=[422,null,'drop',{generation_id:'another'},{model:NZT},{accepted:false},429];
   const r=await send(f);received(r,1);assert.deepEqual(times(),[0,7,0,0]);
   assert.deepEqual(r.segments.map(s=>s.submission),['拒收','已受理','受理待查','受理待查','受理待查','受理待查','拒收','未提交']);
   assert.doesNotMatch(JSON.stringify(r),/example\.invalid|private/u);
   for(const s of r.segments.filter(s=>s.status==='submit_unknown'))assert.equal(s.taskId,undefined);
   const resumed=await resume(f);received(resumed,1);assert.equal(resumed.reused,1);
   const repeated=await send(f);received(repeated,0);assert.equal(repeated.reused,2);
   assert.deepEqual(ids(),Array.from({length:8},(_,i)=>'s0'+(i+1)));
   c.expected=NZT;received(await say(f,token+'再生成第一集第三段一版'),0);assert.equal(events('create').length,8);
   c.expected=WAN;
   const cmd=['video','run','--root',f.root,'--provider','nzt','--batch',r.batchId,'--expect-scope',r.scopeHash,
     '--submit-only','--confirm','--retry-of',r.segments[2].operationId,'--accept-unknown-result'];
   const retry=await child(cmd);received(retry,1);received(await child(cmd),0);
   assert.equal(retry.segments[0].retryOf,r.segments[2].operationId);
   assert.deepEqual(times(),[0,9,0,0]);assert.equal(new Set(events('create').map(r=>r.key)).size,9);
 });
 await test('W09-terminal',async()=>{
   const f=await launch('TerminalWan',[{},{}]);
   received(await send(f),2);c.queries=[{status:'failed',error:'服务拒绝'},{status:'canceled'}];
   assert.equal((await collect(f)).delivered,0);
   const again=await send(f);received(again,0);assert.equal(again.reused,2);
   assert.deepEqual(again.segments.map(r=>r.status),['failed','cancelled']);
   assert.deepEqual(times(),[0,2,2,0]);
 });
 await test('W10-continue',async()=>{
   const f=await launch('Resume',[{},{},{}],1);
   const view=await say(f,wan+'预览第1集','prepare');
   const args=['video','run','--root',f.root,'--provider','nzt','--batch',view.batchId,'--expect-scope',view.scopeHash,'--confirm','--submit-only'];
   for(const options of [['--continue-submission'],['--model',NZT]]){
     const result=await child([...args,...options]);assert.ok(result.error);
   }
   await resume(f);assert.deepEqual(times(),[0,0,0,0]);
   await say(f,wan+'生成第一集','generate',{},{STOP:'run',AT:'1'});
   assert.deepEqual(times(),[1,1,0,0]);
   const after=await say(f,sec+'继续提交上次批次中剩余的段','continue',{},{OFFSET:'600000'});
   assert.equal(after.model,WAN);received(after,2);assert.equal(after.reused,1);
   assert.deepEqual(ids(),['s01','s02','s03']);assert.deepEqual(times(),[1,3,0,0]);
   assert.equal(after.batchId,view.batchId);await resume(f);assert.equal(events('create').length,3);
 });
 for(const first of [NZT,WAN])await test('W11-cross-'+first,async()=>{
   const f=await launch('Cross'+first,[{},{}],1);
   const second=first===NZT?WAN:NZT,prefix=first===NZT?wan:token;
   c.expected=first;const a=await say(f,(first===NZT?token:wan)+'生成第1集第1段');received(a,1);
   c.expected=second;const b=await say(f,prefix+'生成第一集');received(b,1);
   assert.equal(b.segments[0].issue.code,'OUTSTANDING_ORDER');assert.ok(b.segments[0].issue.message.includes(a.segments[0].operationId));
   assert.equal(b.segments[0].version,undefined);
   await say(f,prefix+'生成第一集');assert.deepEqual(times(),[1,2,0,0]);
   const another=await say(f,prefix+'再生成第1集第1段一版');received(another,1);
   assert.equal(another.segments[0].version,2);assert.notEqual(another.segments[0].operationId,a.segments[0].operationId);
   assert.deepEqual(ids(),['s01','s02','s01']);assert.deepEqual(times(),[1,3,0,0]);
   c.models=[];await fs.rename(join(f.root,f.assets[0].path),join(f.root,'gone.png'));
   c.clip='other';const latest=await collect(f,'第1集第1段');assert.equal(latest.segments[0].model,second);
   assert.equal(latest.reminders[0].taskId,a.segments[0].taskId);
   c.clip='5';const old=await collect(f,'第1集第1段的第一版');assert.equal(old.segments[0].taskId,a.segments[0].taskId);
   assert.equal(old.segments[0].output.sha256,hash(clips[5]));assert.equal(latest.segments[0].output.sha256,hash(clips.other));
   assert.equal(events('models').length,3);assert.deepEqual(times(),[1,3,2,2]);
 });
 await test('W11-race',async()=>{
   const f=await launch('Race',[{}],1);
   await Promise.all([send(f),send(f)]);await resume(f);
   assert.deepEqual(times(),[1,1,0,0]);
 });
 await test('W12-mixed',async()=>{
   const f=await launch('AllRoutes',[]);await episode(f,16,[{},{}]);await episode(f,17,[{},{}]);
   await send(f,'第16集第1段');c.expected=NZT;
   await say(f,token+'生成第17集第1段');await say(f,ym+'生成第16集第2段');await say(f,sec+'生成第17集第2段');
   assert.deepEqual(events('create').map(r=>r.fields.model),[WAN,NZT,YM,YM_SECONDS]);
   const [a,b]=events('create');c.clips={[a.id]:'other',[b.id]:'5'};c.models=[];c.statuses=['processing','succeeded'];
   const first=await collect(f,'第16集第1段和第17集第1段');assert.equal(first.delivered,1);
   assert.equal(first.segments[1].output.sha256,hash(clips[5]));
   const next=await collect(f,'第16集至第17集');assert.equal(next.delivered,4);
   assert.deepEqual(next.segments.map(s=>s.model),[WAN,YM,NZT,YM_SECONDS]);assert.equal(next.segments[0].output.sha256,hash(clips.other));
   const n=logs.length;await collect(f,'第16集至第17集');assert.equal(logs.length,n);assert.deepEqual(times(),[0,4,5,4]);
 });
 await test('W13-quality',async()=>{
   const f=await launch('QualityWan',[{seconds:15}],2);
   const r=await send(f);received(r,1);
   c.queries=[{id:'different'},{model:NZT},{model:undefined}];
   for(let i=0;i<2;i++)assert.equal((await collect(f)).segments[0].status,'query_unknown');
   assert.equal(events('download').length,0);
   c.cut=true;assert.equal((await collect(f)).delivered,0);c.cut=false;
   c.clip='bad';assert.equal((await collect(f)).delivered,0);
   c.clip='over';const got=await collect(f),s=got.segments[0];
   assert.equal(s.output.duration,15.04);assert.equal(s.durationCompliant,false);
   assert.match(s.notes.join(' '),/超过 15 秒，未满足时长要求.*未回显/u);
   assert.equal(hash(await fs.readFile(s.output.absolutePath)),hash(clips.over));
   // Every new download attempt must first check the frozen prompt on the original task.
   const trace=logs.filter(x=>x.name===name&&['query','download'].includes(x.kind));
   assert.deepEqual(trace.map(x=>x.kind),['query','query','query','download','query','download','query','download']);
   assert.ok(trace.every(x=>x.id===r.segments[0].taskId));
   assert.deepEqual(times(),[2,1,5,3]);await collect(f);assert.deepEqual(times(),[2,1,5,3]);
 });
 await test('W13-short-output',async()=>{
   const f=await launch('ShortOutput',[{}]);
   sample('short',124,'blue',25);clips.short=await fs.readFile(join(work,'short.mp4'));
   received(await send(f),1);c.clip='short';
   const got=await collect(f),s=got.segments[0];
   assert.ok(s.output.duration>=4.96&&s.output.duration<5);assert.equal(s.durationCompliant,false);
   assert.match(s.notes.join(' '),/不足 5 秒，未满足时长要求/u);
   assert.equal(hash(await fs.readFile(s.output.absolutePath)),hash(clips.short));
   await collect(f);assert.deepEqual(times(),[0,1,1,1]);
 });
 await test('W13-task-owner',async()=>{
   const f=await launch('TaskOwner',[{},{}]);c.ids=['shared_id','shared_id'];
   c.expected=NZT;const first=await say(f,token+'生成第1集第1段');
   c.expected=WAN;const second=await send(f,'第1集第2段');received(second,0);
   assert.equal(second.segments[0].status,'submit_unknown');assert.equal(second.segments[0].taskId,undefined);
   await collect(f,'第1集第2段');await resume(f);
   assert.deepEqual(times(),[0,2,0,0]);assert.equal(first.segments[0].taskId,'shared_id');
 });
 await test('W14-legacy',async()=>{
   const pkg=join(work,'legacy026');await fs.mkdir(pkg);
   const src=execFileSync('git',['archive','--format=tar','3c48de7','src','tsconfig.json','package.json','scripts/seedance-skill.mjs'],
     {windowsHide:true,maxBuffer:16*1024*1024});
   execFileSync('tar',['-xf','-','-C',pkg],{windowsHide:true,input:src});
   assert.equal(JSON.parse(await fs.readFile(join(pkg,'package.json'),'utf8')).version,'0.2.6');
   execFileSync(process.execPath,['node_modules/typescript/bin/tsc','-p',join(pkg,'tsconfig.json')],{windowsHide:true});
   c.expected=legacyTT;c.models=[{...caps,id:legacyTT}];c.script=join(pkg,'scripts/seedance-skill.mjs');
   const f=await launch('UpgradeOrders',[{},{}],1);
   const tt=await say(f,legacyToken+'生成第1集第1段','generate',{entry:'nzt2'}),old=await say(f,ym+'生成第1集第2段');
   const frozen=async()=>Promise.all([tt,old].flatMap(b=>['plans','authorizations','accepted'].map(async folder=>
     hash(await fs.readFile(join(f.root,'.metasocli','seedance',folder,(folder==='accepted'?b.segments[0].operationId:b.batchId)+'.json'))))));
   const before=await frozen();c.script=undefined;c.phase='updated';c.models=[caps,wanCaps];c.expected=NZT;
   assert.equal((await say(f,legacyToken+'生成第1集第1段','generate',{entry:'nzt2'})).status,'no_submission');
   const stale=await child(['video','run','--root',f.root,'--provider','nzt','--batch',tt.batchId,
     '--expect-scope',tt.scopeHash,'--confirm','--submit-only','--continue-submission']);
   assert.match(JSON.stringify(stale),/NZT_LEGACY_SCOPE/u);
   const out=await collect(f);assert.equal(out.delivered,2);
   assert.deepEqual(out.segments.map(s=>s.taskId),[tt,old].map(b=>b.segments[0].taskId));
   assert.deepEqual(out.segments.map(s=>s.model),[legacyTT,YM]);
   assert.deepEqual(out.segments.map(s=>s.version),[1,1]);assert.deepEqual(await frozen(),before);
   assert.deepEqual(times(),[1,2,2,2]);await write('compatibility.json',{baseline:'3c48de7',before,after:await frozen()});
   const fresh=await say(f,token+'生成第1集第1段');received(fresh,1);
   assert.equal(fresh.segments[0].version,2);assert.notEqual(fresh.scopeHash,tt.scopeHash);
   assert.deepEqual(events('create').map(r=>r.fields.model),[legacyTT,YM,'m-1b16a005c2']);
   const latest=await collect(f,'第1集第1段'),v1=await collect(f,'第1集第1段的第一版');
   assert.equal(latest.segments[0].taskId,fresh.segments[0].taskId);
   assert.equal(v1.segments[0].taskId,tt.segments[0].taskId);
   assert.deepEqual(times(),[1,3,3,3]);assert.deepEqual(await frozen(),before);
 });
}
if(mode==='long'||mode==='all')await test('08-long',async()=>{
 const f=await fixture('Long',[],1);c.root=f.root;
 const csv=(await fs.readFile(new URL('../tests/fixtures/zhiying/durations.csv',import.meta.url),'utf8')).trim().split(/\r?\n/u).slice(1).map(line=>{
   const [ep,ord,id,seconds,rounded]=line.split(',');
   return {ep:+ep,id:id.toLowerCase(),sourceSegment:{id,ordinal:+ord},seconds:+seconds,rounded:+rounded};
 });
 assert.equal(csv.length,277);
 assert.equal(csv.reduce((n,r)=>n+Math.round(r.seconds*10),0),61752);
 assert.equal(csv.reduce((n,r)=>n+r.rounded,0),6296);
 for(let i=1;i<=58;i++)await episode(f,i,csv.filter(r=>r.ep===i));
 await choose(f);c.phase='preview';
 const preview=await say(f,wan+' 预览第1集至第58集','prepare');
 assert.deepEqual(preview.segments.map(r=>r.targetDuration),csv.map(r=>r.seconds));
 const eligible=csv.map(r=>r.seconds>=5&&r.seconds<=15);
 assert.equal(eligible.filter(Boolean).length,36);
 assert.deepEqual(preview.segments.map(r=>!r.issue),eligible);
 assert.equal(events('create').length,0);
 c.phase='initial';
 await say(f,token+' 生成第1集至第58集的视频','generate',{},{STOP:'run',AT:'12',OFFSET:'1000'});
 assert.equal(events('create').length,12);c.phase='resume';
 const result=await resume(f,{OFFSET:'600000'});
 received(result,265);assert.equal(result.reused,12);assert.equal(result.submitted,277);
 const sent=events('create');
 assert.equal(sent.length,277);assert.equal(new Set(sent.map(r=>r.id)).size,277);
 assert.equal(new Set(sent.map(r=>r.key)).size,277);
 assert.equal(events('upload').length,1);assert.equal(events('query').length+events('download').length,0);
 assert.deepEqual(result.segments.map(s=>s.taskId),sent.map(r=>r.id));
 assert.equal(new Set(sent.map(r=>r.beforePost.ep+'/'+r.beforePost.segment)).size,277);
 assert.equal(new Set(sent.map(r=>r.beforePost.ep)).size,58);
 assert.equal(events('models').length,2);assert.equal(events('balance').length,2);
 assert.equal(new Set(sent.map(r=>r.beforePost.op)).size,277);
 assert.deepEqual(sent.map(r=>r.beforePost.segment),csv.map(r=>r.id));
 assert.deepEqual(sent.map(r=>r.beforePost.ep),csv.map(r=>'ep-'+r.ep));
 assert.deepEqual(sent.map(r=>r.fields.duration),csv.map(r=>r.rounded));
 c.phase='repeat';await resume(f);assert.equal(events('create').length,277);
 await write('277.json',{episodes:58,accepted:result.accepted,reused:result.reused,wan3:preview.segments,
   received:sent.map(({id,key,beforePost,fields},i)=>({...beforePost,id,key,rawSeconds:csv[i].seconds,sent:fields.duration}))});
});

if(mode==='basic'||mode==='all'){
await test('gouzi-5s',async()=>{
 const f=await launch('Gouzi5',[{seconds:5}],1,1);
 c.models=[{...caps,modes:undefined}];
 const out=await say(f,token+'生成第1集第1段视频');received(out,1);
 const {fields}=events('create')[0];
 assert.equal(fields.model,'m-1b16a005c2');assert.equal(fields.duration,5);
 assert.equal(fields.aspect_ratio,'9:16');assert.deepEqual(times(),[3,1,0,0]);
});
await test('gouzi-720p',async()=>{
 const f=await launch('Gouzi',[{seconds:30}],1,1);
 c.models=[{...caps,id:legacyTT},{...caps,id:'m-1b16a005c2',resolutions:['720p','1080p','2k','4k'],
   modes:undefined,price:{unit:'per_task',by_resolution:{'720p':398,'1080p':578,'2k':684,'4k':843}}}];
 c.receipts=[{cost:398}];
 const msg='$nzt2.5gouzi720pi9:16(398) ';
 await say(f,msg+'预览第1集','prepare');assert.deepEqual(times(),[0,0,0,0]);
 const out=await say(f,msg+'生成第1集第1段视频');received(out,1);
 const {fields}=events('create')[0];
 assert.equal(fields.model,'m-1b16a005c2');assert.equal(fields.resolution,'720p');assert.equal(fields.aspect_ratio,'9:16');
 assert.equal(fields.duration,30);assert.equal(fields.generation_mode,undefined);
 assert.deepEqual(fields.media.map(x=>x.type),['image','audio','video']);
 assert.equal(out.segments[0].cost,398);assert.deepEqual(times(),[3,1,0,0]);
 c.clip='long';const got=await collect(f);
 assert.equal(got.segments[0].taskId,out.segments[0].taskId);
 assert.equal(got.segments[0].output.sha256,hash(clips.long));
 await collect(f);assert.deepEqual(times(),[3,1,1,1]);
});
await test('01-entry',async()=>{
 const f=await fixture('Entry',[{},{}],1),g=await fixture('Different');
 await choose(f);await choose(g);
 const sel=await say(f,token,'select');assert.equal(sel.model,NZT);
 await say(f,token+'预览第一集','prepare');
 for(const message of ['$nzt2',token+'x',token.slice(0,-1),token+ym,'“'+token+'”',token+' 不要',token+' 示例']){
   assert.equal((await say(f,message+'生成第一集','generate',{entry:'nzt2'})).status,'no_submission');
 }
 assert.equal((await say(g,'生成第一集','generate',{prior:sel.prior})).status,'no_submission');
 assert.equal(events('upload').length+events('create').length,0);
 assert.equal((await say(f,'生成第一集第一段','generate',{prior:sel.prior})).status,'no_submission');
 const turn=syntheticThread(),fresh=await say(f,token,'select',{},turn(token));
 received(await say(f,'生成第一集第一段','generate',{prior:fresh.prior},turn('生成第一集第一段')),1);
 received(await say(f,'生成第一集第二段','generate',{entry:'nzt2',selectedInUI:true},turn('生成第一集第二段','nzt2')),1);
 assert.equal(events('upload').length,1);assert.equal(events('create').length,2);
});
await test('03-capability',async()=>{
 const f=await fixture('Account',[{seconds:5.6}],1);await choose(f);
 const info=await child(['nzt','auth-status','--remote']);assert.equal(info.diagnostics.capabilities.id,NZT);
 for(const patch of [null,{aspect_ratios:['16:9']},{durations:[5,10,15]},{price:{unit:'per_second'}},{max_duration_by_resolution:{'720p':5}},{references:{images:0}},{modes:['first_frame']}]){
   c.models=patch?[{...caps,...patch}]:[];
   received(await say(f,token+'生成第1集'),0);
 }
 c.models=[caps];c.balance=0;received(await say(f,token+'生成第1集'),0);
 assert.equal(events('create').length+events('upload').length,0);
 c.balance=1;received(await resume(f),1);
 assert.equal(events('create')[0].fields.duration,6);
});
await test('04-05-payload',async()=>{
 const rows=[{seconds:29.9,more:['音频','视频'].map(t=>Array.from({length:10},(_,i)=>'@'+t+(i+1)).join('、')).join('\n')+'\n'},{order:[]}];
 const f=await fixture('Maximum',rows,30,10);await choose(f);
 const list=await child(['yingman','checklist','--root',f.root,'--episode','ep-1']);
 assert.equal(list.segments[0].nztEligibility.status,'ready',JSON.stringify(list.segments[0].nztEligibility));
 c.delayed=true;const out=await say(f,token+'生成第一集');received(out,2);
 const up=events('upload'),sent=events('create');
 assert.equal(up.length,50);assert.equal(sent.length,2);
 assert.ok(up.find(a=>a.file==='ref-02.png').returned<up.find(a=>a.file==='ref-01.png').returned);
 assert.equal(sent[0].fields.duration,30);assert.equal(sent[0].fields.generation_mode,'reference');
 assert.equal(sent[0].fields.prompt,rows[0].prompt.replace(/^图序：.*$/mu,l=>l.replaceAll('参考图','@图片')));
 assert.equal(sent[1].fields.media,undefined);assert.equal(sent[1].fields.generation_mode,undefined);
 assert.equal(sent[0].key,'nzt-'+out.segments[0].operationId);assert.equal(out.segments[0].cost,412);
 assert.equal(events('balance').length,1);assert.equal(events('models').length,1);
 assert.deepEqual(sent[0].fields.media.map(({id,type})=>{
   const a=up.find(x=>x.id===id);assert.equal(type,a.type);return [a.sha256,a.mime];
 }),f.assets.map(a=>[a.sha256,a.mime]));
});
await test('06-reuse',async()=>{
 const rows=[{order:[0,1,2,3,4,5,6]},{order:[3,1,2,0,5,7,8]}];
 const f=await fixture('Reuse',rows,9);await choose(f);c.delayed=true;
 const out=await say(f,token+' 生成第一集');received(out,2);
 const up=events('upload');
 assert.equal(up.length,9);assert.equal(events('create').length,2);
 assert.ok(up.find(a=>a.file==='ref-02.png').returned<up.find(a=>a.file==='ref-01.png').returned);
 for(const [i,r] of events('create').entries()){
   assert.deepEqual(r.fields.media.map(x=>up.find(a=>a.id===x.id).sha256),rows[i].files.map(a=>a.sha256));
   assert.deepEqual(r.fields.media.map(x=>x.id),rows[i].files.map(f=>up.find(a=>a.sha256===f.sha256).id));
 }
});
await test('06-restart',async()=>{
 const f=await fixture('Refresh',[{}],7);await choose(f);
 c.failFile='ref-04.png';const batch=await say(f,token+'生成第1集');received(batch,0);
 assert.equal(events('create').length,0);assert.equal(batch.segments[0].version,undefined);
 c.failFile=null;received(await resume(f),1);
 assert.equal(events('upload').length,8);
 await episode(f,2,[{}]);received(await say(f,token+'生成第2集','generate',{},{OFFSET:String(72*3600000)}),1);
 assert.equal(events('upload').length,15);
 c.other=true;await episode(f,3,[{}]);received(await say(f,token+'生成第3集'),1);
 assert.equal(events('upload').length,22);
 const a=f.assets[0];a.sha256=hash(png(50));await episode(f,4,[{}]);
 received(await say(f,token+'生成第4集'),0);assert.equal(events('upload').length,22);
 await fs.writeFile(join(f.root,a.path),png(50));received(await say(f,token+'生成第4集'),1);
 assert.equal(events('upload').length,23);
});
await test('07-overlap',async()=>{
 const f=await fixture('Overlap',[{},{}],1);await choose(f);
 await say(f,token+'预览第1集第2段','prepare');
 await Promise.all([say(f,token+'生成第1集第1段'),say(f,token+'生成第1集第1段')]);
 await resume(f);assert.equal(events('create').length,1);assert.equal(events('upload').length,1);
 await say(f,token+'生成第1集第2段','generate',{},{STOP:'store',AT:'1'});
 const r=await collect(f,'第1集第2段');assert.equal(r.segments[0].taskId,events('create')[1].id);
 assert.ok(r.segments[0].output);assert.equal(events('create').length,2);
});
await test('07-unknown',async()=>{
 c.reply=['drop'];const f=await fixture('Unknown');await choose(f);
 const result=await say(f,token+'生成第1集');assert.equal(result.segments[0].status,'submit_unknown');
 await say(f,token+'生成第1集');await resume(f);await collect(f);
 assert.equal(events('create').length,1);assert.equal(events('query').length,0);
});
await test('09-errors',async()=>{
 c.reply=[400,{id:undefined},{code:500},{model:'wrong'},{task_id:'fake'},409,502,null];
 const f=await fixture('Errors',c.reply.map(()=>({})));await choose(f);
 const result=await say(f,token+'生成第1集');received(result,1);
 assert.equal(result.counts['拒收'],1);assert.equal(result.counts['受理待查'],6);
 await resume(f);assert.equal(events('create').length,8);
});
for(const code of [401,402,403,429])await test('09-'+code,async()=>{
 c.reply=[null,code];const f=await fixture('Paused'+code,[{},{},{}]);await choose(f);
 const result=await say(f,token+'生成第1集');received(result,1);
 assert.equal(events('create').length,2);assert.equal(result.counts['未提交'],1);
 await resume(f);assert.equal(events('create').length,3);assert.match(events('create')[2].fields.prompt,/1\/3/u);
});
}

if(mode==='edge'||mode==='all'){
const seed=(f,...parts)=>join(f.root,'.metasocli','seedance',...parts);
const state=async(f,s)=>JSON.parse(await fs.readFile(seed(f,'operations',s.operationId+'.json'),'utf8'));
const segments=()=>events('create').map(r=>r.beforePost.segment);
const collision=(f,ids)=>{c.root=f.root;c.mediaId=sha=>ids[f.assets.findIndex(a=>a.sha256===sha)];};
async function blocked(f,s){
 assert.equal(s.submission,'未提交');assert.equal(s.issue?.code,'NZT_UPLOAD');
 assert.match(s.issue.message,/素材.*\d.*(?:image|audio|video).*冲突/u);
 const job=await state(f,s);
 for(const field of ['dispatch','generation','taskId'])assert.equal(job[field],undefined);
 assert.equal(s.version,undefined);
}
await test('A1-A2-recover',async()=>{
 const f=await fixture('Collision',[[0,1],[0],[1],[2]].map(order=>({order})),3);await choose(f);
 collision(f,['X','X','Z']);c.phase='initial';
 const first=await say(f,token+'生成第1集');
 for(const s of first.segments.slice(0,3))await blocked(f,s);
 collision(f,['A','B','Z']);c.phase='resume';
 const next=await resume(f);c.phase='again';await resume(f);
 assert.deepEqual(segments(),['s04','s01','s02','s03']);
 assert.deepEqual(events('upload').map(r=>r.phase),['initial','initial','initial','resume','resume']);
 assert.deepEqual(events('create').map(r=>r.phase),['initial','resume','resume','resume']);
 assert.deepEqual(events('create').map(r=>r.fields.media.map(x=>x.id)),[['Z'],['A','B'],['A'],['B']]);
 assert.equal(new Set(events('create').map(r=>r.id)).size,4);
 assert.equal(next.batchId,first.batchId);
 assert.deepEqual(next.segments.map(s=>s.operationId),first.segments.map(s=>s.operationId));
 assert.deepEqual(events('upload').filter(r=>r.phase==='resume').map(r=>r.sha256).sort(),f.assets.slice(0,2).map(a=>a.sha256).sort());
});
await test('A3-quarantine',async()=>{
 const f=await fixture('Quarantine',[[1,0],[0],[1],[2]].map(order=>({order})),3);await choose(f);
 collision(f,['X','X','Z']);c.delayed=true;c.phase='initial';
 const first=await say(f,token+'生成第1集');
 for(const s of first.segments.slice(0,3))await blocked(f,s);
 const up=events('upload');assert.equal(up.length,3);
 assert.ok(up.find(r=>r.file==='ref-02.png').returned<up.find(r=>r.file==='ref-01.png').returned);
 c.phase='resume';const again=await resume(f);
 for(const s of again.segments.slice(0,3))await blocked(f,s);
 assert.equal(events('upload').length,5);
 c.phase='one';const one=await say(f,token+'生成第1集第2段');await blocked(f,one.segments[0]);
 assert.equal(events('upload').length,6);assert.equal(events('upload').at(-1).sha256,f.assets[0].sha256);
 assert.deepEqual(segments(),['s04']);
 c.other=true;c.phase='other';await episode(f,2,[{order:[1]}]);
 received(await say(f,token+'生成第2集'),1);
 assert.deepEqual(events('create').map(r=>[r.beforePost.ep,r.fields.media[0].id]),[['ep-1','Z'],['ep-2','X']]);
 assert.equal(events('upload').length,7);
});
for(const [kind,index] of [['audio',1],['video',2]])await test('A5-'+kind,async()=>{
 const rows=[[0,index,index+2],[0,index],[0,index+2],[0,index+2,index]].map(order=>({order}));
 const f=await fixture('Collision'+kind,rows,1,2);await choose(f);
 collision(f,['I','X','X','X','X']);
 const first=await say(f,token+'生成第1集');received(first,0);
 for(const s of first.segments){await blocked(f,s);assert.ok(s.issue.message.includes(kind));}
 assert.equal(events('upload').length,3);assert.equal(events('create').length,0);
 collision(f,['I','A1','V1','A2','V2']);received(await resume(f),4);
 assert.equal(events('upload').length,5);
 for(const [i,r] of events('create').entries()){
   assert.deepEqual(r.fields.media.map(a=>a.type),rows[i].files.map(a=>a.mime.split('/')[0]));
   assert.deepEqual(r.fields.media.map(a=>events('upload').find(u=>u.id===a.id).sha256),rows[i].files.map(a=>a.sha256));
 }
});
await test('A6-interrupted',async()=>{
 const f=await fixture('Interrupted',[{}],1);await choose(f);c.root=f.root;
 await say(f,token+'生成第1集','generate',{},{STOP:'media',AT:'1'});
 const records=async dir=>(await fs.readdir(seed(f,'nzt',dir))).filter(n=>n.endsWith('.json'));
 assert.equal((await records('media-ids')).length,1);assert.equal((await records('media-v2')).length,0);
 assert.equal(events('upload').length,1);assert.equal(events('create').length,0);
 received(await resume(f),1);assert.equal(events('upload').length,2);
 assert.equal(events('create')[0].fields.media[0].id,events('upload')[1].id);
 for(const dir of ['media-v2','media-ids'])for(const file of await records(dir))
   await fs.writeFile(seed(f,'nzt',dir,file),'invalid');
 assert.equal((await collect(f)).delivered,1);assert.equal((await collect(f)).delivered,1);
 assert.equal(events('download').length,1);assert.equal(events('create').length,1);
});
await test('A6-mutated',async()=>{
 const f=await fixture('Mutated',[{}],1);await choose(f);c.root=f.root;
 const path=join(f.root,f.assets[0].path),original=await fs.readFile(path);
 c.afterUpload=()=>fs.writeFile(path,png(42));
 const first=await say(f,token+'生成第1集');received(first,0);
 assert.equal(first.segments[0].issue.code,'ASSET_CHANGED');assert.equal(first.segments[0].version,undefined);
 assert.equal(events('upload').length,1);assert.equal(events('create').length,0);
 c.afterUpload=null;await fs.writeFile(path,original);const done=await resume(f);received(done,1);
 assert.equal(events('create').length,1);assert.equal(events('upload').length,1);
 assert.equal(done.segments[0].operationId,first.segments[0].operationId);
});
await test('A4-late',async()=>{
 const f=await fixture('Late',[[0],[1],[0],[2]].map(order=>({order})),3);await choose(f);
 collision(f,['X','X','Z']);
 const out=await say(f,token+'生成第1集');
 assert.deepEqual(segments(),['s01','s04']);assert.equal(events('upload').length,3);
 for(const i of [1,2])await blocked(f,out.segments[i]);
 assert.match(out.segments[1].issue.message,/核对/u);
 assert.equal(out.segments[0].taskId,events('create')[0].id);
 assert.equal((await collect(f,'第1集第1段')).delivered,1);
});
await test('B1-contradictions',async()=>{
 c.reply=[{accepted:false},{created:false},{success:false},{task_id:'different'},{generation_id:'wrong'},{video_id:'other'}];
 const f=await fixture('Conflicting',c.reply.map(()=>({})));await choose(f);c.root=f.root;
 const out=await say(f,token+'生成第1集');
 assert.deepEqual(out.segments.map(s=>s.status),Array(6).fill('submit_unknown'));
 await say(f,token+'生成第1集');await resume(f);await collect(f);
 for(const s of out.segments){
   const job=await state(f,s);assert.equal(job.taskId,undefined);assert.equal(job.dispatch.key,'nzt-'+s.operationId);
   assert.equal(s.submission,'受理待查');assert.equal(s.issue?.code,'SUBMIT_UNKNOWN'); // run.ts maps SEED_CONTRACT to the public issue.
 }
 for(const sub of ['accepted','nzt/tasks']){
   const entries=await fs.readdir(seed(f,sub)).catch(e=>{if(e.code==='ENOENT')return [];throw e;});
   assert.deepEqual(entries,[]);
 }
 assert.equal(events('create').length,6);assert.equal(new Set(events('create').map(r=>r.key)).size,6);
 assert.equal(events('query').length+events('download').length,0);
});
await test('B2-standard',async()=>{
 const f=await fixture('Standard',[{},{},{}]);await choose(f);
 c.receipts=[{},{status:'processing',cost:0},{status:'succeeded',cost:891}];
 const out=await say(f,token+'生成第1集');received(out,3);
 assert.deepEqual(out.segments.map(s=>s.cost),[412,0,891]);assert.equal(events('query').length,0);
 assert.equal((await collect(f)).delivered,3);
 assert.equal(events('create').length,3);assert.equal(events('download').length,3);
});
await test('B3-C4-terminal',async()=>{
 c.queries=[{status:'failed',error:'审核失败 '+key+' https://example.invalid/?sig=private'},
   {status:'failed',error:{code:451,message:'内容限制 Bearer abc https://example.invalid/private'}},
   {status:'canceled',error:'用户取消 nzt-secret'},{status:'canceled'},{status:'failed'}];
 const f=await fixture('Terminal',c.queries.map(()=>({})));await choose(f);
 const created=await say(f,token+'生成第1集');received(created,5);
 const out=await collect(f);
 const expected=['failed','failed','cancelled','cancelled','failed'];
 assert.deepEqual(out.segments.map(s=>s.status),expected);
 const reasons=['审核失败','451 内容限制','用户取消','平台已取消','平台生成失败'];
 out.segments.forEach((s,i)=>assert.ok(s.issue.message.includes(reasons[i])));
 const repeat=await say(f,token+'生成第1集');
 received(repeat,0);assert.equal(repeat.reused,5);
 assert.deepEqual(repeat.segments.map(s=>s.status),expected);
 assert.deepEqual(repeat.segments.map(s=>s.taskId),created.segments.map(s=>s.taskId));
 assert.doesNotMatch(JSON.stringify([out,repeat]),/example\.invalid|private|Bearer abc|nzt-secret/u);
 assert.equal(events('create').length,5);assert.equal(events('download').length,0);
});
await test('B4-unknown',async()=>{
 c.queries=[{id:'wrong'},{type:'image'},{status:'unexpected'},{error:'有错误'},{generation_id:'wrong'},{video_id:'wrong'},{task_id:'wrong'}];
 const f=await fixture('QueryUnknown',c.queries.map(()=>({})));await choose(f);
 const created=await say(f,token+'生成第1集');received(created,7);
 const out=await collect(f);
 assert.deepEqual(out.segments.map(s=>s.status),Array(7).fill('query_unknown'));
 assert.deepEqual(out.segments.map(s=>s.taskId),created.segments.map(s=>s.taskId));
 assert.equal(events('create').length,7);assert.equal(events('download').length,0);
});
await test('precise-selection',async()=>{
 const f=await fixture('Precise',[],1);c.root=f.root;
 await episode(f,16,[{},{},{}]);await episode(f,17,[{},{}]);await choose(f);
 received(await say(f,token+'生成第16集第1、3段和第17集第2段','generate',{entry:'yingman2'}),3);
 assert.deepEqual(events('create').map(r=>r.beforePost.ep+'/'+r.beforePost.segment),['ep-16/s01','ep-16/s03','ep-17/s02']);
 for(const entry of ['nzt2','ym2s','ym2']){
   const out=await say(f,'取回第16集第一、三段','collect',{entry});
   assert.equal(out.delivered,2);
 }
 assert.equal(events('download').length,2);assert.equal(events('create').length,3);
});
await test('retry-once',async()=>{
 const f=await fixture('Retry',[{}],1);await choose(f);c.root=f.root;c.reply=['drop'];
 const first=await say(f,token+'生成第一集');
 const cmd=['video','run','--root',f.root,'--provider','nzt','--model',NZT,'--batch',first.batchId,'--expect-scope',first.scopeHash,'--submit-only','--confirm','--retry-of',first.segments[0].operationId];
 await child(cmd);assert.equal(events('create').length,1);
 const next=await child([...cmd,'--accept-unknown-result']);received(next,1);
 const again=await child([...cmd,'--accept-unknown-result']);received(again,0);assert.equal(again.reused,1);
 assert.equal(events('create').length,2);assert.equal(events('upload').length,1);
 assert.equal(next.segments[0].operationId,again.segments[0].operationId);
 assert.notEqual(events('create')[0].key,events('create')[1].key);
 assert.equal(next.segments[0].retryOf,first.segments[0].operationId);
 await resume(f);assert.equal(events('create').length,2);
});
await test('ambiguous-batches',async()=>{
 const f=await fixture('Ambiguous',[{},{}],1);await choose(f);c.root=f.root;c.failFile='ref-01.png';
 for(const i of [1,2])received(await say(f,token+'生成第一集第'+i+'段'),0);
 c.failFile=null;
 const result=await resume(f);assert.equal(result.status,'batch_required');assert.equal(result.batches.length,2);
 assert.equal(events('create').length,0);
 received(await say(f,'继续提交原批次 '+result.batches[1].batchId,'continue'),1);
 assert.equal(events('create').length,1);
});
await test('refusal-state',async()=>{
 const f=await fixture('Rate',[{},{}]);await choose(f);c.root=f.root;c.reply=[429];
 const r=await say(f,token+'生成第1集');assert.equal(r.counts['拒收'],1);
 const again=await resume(f);assert.equal(again.counts['历史拒收'],1);
 assert.equal(events('create').length,2);
 assert.deepEqual(events('create').map(a=>a.beforePost.segment),['s01','s02']);
});
}

if(mode==='mixed'||mode==='all'){
await test('02-10-mixed',async()=>{
 const f=await fixture('Mixed',[{},{},{},{}]);await choose(f);
 c.ids=['same_task','second','same_task'];
 received(await say(f,'生成第一集第一段'),1);
 received(await say(f,sec+'生成第1集第2段'),1);
 received(await say(f,token+'生成第1集第3段'),1);
 assert.deepEqual(events('create').map(a=>a.fields.model),[YM,YM_SECONDS,NZT]);
 const args=['seedance','collect','--root',f.root,'--task','same_task'];
 await child(args);assert.equal(events('query').length,0);
 c.other=true;
 const first=await collect(f);assert.equal(first.delivered,2,JSON.stringify(first).slice(0,700));
 assert.equal(events('query').filter(x=>x.provider==='nzt').length,0);
 c.other=false;c.wrong='bad';
 const conflict=await collect(f);assert.equal(conflict.delivered,2);
 assert.equal(events('download').length,2);
 c.wrong=null;const all=await collect(f);
 assert.equal(all.delivered,3);assert.deepEqual(all.segments.map(x=>x.model),[YM,YM_SECONDS,NZT,undefined]);
 const before=logs.length;await collect(f);assert.equal(logs.length,before);
 const old=await child(['yingman','collect','--root',f.root,'--episodes','ep-1']);assert.equal(old.delivered,2);
});
await test('10-order',async()=>{
 const f=await fixture('Order',[]);await episode(f,16,[{}]);await episode(f,17,[{}]);await choose(f);
 const result=await say(f,token+'生成第16集第一段和第17集第一段');received(result,2);
 const [a,b]=result.segments;
 c.clips={[a.taskId]:'5',[b.taskId]:'other'};
 c.statuses=['processing','succeeded'];
 const r=await collect(f,'第16集第一段和第17集第一段');
 assert.equal(r.delivered,1);assert.equal(r.segments[1].output.sha256,hash(clips.other));
 const out=await collect(f,'第16集第一段');assert.equal(out.segments[0].output.sha256,hash(clips[5]));
 assert.deepEqual(events('download').map(a=>a.id),[b.taskId,a.taskId]);assert.equal(events('query').length,3);
});
await test('11-versions',async()=>{
 const f=await fixture('Versions');await choose(f);
 const one=await say(f,ym+'生成第一集第一段');received(one,1);await collect(f);
 const two=await say(f,token+'生成第一集第一段');received(two,1);
 received(await say(f,sec+'生成第一集第一段'),0);
 const three=await say(f,sec+'再生成第一集第一段一版');received(three,1);
 assert.deepEqual([one,two,three].map(r=>r.segments[0].version),[1,2,3]);
 c.status='in_progress';const waiting=await collect(f);
 assert.equal(waiting.segments[0].taskId,three.segments[0].taskId);assert.equal(waiting.delivered,0);
 c.status=null;const latest=await collect(f);assert.equal(latest.segments[0].model,YM_SECONDS);
 assert.equal(latest.reminders[0].taskId,two.segments[0].taskId);
 assert.equal(events('download').filter(a=>a.provider==='nzt').length,0);
 c.clip='other';const named=await collect(f,'第1集第1段的第二版');
 assert.equal(named.segments[0].taskId,two.segments[0].taskId);assert.equal(named.segments[0].output.sha256,hash(clips.other));
 const before=logs.length;const all=await say(f,'都取回第1集第1段','collect');
 assert.equal(all.segments.length,3);assert.equal(logs.length,before);
});
await test('12-13-quality',async()=>{
 const f=await fixture('Quality',[{seconds:29}],7);await choose(f);
 const created=await say(f,token+'生成第1集');received(created,1);
 c.queryHttp=404;assert.equal((await collect(f)).delivered,0);c.queryHttp=null;
 c.status='mystery';assert.equal((await collect(f)).segments[0].status,'query_unknown');c.status='succeeded';
 c.http=409;assert.equal((await collect(f)).delivered,0);c.http=null;
 c.cut=true;assert.equal((await collect(f)).delivered,0);c.cut=false;
 c.clip='bad';assert.equal((await collect(f)).delivered,0);
 c.clip='long';const result=await collect(f,'第一集',{OFFSET:String(96*3600000)});
 const r=result.segments[0];assert.equal(r.output.sha256,hash(clips.long));
 assert.equal(r.output.duration,30.042);assert.match(r.notes.join(' '),/30\.042.*宽高/u);
 assert.equal(hash(await fs.readFile(r.output.absolutePath)),hash(clips.long));
 const before=logs.length;c.other=true;
 const again=await collect(f);assert.equal(again.delivered,1);assert.equal(logs.length,before);
});
await test('13-wait',async()=>{
 const f=await fixture('Wait');await choose(f);
 received(await say(f,token+'生成第1集'),1);
 c.statuses=['processing','succeeded'];
 const result=await say(f,'等第一集第一段生成完再取回','collect',{},{OFFSET:'2500000'});
 assert.equal(result.delivered,1);assert.equal(events('query').length,2);assert.equal(events('create').length,1);
});
}

if(mode==='install'||mode==='all')await test('14-install',async()=>{
 const pkg=join(work,'copy'),home=join(work,'isolated-home'),profile=join(home,'.codex');
 await fs.mkdir(profile,{recursive:true});
 const env={...process.env,HOME:home,USERPROFILE:home,CODEX_HOME:profile};
 const opts={env,windowsHide:true,cwd:pkg,timeout:120000};
 await fs.mkdir(pkg,{recursive:true});
 assert.equal(resolve(execFileSync(process.execPath,['-p','require("node:os").homedir()'],opts).toString().trim()),home);
 for(const f of ['package.json','skills','scripts/seedance-codex-skills.mjs','scripts/connect-nzt-local.mjs','dist'])
   await fs.cp(f,join(pkg,f),{recursive:true});
 // The native Codex service uses the Windows profile even with HOME redirected.
 // Supply an isolated discovery adapter here. The installed smoke probes the real service.
 await fs.writeFile(join(pkg,'scripts/seedance-codex-skills.mjs'),`
   import {readdir,readFile} from 'node:fs/promises';
   import {homedir} from 'node:os';
   import {join} from 'node:path';
   export async function withSkillService(cwd,env,visit){
     const disabled=new Set();
     await visit({disableFile:path=>{disabled.add(path);return false;},async list(){
       const skills=[];
       for(const [scope,base] of [['user',homedir()],['repo',cwd]]){
         const dir=join(base,'.agents','skills');
         for(const name of await readdir(dir)){
           const path=join(dir,name,'SKILL.md');
           const found=(await readFile(path,'utf8')).split('name: ')[1].split('\\n')[0].trim();
           skills.push({scope,path,name:found,enabled:!disabled.has(path)});
         }
       }
       return [{skills}];
     }});
   }`);
 const installer='scripts/install-seedance-skills.mjs';
 const previous=['skills/yingman2/SKILL.md',installer,'scripts/seedance-skill.mjs'];
 for(const path of previous)await fs.writeFile(join(pkg,path),execFileSync('git',['show','dd43e3b:'+path],{windowsHide:true}));
 const install=(scope,extra={})=>promisify(execFile)(process.execPath,[installer,scope,'--yingman'],{...opts,env:{...env,...extra}});
 for(const scope of ['--repo','--user'])await install(scope);
 const pathOf=(scope,id)=>join(scope==='--repo'?pkg:home,'.agents','skills',id,'SKILL.md');
 previous.push('skills/nzt2/SKILL.md','skills/nzt2/agents/openai.yaml');
 for(const path of previous)await fs.writeFile(join(pkg,path),execFileSync('git',['show','3c48de7:'+path],{windowsHide:true}));
 for(const scope of ['--repo','--user']){
   assert.ok(!(await fs.readFile(pathOf(scope,'yingman2'),'utf8')).includes(legacyToken));
   await install(scope);
   assert.ok((await fs.readFile(pathOf(scope,'yingman2'),'utf8')).includes(legacyToken));
   await assert.rejects(fs.stat(pathOf(scope,'nzt-wan3')),{code:'ENOENT'});
 }
 for(const path of previous)await fs.copyFile(path,join(pkg,path));
 const checkpoint=join(pkg,'interrupt.mjs');
 await fs.writeFile(checkpoint,"import {registerHooks} from 'node:module';registerHooks({load(u,c,next){const r=next(u,c);return u.endsWith('install-seedance-skills.mjs')?{...r,source:Buffer.from(r.source).toString().replace('applied.push(u);','applied.push(u);throw Error(\\'interrupted\\');')}:r;}})");
 const before=await fs.readFile(pathOf('--repo','yingman2'),'utf8');
 assert.ok(before.includes(legacyToken)&&!before.includes(wan));
 await assert.rejects(install('--repo',{NODE_OPTIONS:'--import='+pathToFileURL(checkpoint).href}),/interrupted/u);
 assert.equal(await fs.readFile(pathOf('--repo','yingman2'),'utf8'),before);
 for(const scope of ['--repo','--user']){
   const path=pathOf(scope,'ym2s'),text=await fs.readFile(path,'utf8');
   await fs.writeFile(path,'local customizations');
   await assert.rejects(install(scope),/Existing entry differs/u);
   assert.equal(await fs.readFile(path,'utf8'),'local customizations');
   await fs.writeFile(path,text);
   await install(scope);await install(scope);
   for(const id of ['yingman2','ym2','ym2s','nzt2'])assert.ok((await fs.readFile(pathOf(scope,id),'utf8')).includes('name: '+id));
   assert.ok((await fs.readFile(pathOf(scope,'yingman2'),'utf8')).includes(wan));
   for(const id of ['nzt2','yingman2']){
     const content=await fs.readFile(pathOf(scope,id),'utf8');
     assert.ok(content.includes(token)&&!content.includes(legacyToken));
   }
   assert.ok((await fs.readFile(pathOf(scope,'nzt-wan3'),'utf8')).includes('name: nzt-wan3-720p9:16\n'));
   const yaml=join(pathOf(scope,'nzt2'),'../agents/openai.yaml'),original=await fs.readFile(yaml);
   assert.ok(original.includes(token)&&!original.includes(legacyToken));
   await fs.writeFile(yaml,'custom');
   await assert.rejects(install(scope),/Existing entry differs/u);
   assert.equal(await fs.readFile(yaml,'utf8'),'custom');await fs.writeFile(yaml,original);
 }
 const isolated=join(pkg,'dist/cli/main.js');
 const info=await child(['nzt','auth-status'],{METASOCLI_NZT_VIDEO_API_KEY:''},isolated);
 assert.equal(info.configured,false);
 const story=await fixture('NoCredentials',[{}],1);await choose(story);
 const preview=await child(['video','run','--root',story.root,'--provider','nzt','--model',NZT,'--episodes','ep-1'],{METASOCLI_NZT_VIDEO_API_KEY:''},isolated);
 assert.equal(preview.state,'prepared');
 const blocked=await child(['video','run','--root',story.root,'--provider','nzt','--model',NZT,'--batch',preview.batchId,'--expect-scope',preview.scopeHash,'--submit-only','--confirm'],{METASOCLI_NZT_VIDEO_API_KEY:''},isolated);
 received(blocked,0);
 assert.equal(events('create').length+events('upload').length,0);
 if(process.platform==='win32'){
   const credentials=await import(pathToFileURL(join(pkg,'dist/niuzhatian/credentials.js')));
   const page=spawn(process.execPath,['scripts/connect-nzt-local.mjs'],{...opts,env:{...env,METASOCLI_NZT_VIDEO_API_KEY:''}});
   const exit=once(page,'exit');
   try{
     const [line]=await once(createInterface({input:page.stdout}),'line');
     const url=new URL(JSON.parse(line).setupUrl);
     assert.equal(url.hostname,'127.0.0.1');
     const post=origin=>fetch(url,{method:'POST',headers:{origin,'content-type':'application/x-www-form-urlencoded'},body:'apiKey='+key});
     assert.equal((await post('https://invalid.example')).status,403);
     assert.equal((await post(url.origin)).status,200);
     assert.equal((await exit)[0],0);
     assert.ok(!String(await fs.readFile(credentials.NZT_VIDEO_CREDENTIAL_FILE)).includes(key));
     assert.ok(await credentials.loadNztApiKey({env:{}})===key);
     await assert.rejects(credentials.saveNztApiKey(other),{code:'CREDENTIAL_EXISTS'});
   }finally{page.kill();}
 }
 await write('upgrade.json',{loopbackDPAPI:process.platform==='win32',baseline:['dd43e3b','3c48de7'],home,pkg,rollback:true,customBodyAndYamlPreserved:true,bothScopes:true,repeat:true,missingCredential:info});
});
}finally{server.close();}
