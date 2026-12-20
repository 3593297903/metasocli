// Transport probes and durable lifecycle tests share the same local HTTP receiver.
// Run after build: node scripts/video-receipt-smoke.mjs <evidence> [wire|orders|all] [case-regex]
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {Socket} from 'node:net';
import {randomUUID} from 'node:crypto';
import {join,resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import * as fs from 'node:fs/promises';
import {initializeStory,importStory} from '../dist/core/project.js';
import {runCli} from '../dist/cli/main.js';
import {YingmanClient} from '../dist/yingman/client.js';
import {NztClient} from '../dist/niuzhatian/client.js';
import {ZhiyingClient} from '../dist/zhiying/client.js';
import {planRequest} from '../dist/seedance/request.js';
import {save,seedOperation,prepare,initial,batchAuthorized,batchAttempt,markGenerating,receipt,taskIndex} from '../dist/seedance/store.js';
import {canonicalSha256,sha256Hex as sha} from '../dist/storage/canonical.js';
import {png} from './image-workflow-fixture.mjs';

const target=resolve(process.argv[2]??'.work/video-receipt-smoke');
await fs.mkdir(target,{recursive:true});
const base=await fs.mkdtemp(join(target,'probe-')),mode=process.argv[3]??'all',pattern=new RegExp(process.argv[4]??'.','u');
console.log(base);
const iso=join(base,'isolated');
await fs.mkdir(iso);
for(const k of Object.keys(process.env))if(/API_KEY|KEY_ID|SECRET|TOKEN|^CODEX_|^NODE_OPTIONS|^METASO_|^VITEST/iu.test(k))delete process.env[k];
for(const k of ['HOME','USERPROFILE','TEMP','TMP','TMPDIR','APPDATA','LOCALAPPDATA','CODEX_HOME','METASO_RUNTIME_DIR'])process.env[k]=iso;
const fixture=JSON.parse(await fs.readFile(new URL('../tests/fixtures/zhiying/expected.json',import.meta.url),'utf8'));
assert.equal(fixture.mode,'OFFLINE_FIXTURE_ONLY');
const prefixes=['video_sd26l1_','video_sd26l3_','video_sd25jw1_','video_sd25fb2_'];
const ym='yingman',nzt='nzt',zy='zhiying';
const lines=[
  {entry:'ym2',provider:ym,model:'seedance-2.5-max',createPath:'/v1/videos'},
  {entry:'ym2s',provider:ym,model:'guan-seedance-2.5',createPath:'/v1/videos'},
  {entry:'nzt2',provider:nzt,model:'m-1b16a005c2',createPath:'/v1/generations'},
  {entry:'nzt-wan3',provider:nzt,model:'m-4ba856d394',createPath:'/v1/generations'},
  ...fixture.lines.map((line,i)=>({...line,provider:zy,prefix:prefixes[i]}))
];
const origins={[ym]:'https://yingman.xlapis.com',[nzt]:'https://cn3.niuzhatian.com',[zy]:'https://zhiyingai.org'};
const secrets=[],keys={};
function setAccount(provider){
  const key=(provider===nzt?'nzt-':'')+randomUUID();
  secrets.push(key);
  process.env['METASOCLI_'+provider.toUpperCase()+'_VIDEO_API_KEY']=keys[provider]=key;
}
for(const provider of Object.keys(origins))setAccount(provider);
const clients={[ym]:YingmanClient,[nzt]:NztClient,[zy]:ZhiyingClient};
const idFor=(line,n)=>line.prefix?line.prefix+String(n).padStart(24,'0'):'task_'+line.entry+'_'+n;
const pathOf=(line,id)=>line.createPath+'/'+id;
const makeOrder=(line,id,prompt)=>({id,model:line.model,type:'video',prompt,status:'queued',
  ...(line.provider===zy?{cost_points:line.points720p}:line.provider===nzt?{cost:412}:{})});
const done=line=>line.provider===ym?'completed':'succeeded';
const active=line=>line.provider===ym?'in_progress':'processing';
const catalog=()=>({data:fixture.lines.map(line=>({id:line.model,media_type:'video',status:'available',available:true,
  resolutions:{'720p':{durations:[5],points_per_generation:line.points720p}},aspect_ratios:['9:16'],
  reference_limits:line.maxReferences,minimum_balance_points:line.minBalance,billing_mode:'per_generation'}))});
const events=[],results=[],errors=[],tasks=new Map();
let current,scenario,phase,reply,clip,next=0,checkpoint;
const store=async(file,obj)=>{
  const data=JSON.stringify(obj,null,2);
  if(secrets.some(k=>data.includes(k))||data.includes('placeholder-signature')||data.includes('test-cookie'))
    throw Error('Unexpected sensitive test evidence');
  await fs.writeFile(join(base,file),data+'\n');
};
const server=createServer((req,res)=>receive(req,res).catch(e=>{errors.push(e.message);res.destroy();}));
async function receive(req,res){
  const provider=req.headers['x-local-provider'];
  assert.ok(Object.hasOwn(origins,provider));
  if(req.headers['x-local-signed'])assert.ok(provider===zy&&!req.headers.authorization);
  else assert.ok(req.headers.authorization==='Bearer '+keys[provider]);
  assert.ok(!req.headers.cookie);
  const path=req.url,kind=path==='/v1/models'||path==='/v1/usage'||path==='/v1/balance'?'preflight':
    req.method==='POST'?'create':path.endsWith('/content')?'download':'query';
  const row={scenario,phase,seq:events.length+1,kind,provider,path,method:req.method,owner:sha(keys[provider]).slice(0,12)};
  events.push(row);
  const json=(body,status=200,headers={})=>{
    row.http=status;
    res.writeHead(status,{'Content-Type':'application/json',...headers});
    res.end(JSON.stringify(body));
  };
  if(kind==='preflight')return json(path!=='/v1/models'?{balance:1000000}:provider===zy?catalog():{
    data:lines.filter(l=>l.provider===nzt).map(l=>({id:l.model,type:'video',durations:[5],
      resolutions:['720p'],aspect_ratios:['9:16'],price:{unit:'per_task'}}))});
  const chunks=[];for await(const chunk of req)chunks.push(chunk);
  const bytes=Buffer.concat(chunks);
  let line,id,prompt;
  if(kind==='create'){
    const fields=provider===ym?Object.fromEntries(await new Response(bytes,{headers:{'Content-Type':req.headers['content-type']}}).formData()):JSON.parse(bytes);
    line=lines.find(l=>l.model===fields.model);assert.ok(line);
    assert.equal(path,line.createPath);assert.equal(provider,line.provider);
    prompt=fields.prompt;assert.ok(prompt);
    id=checkpoint??idFor(line,++next);
    row.bodyHash=sha(bytes);row.key=req.headers['idempotency-key'];
    if(provider!==ym)assert.ok(row.key);
  }else{
    id=path.split('/').at(kind==='download'?-2:-1);
    const task=tasks.get(keys[provider]+'/'+id);
    assert.ok(task,'unknown task '+id);
    ({line,prompt}=task);
    assert.equal(provider,line.provider);assert.equal(path,pathOf(line,id)+(kind==='download'?'/content':''));
  }
  Object.assign(row,{model:line.model,entry:line.entry,promptHash:sha(prompt),id});
  const standard=makeOrder(line,id,prompt);
  if(kind==='query'){
    standard.status=done(line);
    if(line.entry==='zy25l2')standard.result_url=origins[zy]+pathOf(line,id)+'/content?sig=placeholder-signature';
  }
  const patch=reply?.({kind,line,id,standard,row,prompt})??{};
  if(kind==='download'){
    if(patch.truncate){row.truncated=true;res.writeHead(200,{'Content-Length':66,'Content-Type':'video/mp4'});return res.end(clip.subarray(0,66));}
    row.sha256=sha(clip);res.writeHead(200,{'Content-Type':'video/mp4','Content-Length':clip.length});return res.end(clip);
  }
  const status=patch.http??(kind==='create'&&provider===zy?202:200);
  if(patch.drop){row.fault='disconnect';return res.destroy();}
  if(patch.timeout){row.fault='timeout';return;}
  if(patch.truncated){row.fault='invalid-json';res.writeHead(status);return res.end('{"id":');}
  const data=patch.data??{...standard,...patch.diff};
  row.fields=Object.keys(data);row.receivedStatus=data.status;
  row.echoIds=[data.id,data.task_id,data.generation_id,data.video_id].filter(Boolean);
  if(data.prompt)row.echoPromptHash=sha(data.prompt);
  if(kind==='create'&&status>=200&&status<300&&(data.id===id||data.task_id===id))
    tasks.set(keys[provider]+'/'+id,{line,prompt});
  return json(data,status,patch.headers);
}
await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
const port=server.address().port,connect=Socket.prototype.connect,native=globalThis.fetch;
Socket.prototype.connect=function(...args){
  const opts=Array.isArray(args[0])?args[0][0]:args[0];
  if(opts.host!=='127.0.0.1'||Number(opts.port)!==port)throw Error('Unexpected network target');
  return connect.apply(this,args);
};
globalThis.fetch=(url,init={})=>{
  const u=new URL(url),provider=Object.keys(origins).find(p=>origins[p]===u.origin);
  if(!provider)throw Error('Unexpected endpoint');
  const headers=new Headers(init.headers);headers.set('x-local-provider',provider);
  // A local stalled reply uses a short signal at the test transport boundary only.
  if(u.search==='?sig=placeholder-signature'){headers.set('x-local-signed','yes');u.search='';}
  const signal=phase==='timeout'?AbortSignal.timeout(1000):init.signal;
  return native('http://127.0.0.1:'+port+u.pathname+u.search,{...init,headers,signal,redirect:'manual',dispatcher:undefined});
};
function stats(since){
  return Object.fromEntries(['create','query','download','preflight'].map(kind=>[kind,events.slice(since).filter(r=>r.kind===kind).length]));
}
async function check(id,line,test){
  const label=id+'-'+line.entry;
  if(!pattern.test(label))return;
  scenario=label;phase='start';reply=undefined;checkpoint=undefined;
  current={id,scenario,entry:line.entry,observations:[],passed:false};
  const start=events.length;
  try{
    await test();
    assert.deepEqual(errors,[]);
    current.passed=true;
    console.log(scenario,'passed',stats(start));
  }finally{
    current.actual=stats(start);results.push(current);
    await store('requests.json',events);
    await store('results.json',results);
  }
}
const prompt='清晨的窗边。\n甲：“请打开参考图1。”';
async function probe(line,name,response,expected,opts={}){
  phase=name;reply=response;
  const {model,provider}=line,client=new clients[provider](keys[provider]);
  const request=planRequest({assets:[]},{id:'s1',duration:5,targetDurationSeconds:5,parameters:{ratio:'9:16'},
    prompt,promptHash:sha(prompt),references:[],seedance:{assets:[]}},model);
  const operationId=randomUUID(),scope={projectId:randomUUID(),episodeId:'ep-1',segmentId:'s1'};
  const requestHash=canonicalSha256({...scope,request});
  const job={operationId,model,provider,credentialRef:client.credentialRef,attempt:1,requestHash,inputHash:requestHash,...scope,
    planId:randomUUID(),planHash:sha('scope'),schemaVersion:1,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString(),revision:0};
  const body=JSON.stringify({model,prompt}),payload={type:'application/json',body};
  if(provider===ym){
    job.status='prepared';job.route='auto';
    const temp=await fs.mkdtemp(join(base,'post-'));await save(temp,job);
    Object.assign(payload,(await client.preflight(temp,job,request)).payload);
  }else{
    job.status='submitting';
    job.dispatch={body,bodyHash:sha(body),key:provider===zy?'zy-'+operationId.replaceAll('-',''):'nzt-'+operationId};
  }
  const mark=events.length;
  const outcome={name,operationId};current.observations.push(outcome);
  try{job.taskId=await client.create(model,payload,job);outcome.state='accepted';outcome.taskId=job.taskId;}
  catch(e){
    outcome.state=e.createRejected?'rejected':'unknown';outcome.code=e.code??e.status;
    outcome.candidate=job.candidateTaskId;outcome.cooldown=e.accountCooldown;outcome.retryMs=e.retryMs;
  }
  assert.equal(events.length,mark+1);
  const sent=events.at(-1);
  assert.equal(sent.kind,'create');assert.equal(sent.promptHash,sha(prompt));
  assert.equal(outcome.state,expected,name+' '+JSON.stringify(outcome));
  if(opts.pause!==undefined)assert.equal(outcome.cooldown,opts.pause);
  if(opts.candidate)assert.ok(outcome.candidate);
  if(opts.retry)assert.ok(outcome.retryMs>=opts.retry);
  if(expected==='accepted'){assert.equal(job.taskId,sent.id);assert.ok(tasks.has(keys[provider]+'/'+job.taskId));}
  else assert.equal(job.taskId,undefined);
  return {client,job,request,outcome};
}
async function observe(record,name,patch,expected){
  const {client,job,request}=record;
  phase=name;reply=patch;
  const mark=events.length;
  const result={name,taskId:job.taskId};
  current.observations.push(result);
  try{
    const q=await client.query(job.taskId,job.model,false,request,job);
    result.state=q.status;result.reason=q.reason;
  }catch(e){result.state='query_unknown';result.code=e.code;assert.equal(e.code,'SEED_CONTRACT');}
  assert.equal(events.length,mark+1);
  assert.equal(events.at(-1).id,job.taskId);assert.equal(events.at(-1).kind,'query');
  assert.equal(result.state,expected,name);
  return result;
}

async function wire(line){
  const {provider}=line;
  await check('S2-01',line,async()=>{
    const cases=[{error:{message:'已建单，请查询原任务'}},{error:{message:'已进入队列'}},
      {message:'已受理',error:{message:'请求异常',accepted:false}},{accepted:false,data:{message:'请勿重复下单'}},
      {accepted:false,error:{data:{message:'已扣费'}}},{accepted:false,message:'accepted, do not retry'}];
    for(const [i,data] of cases.entries())await probe(line,'400-'+i,()=>({http:400,data}),'unknown');
  });
  await check('S2-02',line,async()=>{
    for(const fault of ['drop','timeout','truncated'])await probe(line,fault,()=>({[fault]:true}),'unknown');
    for(const http of [409,429,503])await probe(line,'http-'+http,()=>({http,data:http===409?{accepted:false}:{error:{message:'请求异常'}},
      headers:http===429?{'retry-after':'12','x-ratelimit-scope':'account'}:{}}),'unknown',http===429?{pause:true,retry:12000}:{});
    for(const [field,value] of [['cost_points',258],['cost',68],['generation_id','order'],['status_url','/v1/task'],['status','processing']])
      await probe(line,'conflict-'+field,()=>({http:400,data:{accepted:false,data:{[field]:value}}}),'unknown');
    await probe(line,'conflict-location',({id})=>({http:400,data:{accepted:false},headers:{location:pathOf(line,id)}}),'unknown');
  });
  await check('S2-03',line,async()=>{
    await probe(line,'refusal',()=>({http:422,data:{error:{message:'本次未建单，素材被拒收'}}}),'rejected',{pause:false});
    await probe(line,'normal-after-refusal',undefined,'accepted');
    await probe(line,'cooldown',()=>({http:429,headers:{'retry-after':'10'},data:{error:{scope:'account',message:'本次未受理'}}}),
      'rejected',{pause:true,retry:10000});
  });
  await check('S2-04',line,async()=>{
    for(const code of [401,402,403])for(const refused of [false,true]){
      const data=refused?{accepted:false,error:{message:'请求未受理'}}:{error:{message:'请求异常'}};
      await probe(line,code+(refused?'-refused':'-ambiguous'),()=>({http:code,data}),refused?'rejected':'unknown',{pause:true});
    }
  });
  await check('S3-01',line,async()=>{
    for(const field of ['accepted','created','success','task_id','generation_id','video_id']){
      const value=field.endsWith('_id')?'different':false;
      await probe(line,field,()=>({diff:{[field]:value}}),'unknown',{candidate:provider===zy});
    }
  });
  await check('S3-02',line,async()=>{
    await probe(line,'minimal',({id,standard})=>({data:provider===nzt?{...standard,prompt:undefined}:{id}}),'accepted');
    await probe(line,'immediate',()=>({diff:{status:done(line)}}),'accepted');
  });
  await check('S3-03',line,async()=>{
    const accepted=await probe(line,'origin',undefined,'accepted');
    for(const status of ['failed','canceled','cancelled'])for(const type of ['string','object','missing']){
      const msg='测试原因 '+keys[provider]+' cookie=test-cookie https://cdn.invalid/?sig=placeholder-signature';
      const error=type==='string'?msg:type==='object'?{message:msg,code:456}:undefined;
      const result=await observe(accepted,status+'-'+type,()=>({diff:{status,error}}),status==='failed'?'failed':'cancelled');
      assert.ok(result.reason);if(type!=='missing')assert.match(result.reason,/测试原因/u);
    }
  });
  await check('S3-04',line,async()=>{
    const accepted=await probe(line,'origin',undefined,'accepted');
    for(const [field,value] of [['id','foreign'],['task_id','foreign'],['generation_id','foreign'],['video_id','foreign'],
      ['type','image'],['status','in-unknown-state'],['error',{message:'无法生成'}],['accepted',false],['created',false],['success',false]])
      await observe(accepted,'wrong-'+field,()=>({diff:{[field]:value}}),'query_unknown');
    await observe(accepted,'recheck-original',undefined,'completed');
  });
  if(provider===zy){
    if(line.entry==='zy25l2'){
      await check('Z3-01',line,async()=>{
        for(const field of ['id','task_id','location']){
          const accepted=await probe(line,field,({id})=>({data:field==='task_id'?{task_id:id}:{id},
            headers:field==='location'?{location:origins[zy]+pathOf(line,id)}:{}}),'accepted');
          assert.match(accepted.job.taskId,/^video_sd25fb2_[a-z0-9]{24}$/u);
          await observe(accepted,field+'-original',undefined,'completed');
        }
      });
      await check('Z3-02',line,async()=>{
        for(const prefix of ['video_discount_','video_muse_','video_foreign_','image_','video_sd26l3_','video_sd25jw1_','video_sd26l1_']){
          const id=prefix+'a'.repeat(24);
          await probe(line,prefix,()=>({data:{id}}),'unknown',{candidate:true});
        }
        await probe(line,'wrong-length',({id})=>({data:{id:id.slice(0,-1)}}),'unknown',{candidate:true});
        await probe(line,'other-host',({id})=>({headers:{location:'https://other.invalid'+pathOf(line,id)}}),'unknown',{candidate:true});
        await probe(line,'id-mismatch',()=>({diff:{task_id:'foreign'}}),'unknown',{candidate:true});
      });
    }
    await check('Z4-02',line,async()=>{
      const pending={status:'review',error:{message:'pending'}};
      for(const [name,patch] of Object.entries({conflict:{task_id:'foreign'},denied:{accepted:false},badSource:{status_url:'/error'},
        failure:{error:{message:'failed'}},ambiguous:{error:{message:'uncertain'}},wrongCode:{error:{code:422,message:'pending'}}}))
        await probe(line,name,()=>({diff:{...pending,...patch}}),'unknown',{candidate:true});
      const good=await probe(line,'review',()=>({diff:pending}),'accepted');
      await observe(good,'wrong-id',()=>({diff:{...pending,id:'other'}}),'query_unknown');
      await observe(good,'still-pending',()=>({diff:pending}),'review');
      const failed=await observe(good,'resolved',()=>({diff:{status:'failed',error:{message:'审核明确失败'}}}),'failed');
      assert.match(failed.reason,/审核明确失败/u);
    });
  }
}

const read=async path=>JSON.parse(await fs.readFile(path,'utf8'));
const absent=async p=>assert.rejects(fs.access(p),{code:'ENOENT'});
function seed(root,...parts){return join(root,'.metasocli','seedance',...parts);}
const acceptedFile=(root,op)=>seed(root,'accepted',op+'.json');
async function story(n=1){
  const root=await fs.mkdtemp(join(base,'test-'));
  await initializeStory(root,'Fixture');
  await episode(root,n);
  return root;
}
async function episode(root,n,revised=false,assets=[]){
  const source=join(root,'prompt-'+randomUUID()+'.txt');
  let text='';
  const segments=Array.from({length:n},(_,i)=>{
    const start=text.length;text+=(revised?assets.length?'原始旧镜头':'整理后的镜头':'测试镜头')+(i+1)+'\n'+prompt+'\n';
    return {id:'s'+(i+1),start,end:text.length,duration:5,references:[],seedance:{assets,requireAudio:true}};
  });
  await fs.writeFile(source,text);
  await importStory(root,{episodeId:'ep-1',kind:'video-prompts',source,segments},revised);
}
async function cli(args,name){
  phase=name;
  const mark=events.length;
  const {exitCode,data}=await runCli(args);
  const rows=data.segments?.map(s=>({state:s.status,rawStatus:s.rawStatus,id:s.taskId,operation:s.operationId,issue:s.issue?.code,
    submission:s.submission,version:s.version,sha256:s.output?.sha256,path:s.output?.absolutePath,notes:s.notes}));
  current.observations.push({name,exitCode,issue:data.error?.code,accepted:data.accepted,reused:data.reused,
    delivered:data.delivered,counts:stats(mark),batchId:data.batchId,rows});
  if(args[1]==='collect'){assert.equal(stats(mark).create,0);assert.equal(stats(mark).preflight,0);}
  assert.deepEqual(errors,[]);
  return data;
}
async function freeze(root,line,n){
  const cmd=['video','run','--root',root,'--provider',line.provider,'--model',line.model];
  let scope=['--episodes','ep-1'];
  if(n){
    const p=join(root,'choice-'+n+'.json');
    await fs.writeFile(p,JSON.stringify({schemaVersion:1,episodes:[{episodeId:'ep-1',segmentIds:['s'+n]}]}));
    scope=['--selection',p];
  }
  const result=await cli([...cmd,...scope],'preview');
  assert.ok(result.batchId&&result.scopeHash,JSON.stringify(result.error));
  return [...cmd,'--batch',result.batchId,'--expect-scope',result.scopeHash,'--submit-only','--confirm'];
}
const collect=(root,name,...opts)=>cli(['seedance','collect','--root',root,'--episodes','ep-1',...opts],name);
async function unknown(root,r){
  assert.equal(r.status,'submit_unknown',JSON.stringify(r.issue));
  const job=await seedOperation(root,r.operationId);assert.ok(job);assert.equal(job.taskId,undefined);
  assert.equal(job.status,'submit_unknown');assert.ok(job.requestHash);
  await absent(acceptedFile(root,r.operationId));
  if(job.candidateTaskId)await absent(await taskIndex(root,job,job.candidateTaskId));
  return job;
}
async function checked(root,r){
  const job=await seedOperation(root,r.operationId);
  assert.ok(job.taskId);assert.equal(job.taskId,r.taskId);
  assert.equal((await read(acceptedFile(root,r.operationId))).identity.taskId,r.taskId);
  assert.equal(await read(await taskIndex(root,job,job.taskId)),r.operationId);
  return job;
}
async function controls(line){
  await check('S2-05',line,async()=>{
    const root=await story(),cmd=await freeze(root,line),mark=events.length;
    reply=()=>({http:400,data:{error:{message:'已建单，请查询原任务'}}});
    const a=await cli(cmd,'first');
    assert.equal(stats(mark).create,1);
    const old=await unknown(root,a.segments[0]);
    reply=undefined;
    const retry=[...cmd,'--retry-of',old.operationId];
    const ordinary=await cli(retry,'ordinary-retry');assert.ok(JSON.stringify(ordinary).includes('RETRY_CONFLICT'));
    await cli(cmd,'repeat');await cli([...cmd,'--continue-submission'],'continue');
    await collect(root,'unknown-collect');
    assert.equal(stats(mark).create,1);assert.equal(stats(mark).query,0);
    const grant=[...retry,'--accept-unknown-result'];
    const once=await cli(grant,'authorized');
    assert.equal(once.accepted,1,JSON.stringify(once.segments?.[0]?.issue));
    const child=await checked(root,once.segments[0]);assert.equal(child.retryOf,old.operationId);
    const parent=await seedOperation(root,old.operationId);
    assert.equal(parent.successorId,child.operationId);assert.equal(parent.status,'submit_unknown');
    assert.equal(parent.requestHash,child.requestHash);
    const replay=await cli(grant,'same-authorization');
    assert.equal(replay.segments[0].operationId,child.operationId);
    assert.equal(replay.accepted,0);assert.equal(replay.reused,1);
    assert.equal(stats(mark).create,2);
    const keys=events.slice(mark).filter(r=>r.kind==='create').map(r=>r.key);
    if(line.provider!==ym)assert.equal(new Set(keys).size,2);
    current.retry={old:old.operationId,child:child.operationId,requestHash:child.requestHash,keys,previous:parent.status};
  });
  await check('S3-01-cli',line,async()=>{
    const fields=['accepted','success','created','generation_id','video_id','task_id'];
    const patches=fields.map(k=>({diff:{[k]:k.endsWith('_id')?'foreign':false}}));
    for(const data of [{error:{message:'已建单，请查询原任务'}},{error:{message:'已进入队列'}},{message:'已受理',error:{message:'请求异常'}}])
      patches.push({http:400,data});
    const n=patches.length,root=await story(n),cmd=await freeze(root,line),mark=events.length;
    reply=({kind})=>kind==='create'?patches.shift():undefined;
    const first=await cli(cmd,'contradictions');
    assert.equal(first.segments?.length,n);assert.equal(patches.length,0);
    const creates=events.slice(mark).filter(r=>r.kind==='create');assert.equal(creates.length,n);
    for(const [i,row] of first.segments.entries()){
      const job=await unknown(root,row);
      await absent(await taskIndex(root,job,creates[i].id));
      if(job.dispatch)assert.equal(job.dispatch.bodyHash,creates[i].bodyHash);
    }
    reply=undefined;
    await cli(cmd,'replay-every-segment');
    await cli([...cmd,'--continue-submission'],'resume-every-segment');
    await collect(root,'no-candidate-lookup');
    assert.equal(stats(mark).create,n);assert.equal(stats(mark).query+stats(mark).download,0);
  });
  await check('S2-03-cli',line,async()=>{
    const root=await story(2),cmd=await freeze(root,line),mark=events.length;
    reply=({kind})=>kind==='create'&&stats(mark).create===1?
      {http:422,data:{accepted:false,error:{message:'请求未受理，素材被拒收'}}}:undefined;
    const r=await cli(cmd,'refused-first');
    assert.equal(r.segments[0].status,'failed');assert.equal(r.segments[0].submission,'拒收');
    assert.ok(!r.segments[0].taskId);assert.equal(stats(mark).create,2);assert.equal(r.accepted,1);
    await checked(root,r.segments[1]);
  });
  await check('S2-04-cli',line,async()=>{
    const root=await story(3),cmd=await freeze(root,line),mark=events.length;
    reply=({kind})=>kind==='create'&&stats(mark).create===2?{http:401,data:{error:{message:'请求异常'}}}:undefined;
    const first=await cli(cmd,'account-paused');
    assert.equal(stats(mark).create,2);await checked(root,first.segments[0]);await unknown(root,first.segments[1]);
    assert.equal(first.segments[2].submission,'未提交');assert.match(first.segments[2].issue.code,/ACCOUNT_PAUSED|ACCOUNT_COOLDOWN/u);
    reply=undefined;
    const data=await cli(['seedance','collect','--root',root,'--operation',first.segments[0].operationId],'collect-paused');
    assert.equal(data.delivered,1);assert.equal(stats(mark).create,2);
    setAccount(line.provider);
    const other=await story(),normal=await cli(await freeze(other,line),'unrelated-account');
    assert.equal(normal.accepted,1);assert.equal(stats(mark).create,3);
  });
}

async function received(result,n){
  assert.equal(result.delivered,n,JSON.stringify(result.segments?.map(s=>s.issue)));
  const files=result.segments.filter(r=>r.output);
  assert.equal(files.length,n);
  for(const r of files){
    assert.equal(r.output.sha256,sha(clip));
    assert.equal(sha(await fs.readFile(r.output.absolutePath)),sha(clip));
    assert.ok(r.output.absolutePath.includes(r.operationId));
  }
}
async function verifyQueries(line){
  await check('S3-04-cli',line,async()=>{
    const root=await story(),cmd=await freeze(root,line),mark=events.length;
    const first=await cli(cmd,'submit');
    const job=await checked(root,first.segments[0]);
    for(const [field,value] of [['id','foreign'],['generation_id','foreign'],['type','image'],['status','unknown_state'],['error','出现错误']]){
      reply=()=>({diff:{[field]:value}});
      const wrong=await collect(root,'query-'+field);
      assert.equal(wrong.delivered,0);
      const state=await checked(root,wrong.segments[0]);
      assert.equal(state.status,'query_unknown');assert.equal(state.taskId,job.taskId);assert.ok(!state.output);
      assert.equal(stats(mark).download,0);
    }
    reply=undefined;
    await received(await collect(root,'corrected'),1);
    assert.equal(stats(mark).create,1);assert.equal(stats(mark).download,1);
  });
  if(line.provider===nzt)await check('S4-01',line,async()=>{
    const root=await story(2),cmd=await freeze(root,line),mark=events.length;
    const send=await cli(cmd,'submit');assert.equal(send.accepted,2);
    const jobs=await Promise.all(send.segments.map(r=>checked(root,r)));
    current.dispatch=jobs.map(j=>({operationId:j.operationId,id:j.taskId,bodyHash:j.dispatch.bodyHash,
      promptHash:sha(JSON.parse(j.dispatch.body).prompt)}));
    assert.deepEqual(current.dispatch.map(j=>j.bodyHash),events.slice(mark).filter(e=>e.kind==='create').map(e=>e.bodyHash));
    reply=({kind,id,prompt})=>kind==='query'?{diff:{prompt:id===jobs[0].taskId?'另一集的正文':prompt.replaceAll('\n','\r\n')}}:undefined;
    const wrong=await collect(root,'one-wrong');
    await received(wrong,1);
    assert.equal(wrong.segments[0].status,'query_unknown');
    assert.equal(wrong.segments[0].taskId,jobs[0].taskId);
    assert.equal(stats(mark).download,1);assert.equal(events.find(e=>e.scenario===scenario&&e.kind==='download').id,jobs[1].taskId);
    reply=undefined;
    const corrected=await collect(root,'corrected');
    await received(corrected,2);
    for(const row of corrected.segments)assert.equal((await checked(root,row)).promptEcho,'matched');
    assert.equal(stats(mark).query,3);assert.equal(stats(mark).download,2);assert.equal(stats(mark).create,2);
  });
}
async function legacy(){
  await check('S4-02',lines[2],async()=>{
    const root=await story(3),mark=events.length;
    const image=png(1);await fs.writeFile(join(root,'ref.png'),image);
    await episode(root,3,true,[{role:'reference_image',mime:'image/png',path:'ref.png',sha256:sha(image)}]);
    const models=['m-b7b1964a8a','sd-2.5-fullblood','sd-2.5-fullblood'],files=[],jobs=[];
    for(const [i,model] of models.entries()){
      const selection={schemaVersion:1,episodes:[{episodeId:'ep-1',segmentIds:['s'+(i+1)]}]};
      const plan=await prepare(root,model,1,{selection}),item=plan.items[0],job=initial(plan,item);
      job.credentialRef=new NztClient(keys[nzt]).credentialRef;
      const account=seed(root,'accounts',plan.batchId+'.json');
      await fs.mkdir(seed(root,'accounts'),{recursive:true});
      await fs.writeFile(account,JSON.stringify({credentialRef:job.credentialRef,scopeHash:plan.scopeHash,provider:nzt}));
      await save(root,job);await batchAuthorized(root,plan,true);await batchAttempt(root,plan,item,job);
      const body=JSON.stringify({model,resolution:'720p',duration:5,aspect_ratio:'9:16',prompt:item.request.prompt,media:[{id:'old_ref',type:'image'}]});
      job.dispatch={body,bodyHash:sha(body),key:'nzt-'+job.operationId};
      await markGenerating(root,job);const id='legacy_task_'+i;
      tasks.set(keys[nzt]+'/'+id,{line:{...lines[2],entry:i?'tt':'xiaoyue',model},prompt:item.request.prompt});
      await receipt(root,job,id,{status:'queued',rawStatus:'queued'},'create');
      files.push(account,seed(root,'plans',plan.batchId+'.json'),acceptedFile(root,job.operationId));jobs.push(job);
    }
    const digests=()=>Promise.all(files.map(async p=>sha(await fs.readFile(p))));
    current.before=await digests();
    await fs.rename(join(root,'ref.png'),join(root,'moved.png'));
    await episode(root,3,true,[]);
    const damaged=structuredClone(jobs[2]);
    damaged.dispatch.bodyHash=sha('corrupted');
    await assert.rejects(save(root,damaged),{code:'INVALID_INPUT'});
    // Simulate a damaged snapshot whose own checksum is valid, but conflicts with the original receipt.
    damaged.dispatch.body=JSON.stringify({...JSON.parse(damaged.dispatch.body),prompt:'错误快照'});
    damaged.dispatch.bodyHash=sha(damaged.dispatch.body);
    await save(root,damaged);
    current.damaged={operation:damaged.operationId,id:damaged.taskId,intended:jobs[2].dispatch.bodyHash,actual:damaged.dispatch.bodyHash};
    reply=()=>({diff:{prompt:'其他故事'}});
    const wrong=await collect(root,'old-wrong-echo');assert.equal(wrong.delivered,0);
    assert.equal(stats(mark).query,2);assert.equal(stats(mark).download,0);
    reply=({id})=>({diff:{model:id.endsWith('0')?'小月 2.5':'Se2.5 TT',prompt:undefined}});
    const correct=await collect(root,'old-no-echo');
    await received(correct,2);
    assert.ok(correct.segments[2].issue);assert.ok(!correct.segments[2].output);
    assert.ok(!events.slice(mark).some(r=>r.id===damaged.taskId));
    for(const [i,row] of correct.segments.slice(0,2).entries()){
      assert.equal(row.operationId,jobs[i].operationId);assert.equal(row.taskId,jobs[i].taskId);
      assert.equal((await checked(root,row)).promptEcho,'missing');assert.match(JSON.stringify(row.notes),/提示词未核实/u);
    }
    current.after=await digests();assert.deepEqual(current.before,current.after);
    assert.deepEqual(stats(mark),{create:0,query:4,download:2,preflight:0});
  });
  await check('S4-03',lines[2],async()=>{
    const root=await story(3),mark=events.length;
    const jobs=[];
    for(const [i,line] of [lines[2],lines[0],lines[4]].entries()){
      const created=await cli(await freeze(root,line,i+1),'submit-'+line.entry);
      jobs.push(await checked(root,created.segments[0]));
    }
    const bad=jobs[0].taskId;
    const mismatch=({id})=>id===bad?{diff:{prompt:'其他故事'}}:undefined;
    reply=mismatch;
    for(const [mode,args] of [['default',[]],['specific',['--version','1']],['all',['--all-versions']],['wait',['--wait']]]){
      const data=await collect(root,mode,...args);
      await received(data,2);assert.equal(data.segments[0].taskId,bad);assert.ok(!data.segments[0].output);
      assert.equal(stats(mark).download,2);
    }
    reply=({kind})=>kind==='download'?{truncate:true}:undefined;
    const broken=await collect(root,'download-interrupted');
    assert.equal(broken.delivered,2);assert.equal(stats(mark).download,3);
    reply=mismatch;
    const retry=await collect(root,'retry-wrong-echo');
    assert.equal(retry.delivered,2);assert.equal(stats(mark).download,3);assert.equal(events.at(-1).id,bad);
    reply=undefined;
    const final=await collect(root,'retry-corrected');
    await received(final,3);
    assert.equal(stats(mark).create,3);assert.equal(stats(mark).download,4);
    const before=events.length;await received(await collect(root,'local-replay'),3);
    assert.equal(events.length,before);
  });
}

async function linesZy(line){
  if(line.entry==='zy25l2'){
    await check('Z3-01-cli',line,async()=>{
      const root=await story(3),cmd=await freeze(root,line),mark=events.length;
      const forms=['id','task_id','location'];
      reply=({kind,id})=>{
        if(kind!=='create')return;
        const form=forms.shift();
        return {data:form==='task_id'?{task_id:id}:{id},headers:form==='location'?{location:origins[zy]+pathOf(line,id)}:{}};
      };
      const created=await cli(cmd,'three-forms');assert.equal(created.accepted,3);
      for(const row of created.segments){
        const job=await checked(root,row);
        assert.match(job.taskId,/^video_sd25fb2_[a-z0-9]{24}$/u);
        assert.equal(job.model,line.model);
      }
      reply=undefined;
      await received(await collect(root,'three-originals'),3);
      assert.equal(stats(mark).create,3);assert.equal(stats(mark).query,3);assert.equal(stats(mark).download,3);
    });
    await check('Z3-02-cli',line,async()=>{
      const prefix=x=>()=>({data:{id:x+'a'.repeat(24)}});
      const faults=[prefix('video_discount_'),prefix('video_muse_'),prefix('video_sd26l3_'),
        ({id})=>({data:{id:id.slice(0,-1)}}),({id})=>({headers:{location:'https://other.invalid'+pathOf(line,id)}}),
        ()=>({diff:{task_id:'different'}})];
      const n=faults.length,root=await story(n),cmd=await freeze(root,line),mark=events.length;
      reply=ctx=>ctx.kind==='create'?faults.shift()(ctx):undefined;
      const created=await cli(cmd,'wrong-route');assert.equal(created.accepted,0);
      for(const row of created.segments)assert.ok((await unknown(root,row)).candidateTaskId);
      reply=undefined;
      await cli(cmd,'replay');await collect(root,'no-lookup');
      assert.equal(stats(mark).create,n);assert.equal(stats(mark).query+stats(mark).download,0);
    });
  }
  await check('Z3-03',line,async()=>{
    const root=await story(2),cmd=await freeze(root,line),mark=events.length;
    let shared;
    reply=({kind,id})=>{
      if(kind!=='create')return;
      shared??=id;
      return {diff:{id:shared}};
    };
    const created=await cli(cmd,'same-account');assert.equal(created.accepted,1);
    const row=created.segments[0],job=await checked(root,row);
    const other=await seedOperation(root,created.segments[1].operationId);
    assert.equal(other.status,'submit_unknown');assert.equal(other.candidateTaskId,job.taskId);
    assert.ok(!other.taskId);await absent(acceptedFile(root,other.operationId));
    const file=await taskIndex(root,job,shared);
    await fs.rename(file,file+'.interrupted');
    const a=acceptedFile(root,job.operationId),saved=await read(a);
    delete saved.acceptedCost;
    await fs.writeFile(a,JSON.stringify(saved));
    reply=undefined;
    await received(await collect(root,'rebuild-index'),1);
    await checked(root,row);
    assert.equal(stats(mark).download,1);assert.equal(stats(mark).query,1);
    setAccount(zy);checkpoint=shared;
    const nextRoot=await story(),second=await cli(await freeze(nextRoot,line),'another-account');
    assert.equal(second.accepted,1);
    const nextJob=await checked(nextRoot,second.segments[0]);
    assert.equal(nextJob.taskId,shared);assert.notEqual(nextJob.credentialRef,job.credentialRef);
    assert.notEqual(nextJob.operationId,job.operationId);
    await received(await collect(nextRoot,'independent-download'),1);
    current.owners=[job,nextJob].map(j=>({credentialRef:j.credentialRef,operation:j.operationId,id:j.taskId,generation:j.generation}));
    assert.equal(stats(mark).create,3);assert.equal(stats(mark).download,2);assert.equal(stats(mark).query,2);
  });
  const pending={status:'review',error:{message:'pending'}};
  await check('Z4-01',line,async()=>{
    const root=await story(),cmd=await freeze(root,line),mark=events.length;
    reply=()=>({diff:{...pending,result_url:undefined}});
    const created=await cli(cmd,'review-202');
    assert.equal(created.accepted,1);
    const row=created.segments[0],original=await checked(root,row);
    assert.equal(original.rawStatus,'review');assert.equal(original.status,'running');
    const waiting=await collect(root,'review-200');
    assert.equal(waiting.delivered,0);
    const job=await checked(root,waiting.segments[0]);
    assert.equal(job.rawStatus,'review');assert.equal(job.status,'running');
    assert.equal(stats(mark).download,0);
    reply=undefined;
    await received(await collect(root,'resolved'),1);
    await received(await collect(root,'already-local'),1);
    assert.equal(stats(mark).create,1);assert.equal(stats(mark).query,2);assert.equal(stats(mark).download,1);
  });
  await check('Z4-02-cli',line,async()=>{
    const root=await story(2),cmd=await freeze(root,line),mark=events.length;
    reply=()=>({diff:{...pending,...(stats(mark).create===1?{accepted:false}:{})}});
    const created=await cli(cmd,'ambiguous-review');
    assert.equal(created.accepted,1);
    const first=await unknown(root,created.segments[0]);assert.ok(first.candidateTaskId);
    const second=await checked(root,created.segments[1]);
    reply=()=>({diff:{...pending,id:first.candidateTaskId}});
    await collect(root,'review-wrong-id');
    const bad=await seedOperation(root,second.operationId);
    assert.equal(bad.status,'query_unknown');assert.equal(bad.taskId,second.taskId);
    reply=()=>({diff:{status:'failed',error:{message:'审核明确失败'},result_url:undefined}});
    await collect(root,'review-failed');
    const failed=await seedOperation(root,second.operationId);
    assert.equal(failed.status,'failed');assert.match(failed.lastError.message,/审核明确失败/u);
    assert.equal(stats(mark).create,2);assert.equal(stats(mark).query,2);assert.equal(stats(mark).download,0);
  });
}
async function orders(){
  const sample=join(base,'sample.mp4');
  execFileSync(process.env.METASOCLI_FFMPEG??'ffmpeg',['-nostdin','-v','error','-f','lavfi','-i','color=c=green:s=720x1280:r=4:d=5',
    '-f','lavfi','-i','sine=duration=5:sample_rate=16000','-c:a','aac','-c:v','libx264','-preset','ultrafast','-threads','2','-t','5',sample],{windowsHide:true});
  clip=await fs.readFile(sample);
  for(const line of lines)await controls(line);
  await legacy();
  for(const line of lines)await verifyQueries(line);
  for(const line of lines.filter(l=>l.provider===zy))await linesZy(line);
}

try{
  if(mode==='wire'||mode==='all')for(const line of lines)await wire(line);
  if(mode==='orders'||mode==='all')await orders();
  assert.ok(results.length,'No test cases selected');assert.ok(results.every(r=>r.passed));assert.deepEqual(errors,[]);
  console.log(results.length,'cases passed',stats(0));
}finally{
  server.closeAllConnections();await new Promise(done=>server.close(done));
  Socket.prototype.connect=connect;globalThis.fetch=native;
}
