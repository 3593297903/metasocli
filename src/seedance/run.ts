import { z } from 'zod';
import { loadStory } from '../core/project.js';
import { readEpisodeSource } from '../core/planning.js';
import { acquireVideoStage } from '../images/phase.js';
import { fail, isCode, publicError } from '../core/errors.js';
import { parse } from '../contracts/story.js';
import { archiveYingman, inReview, downloadVideo, preserveYingmanFile, reconcileOutput } from '../jobs/video.js';
import { verifyAv } from '../jobs/video-av.js';
import { projectPath } from '../storage/paths.js';
import { canonicalSha256 } from '../storage/canonical.js';
import { ApiError, SeedClient, encodeRequest } from './client.js';
import { checkMediaUrls, withHostedImages } from './image-host.js';
import { capacity, claimYingmanPost, coolYingmanAccount } from './capacity.js';
import { originalLines } from '../yingman/source.js';
import { readdir } from 'node:fs/promises';
import { listJobs } from '../jobs/store.js';
import { YingmanClient, checkedMultipart } from '../yingman/client.js';
import { markGenerating, seedPath, savedAcceptance, restoreAcceptance, restoreYingmanAttempt, unverifiedYingmanTask } from './store.js';
import { authorizeZyRetry, submissionChain, unattemptedYingman } from './store.js';
import { withProjectWrite } from '../storage/locking.js';
import { readJson,writeJson } from '../storage/io.js';
import { exists } from '../storage/paths.js';
import { ZhiyingClient, ZyApiError } from '../zhiying/client.js';
import { isZyModel, zyLines } from '../zhiying/models.js';
import { zyEligibility } from './checklist.js';
import { costPause, recordCost, recoverCosts } from '../zhiying/cost.js';
import { checkZyFiles, zyMediaWarnings } from '../zhiying/media.js';
import { NztClient } from '../niuzhatian/client.js';
import { checkFiles } from '../niuzhatian/media.js';
import { segmentOperation, taskIndex } from './store.js';
import { isLegacyNzt, orderedBindings, NZT_WAN3, isNztModel, nztLimits, YM, YM_LEGACY, isStoryVideo, isYingman, videoBilling, Model, resolution, verifiedFiles, type Request } from './request.js';
import { batchAttempt, batchAuthorized, zyVersionPlan, currentRequest, deliveryAttempt, frozenItem, initial, lockRequests, matchesEntry, prepare, readPlan, receipt, save, seedOperation, stateFor, type Entry, type State, type SeedPlan } from './store.js';
import { correctedRetry, matchedHeads, renderPair } from './compatibility.js';
import { TaskId } from '../contracts/task.js';
import { redact } from '../metaso/client.js';

const directClient=(model:Model)=>isZyModel(model)?ZhiyingClient.configured():isNztModel(model)?NztClient.configured():
  isYingman(model)?YingmanClient.configured():fail('SEED_CONTRACT','未知视频平台。');
const configured=(model:Model)=>isStoryVideo(model)?directClient(model):SeedClient.configured();
function requireAutomaticRoute(plan:SeedPlan,job:State){
  if(plan.provider==='zhiying'&&job.provider==='zhiying'&&plan.model===job.model)return;
  if(plan.provider==='nzt'&&job.provider==='nzt')return;
  if(plan.route!=='auto'||job.route!=='auto')
    fail('YINGMAN_LEGACY_SCOPE','旧圆-BD 授权不能创建或重试。请重新点名集段，建立平台自动选线计划。已有任务按原操作号续收。');
}
async function checkLegacy(root:string,plan:SeedPlan,item:Entry){
  if(plan.route!=='auto'||plan.model!==YM||!item.request)return;
  // The model participates in the request hash. Look up identical pre-upgrade
  // inputs without changing the recorded plan or adopting an old authorization.
  const request={...item.request,model:YM_LEGACY} as const;
  const requestHash=canonicalSha256({projectId:plan.projectId,episodeId:item.episodeId,segmentId:item.segmentId,request});
  for(const route of ['圆-BD','auto'] as const){
    const old=await stateFor(root,{...plan,model:YM_LEGACY,route},{...item,request,requestHash});
    if(!old)continue;
    frozenItem(await readPlan(root,old.planId),old);
    if(route==='auto'&&old.status==='downloaded')continue;
    if(!['prepared','failed','cancelled'].includes(old.status)||old.status==='prepared'&&(old.taskId||old.submittedAt||old.output))
      fail('OUTSTANDING_ORDER','同内容已有旧萤漫操作 '+old.operationId+'（'+old.status+'），请按原号核对或续收，未创建新单。');
  }
}
// A draft can rename its local segment without changing the source shot. Check
// frozen bindings once before reserving any new operations for such a draft.
async function priorSourceOrders(root:string,plan:SeedPlan){
  const key=(i:Entry)=>i.sourceSegment&&JSON.stringify([i.episodeId,i.sourceSegment.id,i.sourceSegment.part]);
  const sources=new Map(plan.items.filter(i=>i.sourceSegment).map(i=>[key(i),i]));
  const blocked=new Map<string,string>();
  const dir=await seedPath(root,'bindings');
  if(!sources.size||!await exists(dir))return blocked;
  for(const batch of await readdir(dir)){
    if(batch===plan.batchId||!z.uuid().safeParse(batch).success)continue;
    const previous=await readPlan(root,batch);
    for(const old of previous.items){
      const item=sources.get(key(old));
      if(!item||old.segmentId===item.segmentId||!old.request)continue;
      const pin=await batchAttempt(root,previous,old);
      if(!pin)continue;
      const job=await deliveryAttempt(root,pin);
      if(job.taskId||job.dispatch||job.generation||job.status==='submit_unknown')
        blocked.set(item.requestHash,old.segmentId+' / '+job.operationId);
    }
  }
  return blocked;
}
async function checkOutstanding(root:string,item:Entry,route:State['route'],separateVersion?:{credentialRef?:string;another?:boolean;retryOf?:string},index?:Map<string,string>) {
  const covered=new Set<string>();
  if(separateVersion?.retryOf&&isZyModel(item.request?.model)){
    const parent=await seedOperation(root,separateVersion.retryOf);
    if(!parent||parent.credentialRef!==separateVersion.credentialRef)fail('RETRY_CONFLICT','智赢原授权操作不存在或账号不符。');
    const plan=await readPlan(root,parent.planId);
    const history=await submissionChain(root,plan,item,await batchAttempt(root,plan,item),await stateFor(root,plan,item));
    const leaf=history.chain.at(-1);
    if(history.conflict||leaf?.retryOf!==parent.operationId||!unattemptedYingman(leaf))
      fail('RETRY_CONFLICT','只能发出已单独授权且未发的唯一后继。');
    for(const j of history.chain.slice(0,-1))covered.add(j.operationId);
  }
  const pending=['submitting','submit_unknown','queued','running','query_unknown','generated'];
  const dir=await seedPath(root,'operations');
  const orders=await listJobs(root);
  if(await exists(dir))for(const file of await readdir(dir)){
    if(!file.endsWith('.json'))continue;
    const job=await segmentOperation(root,file,item,index);
    if(!job)continue;
    if(job.requestHash===item.requestHash){
      if(job.route===route){
        if(job.provider==='zhiying'&&!covered.has(job.operationId)){
          if(separateVersion?.credentialRef&&job.credentialRef&&job.credentialRef!==separateVersion.credentialRef)
            fail('CREDENTIAL_CHANGED','智赢同稿原操作属于其他账号。');
          if(['submitting','submit_unknown','query_unknown'].includes(job.status))
            fail('OUTSTANDING_ORDER','此段原操作待核实 '+job.operationId+'，禁止以另做一版代替未知重试。');
          if(job.taskId&&['running','queued','generated','downloaded'].includes(job.status)){
            if(!separateVersion?.another)fail('OUTSTANDING_ORDER','此段已有同稿原单 '+job.operationId+'，请按原单取回。');
            await originalEntry(root,job);
          }
          if(separateVersion?.another&&!job.taskId&&job.status==='failed'){
            const previous=await readPlan(root,job.planId);
            const history=await submissionChain(root,previous,item,await batchAttempt(root,previous,item),await stateFor(root,previous,item));
            const last=history.chain.at(-1);
            if(history.conflict||!history.chain.some(j=>j.operationId===job.operationId)||!last?.taskId||
                !['generated','downloaded'].includes(last.status)||last.credentialRef!==separateVersion.credentialRef)
              fail('OUTSTANDING_ORDER','此段已有未解决的拒收记录，请明确原操作重试 '+job.operationId);
            await originalEntry(root,last);
          }
        }
        continue;
      }
      if(job.status==='downloaded')fail('OUTSTANDING_ORDER','此段已有成片，请核对原操作 '+job.operationId);
    }
    // An explicitly selected new prompt may have its own queued original on the same account.
    if(separateVersion&&(job.provider==='yingman'&&job.route==='auto'||job.provider==='nzt'||job.provider==='zhiying')&&job.episodeId===item.episodeId&&job.segmentId===item.segmentId&&
       job.requestHash!==item.requestHash&&job.taskId&&['queued','running','generated'].includes(job.status)&&
       (separateVersion.another||job.provider!=='zhiying'&&!isZyModel(item.request?.model)&&(!separateVersion.credentialRef&&job.route===route||
         job.credentialRef===separateVersion.credentialRef&&(job.provider!=='nzt'||job.model===item.request?.model)))){
      await originalEntry(root,job);continue;
    }
    orders.push(job);
  }
  const other=orders.find(o=>o.episodeId===item.episodeId&&o.segmentId===item.segmentId&&pending.includes(o.status));
  if(other)fail('OUTSTANDING_ORDER','此段已有在途或结果待核对的原单，请按操作号续收 '+other.operationId+
    ('model' in other?'，型号 '+other.model+'，任务号 '+(other.taskId??'待核对'):''));
}
type Options={batch?:string;model?:string;episodes?:string[];selection?:unknown;concurrency?:number;expectScope?:string;
  confirm:boolean;verifyAv:boolean;runtime?:string;pollIntervalMs?:number;maxPolls?:number;operation?:string;recheck?:'resume'|'status';observeOnly?:boolean;retryOf?:string;acceptUnknown?:boolean;
  another?:boolean;authorizationId?:string;reviewCost?:string;capacityWaitMs?:number;capacityPollMs?:number;submitOnly?:boolean;continueSubmission?:boolean;deliveryRoot?:string};
type Result={state:'done'|'poll'|'capacity'|'download'; delay?:number; retryAt?:number; accountPauseWithoutTime?:boolean;linePaused?:boolean};
const sleep=(ms:number)=>new Promise<void>(resolve=>setTimeout(resolve,ms));
const complete=(job:State)=>['generated','downloaded','failed','cancelled'].includes(job.status);
function accepted(job:State){return job.status==='queued'||job.status==='running'||job.status==='query_unknown';}
async function retrySameRequest(root:string,plan:SeedPlan,item:Entry,parent:State,job:State,acceptUnknown:boolean){
  if(isZyModel(plan.model)){
    const pin=await batchAttempt(root,plan,item);
    const history=await submissionChain(root,plan,item,pin,await stateFor(root,plan,item),true);
    const old=history.chain.find(j=>j.operationId===parent.operationId);
    if(!old||history.conflict||old.planId!==plan.batchId||old.credentialRef!==parent.credentialRef||
        (old.status==='submit_unknown')!==acceptUnknown)fail('RETRY_CONFLICT','智赢重试必须核实原批次、父子链与本次授权。');
    parent=old;
    if(!parent.successorId&&history.chain.at(-1)?.operationId!==parent.operationId)
      fail('RETRY_CONFLICT','当前原操作不是最新可重试的尝试。');
    job=old;
  }
  if(isStoryVideo(plan.model)&&parent.successorId){
    const child=await seedOperation(root,parent.successorId);
    if(!child||child.planId!==parent.planId||child.credentialRef!==parent.credentialRef||child.retryOf!==parent.operationId||
       child.projectId!==parent.projectId||child.attempt!==parent.attempt+1||child.requestHash!==parent.requestHash)
      fail('RETRY_CONFLICT','无法核实本次授权的原后继操作。');
    frozenItem(plan,child);
    return interrupted(root,child);
  }
  if(job.operationId===parent.operationId){
    const unknown=job.status==='submit_unknown';
    const newVersion=isStoryVideo(plan.model)&&['generated','downloaded'].includes(job.status);
    if(unknown!==acceptUnknown || (!unknown&&!newVersion&&!['failed','cancelled'].includes(job.status)))
      fail('RETRY_CONFLICT','Retry requires the applicable terminal or uncertain original attempt.');
    const fresh=await verifiedRequest(root,item,plan.model);
    if(!matchesEntry(item,{...item,...fresh}))fail('PLAN_STALE','Selected inputs changed before retry authorization.');
    await batchAttempt(root,plan,item,parent);
    job={...initial(plan,item),credentialRef:parent.credentialRef,retryOf:parent.operationId,attempt:parent.attempt+1};
    if(isZyModel(plan.model))await authorizeZyRetry(root,parent,job);
    await save(root,job,true);
  }
  if(job.retryOf!==parent.operationId || job.requestHash!==parent.requestHash)
    fail('RETRY_CONFLICT','This is not the authorized successor.');
  if(parent.successorId!==job.operationId){parent.successorId=job.operationId;await save(root,parent);}
  return job;
}
async function interrupted(root:string,job:State) {
  if(isStoryVideo(job.model)&&!job.taskId)await restoreYingmanAttempt(root,job);
  if(job.status!=='submitting')return job;
  const persisted=await seedOperation(root,job.operationId);
  if(persisted?.taskId && persisted.credentialRef===job.credentialRef && persisted.requestHash===job.requestHash)return persisted;
  job.status='submit_unknown';job.lastError={code:'SUBMIT_UNKNOWN',message:'Process interrupted before receipt. No automatic resubmission.'};
  await save(root,job);return job;
}
function applyObservation(job:State,result:Awaited<ReturnType<SeedClient['query']>>) {
  const {status}=result;
  if(job.provider==='zhiying'){
    job.rawStatus=('rawStatus' in result&&typeof result.rawStatus==='string'?result.rawStatus:status);
    if(status==='review'){job.status='running';delete job.lastError;return;}
    if(status==='query_unknown'){
      job.status='query_unknown';job.lastError={code:'ZY_STATUS',message:'智赢原单状态待核实。'};return;
    }
  }
  if(!['queued','processing','in_progress','completed','failed','error','cancelled'].includes(status))
    fail('SEED_CONTRACT','Unrecognized provider state.');
  if(job.provider!=='zhiying')job.rawStatus=status;
  delete job.lastError;
  if(status==='completed')job.status='generated';
  else if(['failed','error','cancelled'].includes(status)){
    job.status=status==='cancelled'?'cancelled':'failed';
    job.lastError={code:'PROVIDER_FAILED',message:result.reason||status};
  }else job.status=status==='queued'?'queued':'running';
}

async function verifiedRequest(root:string,item:Entry,model:Model){
  const story=await loadStory(root);
  const view=isStoryVideo(model)?await originalLines(root,story,item.episodeId,[item.segmentId]):story;
  const fresh=currentRequest(view,{episodeId:item.episodeId,segmentId:item.segmentId},model);
  const episode=story.episodes.find(e=>e.id===item.episodeId)!;
  const segment=episode.segments.find(s=>s.id===item.segmentId)!;
  const span=(await readEpisodeSource(root,episode)).slice(segment.start,segment.end);
  if(episode.kind==='video-prompts'?segment.prompt!==span:!segment.prompt.includes(span))
    fail('SOURCE_CHANGED','Selected prompt lost its source text.');
  if(item.sourceSegment&&canonicalSha256(segment.seedance?.sourceSegment??null)!==canonicalSha256(item.sourceSegment))
    fail('PLAN_STALE','原集段的来源编号或段序已变化，请重新选段。');
  if(fresh.requestHash!==item.requestHash || (item.bindings && canonicalSha256(fresh.bindings)!==canonicalSha256(item.bindings)))
    fail('PLAN_STALE','Selected inputs changed. Prepare the updated segment.');
  return fresh;
}
async function zyPreview(root:string,plan:SeedPlan){
  const story=await loadStory(root);
  const reviews=new Map<string,Awaited<ReturnType<typeof zyEligibility>>>();
  for(const ep of story.episodes){
    const items=plan.items.filter(item=>item.episodeId===ep.id);
    if(!items.length)continue;
    const raw=await originalLines(root,story,ep.id,items.map(i=>i.segmentId)).catch(()=>undefined);
    const source=raw?.episodes.find(e=>e.id===ep.id);
    for(const item of items){
      const segment=source?.segments.find(s=>s.id===item.segmentId);
      if(!segment)continue;
      const assets=orderedBindings(story,segment).flatMap(b=>b.asset?[b.asset]:[]);
      const issues:{message:string}[]=[];
      const files=await verifiedFiles(root,{assets}).catch(error=>{issues.push(publicError(error));return [];});
      reviews.set(item.requestHash,await zyEligibility(root,story,segment,files,issues));
    }
  }
  return reviews;
}
function yingmanSummary(item:Entry,model:Model){
  const r=item.request;
  const counts=Object.fromEntries(['image','audio','video'].map(k=>[k,r?.assets.filter(a=>a.role==='reference_'+k).length??0]));
  return {billing:videoBilling(model),sourceSegment:item.sourceSegment,targetDuration:r?.targetDuration,duration:r?.duration,counts,...item.review};
}
async function previewYingman(root:string,item:Entry,plan:SeedPlan){
  const {request}=await verifiedRequest(root,item,plan.model);
  await checkOutstanding(root,item,plan.route,plan.route==='auto'?{}:undefined);
  const files=await verifiedFiles(root,request);
  if(isZyModel(plan.model))await checkZyFiles(request,files,root);
  else if(isNztModel(plan.model))checkFiles(request,files);else await checkedMultipart(root,request,files);
}
async function accountGrant(root:string,plan:SeedPlan,item:Entry,job:State,client:SeedClient,commit:boolean){
  const original=job.planId===plan.batchId?plan:await readPlan(root,job.planId);
  if(!matchesEntry(frozenItem(original,job),item))fail('PLAN_STALE','当前授权和原批次分镜不符。');
  await withProjectWrite(root,async()=>{
    const grants=[];
    for(const p of new Set([plan,original])){
      const path=await seedPath(root,'accounts/'+p.batchId+'.json');
      const grant={credentialRef:client.credentialRef,scopeHash:p.scopeHash,provider:p.provider,route:p.route};
      if(!await exists(path))grants.push({path,grant});
      else if(canonicalSha256(await readJson(path))!==canonicalSha256(grant))
        fail('CREDENTIAL_CHANGED','此批次必须使用原账号和授权范围。');
    }
    if(commit)for(const {path,grant} of grants)await writeJson(path,grant);
  });
}
async function submit(root:string,plan:SeedPlan,item:Entry,job:State,client:SeedClient,options:Options):Promise<Result>{
  const fresh=await verifiedRequest(root,item,plan.model);
  const ym=isStoryVideo(plan.model);
  let payload:ReturnType<typeof encodeRequest>;
  if(client instanceof ZhiyingClient){
    await checkOutstanding(root,item,plan.route,{credentialRef:client.credentialRef,another:options.another,retryOf:job.retryOf},client.index);
    await accountGrant(root,plan,item,job,client,true);
    try{
      payload=await client.prepareZY(root,job,fresh.request,()=>verifiedRequest(root,item,plan.model),plan.maxUnitPoints);
    }catch(error){
      if(error instanceof ApiError){
        if(error.accountCooldown&&error.retryMs>0)await coolYingmanAccount(options.runtime,client.credentialRef,Date.now()+error.retryMs,'zhiying');
        fail(error.accountCooldown?'ZY_PAUSED':error instanceof ZyApiError&&error.linePaused?'ZY_MODEL':'ZY_UPLOAD',error.message);
      }
      throw error;
    }
  }else if(client instanceof NztClient){
    await checkOutstanding(root,item,plan.route,{credentialRef:client.credentialRef,another:options.another},client.index);
    await accountGrant(root,plan,item,job,client,true);
    try{
      payload=await client.prepareTT(root,job,fresh.request,()=>verifiedRequest(root,item,plan.model));
    }catch(error){
      if(error instanceof ApiError){
        if(error.accountCooldown&&error.retryMs>0)await coolYingmanAccount(options.runtime,client.credentialRef,Date.now()+error.retryMs,'nzt');
        fail(error.accountCooldown?'NZT_PAUSED':'NZT_UPLOAD',error.message);
      }
      throw error;
    }
  }else if(client instanceof YingmanClient){
    await checkOutstanding(root,item,plan.route,options.submitOnly?{credentialRef:client.credentialRef,another:options.another}:undefined);
    requireAutomaticRoute(plan,job);
    const checked=await client.preflight(root,job,fresh.request);
    payload=checked.payload;job.uploads=checked.uploads;
    await accountGrant(root,plan,item,job,client,true);
  }else{
    const files=await verifiedFiles(root,fresh.request);
    const resolved=await withHostedImages(root,fresh.request,files).catch(async error=>{
      job.lastError=publicError(error);await save(root,job);throw error;
    });
    payload=encodeRequest(resolved,files);
  }
  job.credentialRef=client.credentialRef;
  if(!ym)await markGenerating(root,job);
  let taskId:string;
  try {
    taskId=client instanceof YingmanClient||client instanceof NztClient||client instanceof ZhiyingClient?await client.create(plan.model,payload,job):await client.create(plan.model,payload);
  }catch(e){
    if(ym&&(job.status==='prepared'||isCode(e,'YINGMAN_DISPATCH_STATE')))throw e;
    const rejected=e instanceof ApiError&&(ym?e.createRejected:[400,401,403,404,413,415,422].includes(e.status));
    const accountPaused=ym&&e instanceof ApiError&&e.accountCooldown;
    if(rejected&&ym)job.createRejectionSource='response';
    job.status=rejected?'failed':'submit_unknown';
    job.lastError={code:rejected?(isYingman(plan.model)?'YINGMAN_CREATE_REJECTED':'CREATE_REJECTED'):'SUBMIT_UNKNOWN',
      message:e instanceof ApiError?client.rejection(e,item,payload.type.startsWith('multipart/')):
        ym&&isCode(e,'YINGMAN_CREATE_PROMPT_MISMATCH')?publicError(e).message:'创建回执缺失，请核对原操作。'};
    await save(root,job);
    if(accountPaused&&e.retryMs>0)await coolYingmanAccount(options.runtime,client.credentialRef,Date.now()+e.retryMs,job.provider);
    if(!options.submitOnly)await capacity(root,options.runtime,job.operationId,plan.concurrency,'release');
    return {state:'done',accountPauseWithoutTime:accountPaused&&(e.accountPauseWithoutTime||job.provider==='zhiying'),
      linePaused:e instanceof ZyApiError&&e.linePaused};
  }
  const observed=job.provider==='nzt'||job.provider==='zhiying'?{rawStatus:job.rawStatus,status:job.rawStatus==='succeeded'?'generated' as const:job.rawStatus==='processing'||job.rawStatus==='review'?'running' as const:'queued' as const}:undefined;
  try{await receipt(root,job,taskId,observed,ym?'create':undefined);}
  catch(error){
    if(!isCode(error,'SEED_CONTRACT'))throw error;
    job.status='submit_unknown';job.lastError=publicError(error);await save(root,job);
    if(!options.submitOnly)await capacity(root,options.runtime,job.operationId,plan.concurrency,'release');return {state:'done'};
  }
  return {state:options.submitOnly?'done':'poll',delay:0};
}

async function observe(root:string,plan:SeedPlan,job:State,client:SeedClient,options:Options):Promise<Result>{
  const now=Date.now(),elapsed=now-Date.parse(job.submittedAt!);
  if(elapsed>=40*60000&&!job.firstWindowReported){
    job.firstWindowReported=true;await save(root,job);
    process.stderr.write(job.episodeId+'/'+job.segmentId+' 已等待 40 分钟，按原任务号继续查询。\n');
  }
  if((job.nextPollAt??0)>now)return {state:'poll',delay:job.nextPollAt!-now};
  const interval=isZyModel(plan.model)||isNztModel(plan.model)?Math.max(5000,Math.min(10000,options.pollIntervalMs??10000)):options.pollIntervalMs??10000;
  let next=interval;
  try{
    const result=client instanceof YingmanClient||client instanceof NztClient||client instanceof ZhiyingClient?
      await queryOriginal(root,client,job):
      await client.query(job.taskId!,plan.model);
    applyObservation(job,result);
    if(isStoryVideo(plan.model)){
      if(job.provider==='zhiying'&&job.status==='query_unknown'){
        job.queryFailures=(job.queryFailures??0)+1;
        next=Math.min(60000,interval*2**Math.min(job.queryFailures,4));
        if(job.queryFailures>=5){
          job.nextPollAt=Date.now()+next;
          await save(root,job);
          await capacity(root,options.runtime,job.operationId,plan.concurrency,'release');
          return {state:'done'};
        }
      }else delete job.queryFailures;
      if(job.status==='generated'&&job.provider!=='zhiying')job.completedAt??=new Date(now).toISOString();
    }
  }catch(e){
    job.status='query_unknown';
    job.lastError=e instanceof ApiError?{code:'QUERY_HTTP',message:e.message}:publicError(e);
    await save(root,job);
    await capacity(root,options.runtime,job.operationId,plan.concurrency,'release');
    if(e instanceof ApiError)next=Math.max(interval,e.retryMs);
    if(isStoryVideo(plan.model)){
      job.queryFailures=(job.queryFailures??0)+1;
      next=Math.max(next,Math.min(60000,interval*2**Math.min(job.queryFailures,4)));
      job.nextPollAt=Date.now()+next;await save(root,job);
      if(job.queryFailures>=5)return {state:'done'};
    }
    if(isCode(e,'SEED_CONTRACT') || e instanceof ApiError && [401,403,404].includes(e.status)){
      await save(root,job);return {state:'done'};
    }
  }
  job.nextPollAt=Date.now()+next;await save(root,job);
  if(job.status==='queued'||job.status==='running')await capacity(root,options.runtime,job.operationId,plan.concurrency,'restore');
  if(complete(job)){
    await capacity(root,options.runtime,job.operationId,plan.concurrency,'release');
    return {state:job.status==='generated'?'download':'done'};
  }
  const untilNotice=40*60000-(Date.now()-Date.parse(job.submittedAt!));
  return {state:'poll',delay:job.firstWindowReported?next:Math.min(next,Math.max(0,untilNotice))};
}

const ownershipIssue={code:'YINGMAN_OWNERSHIP_REVIEW',message:'原片归属待核对。请从平台订单记录确认该操作的原任务号。'};
async function originalEntry(root:string,job:State,allowReview=false){
  if(!allowReview&&await unverifiedYingmanTask(root,job))fail(ownershipIssue.code,ownershipIssue.message);
  const item=frozenItem(await readPlan(root,job.planId),job);
  await restoreAcceptance(root,job);
  const account=await seedPath(root,'accounts/'+job.planId+'.json');
  if(await exists(account)){
    const grant=await readJson(account) as {credentialRef?:string;scopeHash?:string;route?:string;provider?:string};
    if(grant?.credentialRef!==job.credentialRef||grant.scopeHash!==job.planHash||grant.route!==job.route||grant.provider!==job.provider)
      fail('CREDENTIAL_CHANGED','原批次的账号或受理范围不符。');
  }
  if(job.provider==='zhiying'&&(!job.dispatch||!await exists(account)||!await savedAcceptance(root,job)))
    fail('SEED_STATE','智赢原账号、发单记录或受理回执缺失。');
  if(job.provider==='nzt'&&(!job.dispatch||!await exists(account)||!await savedAcceptance(root,job)))
    fail('SEED_STATE','缺少牛炸天原账号、发单记录或受理回执。');
  const task=await taskIndex(root,job,job.taskId!);
  if(!job.taskId||!job.credentialRef||!await exists(task)||await readJson(task)!==job.operationId)
    fail('SEED_STATE','无法核实此操作的原任务号和账号。');
  return item;
}
async function queryOriginal(root:string,client:YingmanClient|NztClient|ZhiyingClient,job:State){
  const item=await originalEntry(root,job);
  if(job.credentialRef!==client.credentialRef)fail('CREDENTIAL_CHANGED','请使用原单账号。');
  if(client instanceof ZhiyingClient){
    const result=await client.query(job.taskId!,job.model,false,item.request,job);
    if(job.queryCost!=null)await recordCost(root,await readPlan(root,job.planId),job,'query');
    return result;
  }
  if(client instanceof NztClient)return client.query(job.taskId!,job.model,false,item.request,job);
  return client.query(job.taskId!,job.model,false,item.request,job,item.bindings);
}
function materialNotes(job:State){
  if(!isStoryVideo(job.model)||job.status!=='downloaded')return [];
  if(isZyModel(job.model))return [...(job.mediaNotes??[]),...(job.dispatch&&JSON.parse(job.dispatch.body).reference_images||
    job.dispatch&&JSON.parse(job.dispatch.body).reference_audios||job.dispatch&&JSON.parse(job.dispatch.body).reference_videos?
      ['智赢素材绑定效果未核验，已核对实发顺序和受理归属。']:[])];
  if(isNztModel(job.model))return [...(job.mediaNotes??[]),...(job.promptEcho==='matched'?[]:['牛炸天未回显提示词或历史记录缺少核对证据，提示词未核实。']),...(job.dispatch&&JSON.parse(job.dispatch.body).media?
    [nztLimits[job.model].label+' 未回显完整素材清单和宽高，仅核实实发内容与受理。']:[])];
  const notes=[...(job.mediaNotes??[])];
  if(job.materialCheck?.result!=='matched'||job.echoConflict)
    notes.push(job.materialCheck?.summary??(job.echoConflict?'原素材回执存在冲突。':'历史素材回执未核实。'));
  return notes;
}
async function delivery(root:string,job?:State,problem?:State['lastError']){
  const issue=problem??(job&&await unverifiedYingmanTask(root,job)?ownershipIssue:job?.lastError);
  const saved=job?.status==='downloaded'?job.output:undefined;
  const legacy=job&&(job.archive||inReview(job));
  return {...(job?.provider==='zhiying'?{cost:job.cost,originalCost:job.acceptedCost,costPending:!!job.taskId&&job.acceptedCost==null,latestCost:job.queryCost,quoted:job.quotedPrice,refunded:job.refunded,rawStatus:job.rawStatus,quotedPrice:job.quotedPrice,
    retention:job.taskId&&!saved&&!['failed','cancelled'].includes(job.status)?'成功后请在 48 小时内取回，退出后不会自动下载。':undefined}:{}),
    issue,output:saved&&!issue&&!legacy?{...saved,absolutePath:await projectPath(root,saved.path)}:undefined,
    ...(job?.model===NZT_WAN3&&saved?{durationCompliant:saved.duration>=5&&saved.duration<=15}:{}),
    ...(job&&isStoryVideo(job.model)?{materialCheck:job.materialCheck,notes:[...materialNotes(job),...(job.provider==='zhiying'&&job.taskId&&job.dispatch?await zyMediaWarnings(root,job):[])],
      ...(saved&&legacy&&!problem?{reviewPath:await projectPath(root,saved.path),reviewHash:saved.sha256}:{} )}:{})};
}
export function originalNext(status:string,reused=true,verified=false){
  if(status==='failed')return '原单已失败，本轮未新建';
  if(status==='cancelled')return '原单已取消，本轮未新建';
  if(status==='query_unknown')return '原号查询待核实，不重复提交';
  if(status==='downloaded'&&verified)return '已收片，使用本机原片';
  return reused?'本轮未新建，按原单取回':'按原单取回';
}
function submissionLabel(status:string,taskId?:string,code?:string){
  if(taskId)return status==='blocked'?'原单状态待核实':'已受理';
  if(status==='submit_unknown'||status==='submitting')return '受理待查';
  if(status==='failed'&&(code==='YINGMAN_CREATE_REJECTED'||code==='CREATE_REJECTED'))return '拒收';
  return '未提交';
}
export async function localYingmanStatus(root:string,job:State){
  if(!job.taskId)job=await recoverYingmanHistory(root,job);
  const item=job.taskId?await originalEntry(root,job,true):frozenItem(await readPlan(root,job.planId),job);
  const review=await unverifiedYingmanTask(root,job);
  if(!review&&job.status==='downloaded'&&!job.archive)await reconcileOutput(root,job,true);
  const {archive,output,dispatch,...publicJob}=job;
  const reused=job.taskId&&!review?1:0;
  return {...publicJob,...yingmanSummary(item,job.model),originalStatus:job.status,version:job.generation?.sequence,
    accepted:0,newlyAccepted:0,reused,next:reused?originalNext(job.status,true,!!output&&!archive):undefined,status:review?'ownership_review':job.status,submission:review?'原片归属待核对':submissionLabel(job.status,job.taskId,job.lastError?.code),
    ...await delivery(root,job,review?ownershipIssue:undefined)};
}
function verifier(plan:SeedPlan,request:Request,verifyAudio:boolean,job:State){
  return async(file:string,output:NonNullable<State['output']>)=>{
    const ym=isStoryVideo(plan.model),audio=verifyAudio||request.requireAudio;
    if(!ym&&Math.min(output.width,output.height)!==Number(resolution(plan.model).slice(0,-1)))fail('VIDEO_RESOLUTION','Output resolution differs from the selected model.');
    let hasAudio=false;
    const result=await verifyAv(file,output,undefined,!ym&&audio,present=>{hasAudio=present;});
    if(!result.passed)fail(!ym&&audio?'VIDEO_AUDIO':'VIDEO_DECODE',result.reason??'Video verification failed.');
    if(ym){
      const notes=[];
      if(job.model===NZT_WAN3&&(output.duration<5||output.duration>15)){
        const reason=output.duration<5?'不足 5 秒':'超过 15 秒';
        notes.push('Wan 3 原片 '+output.duration+' 秒，'+reason+'，未满足时长要求。');
      }
      if(output.duration!==request.duration)notes.push('请求 '+request.duration+' 秒，原片 '+output.duration+' 秒。');
      if(output.width!==720||output.height!==1280)notes.push('请求 720×1280，原片 '+output.width+'×'+output.height+'。');
      if(output.width*16!==output.height*9)notes.push('原片画幅与请求的 9:16 不符。');
      if(audio&&!hasAudio)notes.push('本段要求声音，原片没有音轨。');
      job.mediaNotes=notes;
    }
  };
}

async function collect(root:string,plan:SeedPlan,job:State,request:Request,client:SeedClient|undefined,verifyAudio:boolean){
  const verify=verifier(plan,request,verifyAudio,job);
  // A missing original file may be recovered. A conflicting published file is preserved by reconcileOutput.
  const target={...job,status:'generated' as const};
  let output=await reconcileOutput(root,target).catch(async error=>{
    if(!isYingman(plan.model)||!['OUTPUT_RECEIPT_MISSING','OUTPUT_CHANGED','VIDEO_INVALID'].some(code=>isCode(error,code)))throw error;
    await preserveYingmanFile(root,target);
    return undefined;
  });
  if(output)await verify(await projectPath(root,output.path),output);
  else {
    if(isYingman(plan.model)&&job.completedAt&&Date.now()-Date.parse(job.completedAt)>=86400000)
      fail('YINGMAN_EXPIRED','已超过 24 小时下载窗口，保留原任务，不重发。');
    const account=client??await configured(plan.model);
    if(job.credentialRef!==account.credentialRef)fail('CREDENTIAL_CHANGED','请使用原单账号。');
    // A previous success without a usable URL is recoverable. Refresh the original
    // task once, and keep any new review, failure or refund instead of hiding it.
    if((account instanceof ZhiyingClient||account instanceof NztClient)&&!account.hasCompletion(job)){
      const latest=await queryOriginal(root,account,job).catch(async error=>{
        job.status='query_unknown';job.lastError=publicError(error);await save(root,job);throw error;
      });
      applyObservation(job,latest);
      await save(root,job);
      if(job.status!=='generated')return;
    }
    const download=(url:string)=>downloadVideo(root,target,url,request.duration,account.download,request.ratio,undefined,undefined,verify);
    try{output=await download(account instanceof ZhiyingClient?await account.downloadUrl(job,request):account.content(job.taskId!));}
    catch(error){
      if(!isCode(error,'DOWNLOAD_FAILED'))throw error;
      if(isStoryVideo(plan.model))throw error;
      const observed=await account.query(job.taskId!,plan.model);
      if(observed.status!=='completed'||!observed.url)throw error;
      output=await download(observed.url);
    }
  }
  job.status='downloaded';job.output=output;delete job.lastError;
  await save(root,job);
}

async function useYingmanFile(root:string,plan:SeedPlan,job:State,request:Request,verifyAudio:boolean){
  await originalEntry(root,job);
  const verify=verifier(plan,request,verifyAudio,job);
  if(inReview(job)||job.archive){
    await archiveYingman(root,job,()=>save(root,job),verify);
    return;
  }
  const before=job.mediaNotes;
  try{
    const saved=await reconcileOutput(root,job,true);
    if(!saved)fail('OUTPUT_MISSING','原片文件缺失。');
    if(!job.mediaNotes||verifyAudio)await verify(await projectPath(root,saved.path),saved);
    if(JSON.stringify(before)!==JSON.stringify(job.mediaNotes))await save(root,job);
  }catch(e){
    if(!['OUTPUT_MISSING','OUTPUT_RECEIPT_MISSING','OUTPUT_CHANGED','VIDEO_INVALID'].some(code=>isCode(e,code)))throw e;
    job.status='generated';await save(root,job);
  }
}

// Recover the durable first receipt before comparing versions, without contacting the provider.
export async function recoverYingmanHistory(root:string,original:State,waitMs?:number){
  const lease=await lockRequests(root,[original.requestHash],waitMs);
  try{
    const job=await seedOperation(root,original.operationId);
    if(!job||job.provider!==original.provider||!isStoryVideo(job.model)||job.requestHash!==original.requestHash)fail('SEED_STATE','视频操作归属不符。');
    const plan=await readPlan(root,job.planId),item=frozenItem(plan,job);
    await batchAuthorized(root,plan,false); // Validates the real root when a frozen submission grant exists.
    const bound=await batchAttempt(root,plan,item);
    if(!bound&&job.generation)fail('SEED_STATE','缺少本次发送的原批次绑定。');
    if(bound&&bound.operationId!==job.operationId){
      let child=job;
      while(child.operationId!==bound.operationId){
        const parent=child.retryOf&&await seedOperation(root,child.retryOf);
        if(!parent||parent.requestHash!==job.requestHash||parent.successorId!==child.operationId||parent.attempt+1!==child.attempt)
          fail('SEED_STATE','原操作与冻结批次的版本归属不符。');
        child=parent;
      }
    }
    return await recoverSubmissionRecord(root,job);
  }finally{await lease.release();}
}

// The caller already holds this request's lease.
export async function recoverSubmissionRecord(root:string,job:State){
  const recovered=await interrupted(root,job);
  if(recovered.taskId)await originalEntry(root,recovered,true);
  return recovered;
}

// The collection entry holds only an original operation. It never enters the batch scheduler.
export async function collectYingmanOperation(root:string,id:string,wait:boolean,runtime?:string,first=true){
  const original=await seedOperation(root,id);
  if(!original||!isStoryVideo(original.model))fail('SEED_STATE','找不到原视频操作。');
  const lease=await lockRequests(root,[original.requestHash]);
  try{
    const job=await interrupted(root,(await seedOperation(root,id))!);
    const plan=await readPlan(root,job.planId),item=frozenItem(plan,job);
    let client:YingmanClient|NztClient|ZhiyingClient|undefined,nextCheckAt:number|undefined;
    if(await unverifiedYingmanTask(root,job))
      return {...yingmanSummary(item,job.model),operationId:id,batchId:job.planId,taskId:job.taskId,status:'ownership_review' as const,nextCheckAt,...await delivery(root,job,ownershipIssue)};
    if(job.taskId)await originalEntry(root,job);
    if(job.status==='downloaded')await useYingmanFile(root,plan,job,item.request!,false);
    if(accepted(job)){
      client=await directClient(job.model);
      if(client.credentialRef!==job.credentialRef)fail('CREDENTIAL_CHANGED','请使用原单账号。');
      if(first&&!(job.provider==='zhiying'&&job.lastError?.code==='QUERY_HTTP'))delete job.nextPollAt;
      const result=await observe(root,plan,job,client,{confirm:false,verifyAv:false,runtime});
      if(wait&&result.state==='poll')nextCheckAt=Date.now()+(result.delay??10000);
    }
    if(job.status==='generated'){
      await collect(root,plan,job,item.request!,client,false);
      if(wait&&job.provider==='zhiying'&&accepted(job))nextCheckAt=Date.now()+10000;
    }
    return {...yingmanSummary(item,job.model),operationId:id,batchId:job.planId,taskId:job.taskId,status:job.status,nextCheckAt,
      acceptedAt:job.submittedAt,...await delivery(root,job)};
  }finally{await lease.release();}
}

// Verify both indices while the account's POST slot and the original request lease are held.
async function verifySubmitted(root:string,plan:SeedPlan,item:Entry,job:State,retryOf?:string){
  const persisted=await seedOperation(root,job.operationId);
  if(!persisted||!job.taskId||persisted.taskId!==job.taskId)fail('SEED_STATE','无法复读原操作回执。');
  const bound=await batchAttempt(root,plan,item);
  let retry=false;
  if(retryOf&&job.retryOf===retryOf){
    const history=await submissionChain(root,plan,item,bound,await stateFor(root,plan,item));
    retry=!history.conflict&&history.chain.some((j,i)=>j.operationId===job.operationId&&history.chain[i-1]?.operationId===retryOf);
  }
  if(!bound||(retryOf?!retry:bound.operationId!==job.operationId&&(await deliveryAttempt(root,bound)).operationId!==job.operationId))
    fail('SEED_STATE','批次操作绑定与受理回执不符。');
  await originalEntry(root,persisted);
}


export async function runSeedance(root:string,options:Options){
  if([options.batch!==undefined,options.episodes!==undefined,options.selection!==undefined].filter(Boolean).length!==1)
    fail('BATCH_SCOPE','Select exactly one batch, episode list or segment selection.');
  const limit=parse(z.number().int().min(1).max(2),options.concurrency??1);
  if(!options.batch&&options.model===YM_LEGACY)
    fail('YINGMAN_LEGACY_SCOPE','旧型号仅供取回原单。请重新点名集段使用新版按次入口。');
  if(!options.batch&&isLegacyNzt(options.model))
    fail('NZT_LEGACY_SCOPE','牛炸天旧型号仅供取回原单。请用狗子 2.5 重新点名要生成的集段。');
  const source=options.batch?await readPlan(root,options.batch):await prepare(root,parse(Model,options.model),limit,options);
  if((options.model&&source.model!==options.model)||(options.expectScope&&options.expectScope!==source.scopeHash)||
    (options.batch&&options.concurrency&&options.concurrency!==source.concurrency))fail('VIDEO_SCOPE_CHANGED','Requested settings differ from frozen Seedance scope.');
  const fork=isZyModel(source.model)&&!!options.another;
  if(fork&&(!options.batch||!options.confirm||!options.submitOnly||options.expectScope!==source.scopeHash||
      options.continueSubmission||options.retryOf||options.operation||options.observeOnly||!z.uuid().safeParse(options.authorizationId).success))
    fail('GENERATION_NOT_AUTHORIZED','另做一版须有独立授权和冻结范围，不能与续发或重试混用。');
  if(source.versionAuthorization&&options.submitOnly&&!fork&&!options.continueSubmission&&!options.retryOf)
    fail('GENERATION_NOT_AUTHORIZED','额外版本需要原授权或按原批次续发。');
  // Do not publish a resumable version authorization until the source batch is clear.
  let plan=source;
  if(fork){
    const {credentialRef}=await ZhiyingClient.configured();
    if(await recoverCosts(root,source,credentialRef))fail('ZY_COST_PAUSED','原批费用待核实，不能借新版本续发。');
    plan=await zyVersionPlan(root,source,options.authorizationId!,credentialRef);
  }
  if(fork)options={...options,batch:plan.batchId,expectScope:plan.scopeHash};
  const ym=isStoryVideo(plan.model);
  if(isLegacyNzt(plan.model)&&options.confirm&&!options.operation)
    fail('NZT_LEGACY_SCOPE','牛炸天旧型号批次不能续发或重试。已受理的段按原单取回，未发段请重新点名。');
  if(plan.model===YM_LEGACY&&plan.route==='auto'&&options.confirm&&!options.operation)
    fail('YINGMAN_LEGACY_SCOPE','旧型号不能续发或重试。已受理的段按原单取回，未发段请重新点名。');
  const zy=isZyModel(plan.model);
  let pausedCost:Awaited<ReturnType<typeof costPause>>;
  if(options.reviewCost!==undefined&&(!zy||!options.continueSubmission||!options.confirm||!options.batch||options.retryOf||fork||
      options.expectScope!==plan.scopeHash||!z.uuid().safeParse(options.authorizationId).success||!z.string().regex(/^[a-f0-9]{64}$/u).safeParse(options.reviewCost).success))
    fail('GENERATION_NOT_AUTHORIZED','请核对原智赢批次、暂停摘要与本次复核授权。');
  const priorSources=zy&&!options.operation?await priorSourceOrders(root,plan):undefined;
  const previews=zy&&!options.confirm?await zyPreview(root,plan):undefined;
  if(zy&&options.submitOnly&&options.confirm&&options.batch&&plan.scopeHash===options.expectScope&&plan.items.some(i=>i.request)){
    const originalGrant=await seedPath(root,'accounts/'+plan.batchId+'.json');
    const resume=!!(options.continueSubmission||options.retryOf);
    if(resume&&(!await batchAuthorized(root,plan,false)||!await exists(originalGrant)))
      fail('GENERATION_NOT_AUTHORIZED','此智赢批次缺少原账号或提交授权。');
    const {credentialRef}=await ZhiyingClient.configured();
    if(plan.versionAuthorization){
      await zyVersionPlan(root,plan,plan.versionAuthorization,credentialRef);
      options={...options,another:true};
    }
    const account={credentialRef,scopeHash:plan.scopeHash,provider:plan.provider,route:plan.route};
    await withProjectWrite(root,async()=>{
      if(await exists(originalGrant)){
        if(canonicalSha256(await readJson(originalGrant))!==canonicalSha256(account))
          fail('CREDENTIAL_CHANGED','智赢此批次必须使用原账号。');
      }else await writeJson(originalGrant,account);
    });
  }
  if(zy&&options.another&&!options.submitOnly)fail('GENERATION_NOT_AUTHORIZED','另做一版需要独立授权。');
  if(zy&&options.confirm&&!options.operation&&!options.submitOnly)
    fail('GENERATION_NOT_AUTHORIZED','智赢需要冻结批次、授权范围和提交即返回模式。');
  if(isNztModel(plan.model)&&options.confirm&&!options.operation&&!options.submitOnly)fail('GENERATION_NOT_AUTHORIZED','牛炸天需要冻结范围和提交即返回模式。');
  if(options.submitOnly&&(!ym||!zy&&!isNztModel(plan.model)&&plan.route!=='auto'||!options.confirm||!options.batch||
    options.expectScope!==plan.scopeHash||options.operation||options.observeOnly))
    fail('GENERATION_NOT_AUTHORIZED','提交模式需要有效冻结批次、匹配范围及当次授权。');
  if(options.continueSubmission&&(!options.submitOnly||options.retryOf||isNztModel(plan.model)&&options.another))fail('GENERATION_NOT_AUTHORIZED','续发仅可处理原授权批次。');
  if(options.submitOnly&&!options.retryOf&&!await batchAuthorized(root,plan,!options.continueSubmission))
    fail('GENERATION_NOT_AUTHORIZED','此批只有预览，未保存提交授权。');
  if(zy&&options.retryOf&&!await batchAuthorized(root,plan,false))fail('GENERATION_NOT_AUTHORIZED','智赢重试须核对原授权。');
  if(zy&&options.submitOnly&&plan.items.some(i=>i.request)){
    const account=(await ZhiyingClient.configured()).credentialRef;
    pausedCost=await recoverCosts(root,plan,account,options.reviewCost?{hash:options.reviewCost,authorizationId:options.authorizationId!}:undefined);
  }
  if(ym&&plan.concurrency!==1)fail('YINGMAN_CAPACITY','同账号一次只提交一个分镜。');
  const selected=options.operation||options.retryOf?await seedOperation(root,(options.operation??options.retryOf)!):undefined;
  if((options.operation||options.retryOf)&&(!selected||selected.planId!==plan.batchId||!plan.items.some(i=>i.requestHash===selected.requestHash)))
    fail('BATCH_SCOPE','Use the original operation and the batch which created it.');
  if(ym&&selected)frozenItem(plan,selected);
  const canCreate=options.confirm && !options.operation && !options.retryOf &&
    (ym?(!options.batch||options.expectScope===plan.scopeHash):await batchAuthorized(root,plan,!options.batch || options.expectScope===plan.scopeHash));
  const scope=selected?plan.items.filter(i=>i.requestHash===selected.requestHash):plan.items;
  if(options.retryOf&&(!options.batch||!options.confirm))
    fail('GENERATION_NOT_AUTHORIZED','重试需要原操作、原批次、匹配的冻结范围和明确授权。');
  const pairs=new Map(await Promise.all(scope.map(async i=>[i.requestHash,await renderPair(root,plan,i,selected)] as const)));
  const viewed=new Map<string,{job:State;historicalPrompt?:string}>();
  let pending=scope.filter(item=>item.request);
  const costNotice=()=>pausedCost?'智赢本批费用超过授权上限，已保留原单。回显 '+pausedCost.actual+'，授权上限 '+pausedCost.limit+'，高出 '+pausedCost.difference+' 积分。请核对费用后单独授权剩余段。':undefined;
  let stopCreating=!!pausedCost,pauseNotice=costNotice();
  const submitted=new Set<string>(),newlyAccepted=new Set<string>(),newlyRejected=new Set<string>();
  const pointer=options.deliveryRoot?await projectPath(options.deliveryRoot,plan.provider+'-'+plan.batchId+'.json'):undefined;
  type PointerRow=Pick<State,'episodeId'|'segmentId'> & {operationId?:string;taskId?:string;submission:string};
  const handedOff=new Map<string,PointerRow>();
  const writePointer=async(rows:PointerRow[])=>{
    if(pointer)await writeJson(pointer,{root,projectId:plan.projectId,batchId:plan.batchId,scopeHash:plan.scopeHash,
      accepted:newlyAccepted.size,newlyAccepted:newlyAccepted.size,reused:submitted.size-newlyAccepted.size,submitted:submitted.size,
      costPause:pausedCost,segments:rows});
  };
  const outputIssues=new Map<string,{code:string;message:string}>();
  const problems=new Map<string,{code:string;message:string}>();
  const counts=new Map<string,number>(),downloadFailures=new Map<string,number>();
  const downloading=new Map<string,Promise<void>>();
  let client:SeedClient|undefined;
  async function turn(row:Entry,fetchOutput=false):Promise<Result>{
    const pair=pairs.get(row.requestHash);
    let lease;
    try{lease=await lockRequests(root,pair?[pair.current.requestHash,pair.legacy.requestHash]:[row.requestHash],options.submitOnly?0:undefined);}
    catch(error){
      if(options.submitOnly&&isCode(error,'LOCK_BUSY'))return {state:'capacity'};
      throw error;
    }
    try {
      let item=row,activePlan=plan;
      const heads=pair&&!options.operation?await matchedHeads(root,plan,pair):undefined;
      const existing=heads?(row.requestHash===pair!.current.requestHash?heads.current:heads.legacy):await stateFor(root,plan,row);
      const original=await batchAttempt(root,plan,row);
      let job=(options.operation?await seedOperation(root,options.operation):options.retryOf?existing:original)??existing??heads?.legacy??initial(plan,row);
      if(!options.operation&&!options.retryOf && heads?.legacy?.taskId &&
        (heads.current?.status==='prepared'||heads.current?.lastError?.code==='RETRY_SUPERSEDED'))job=heads.legacy;
      let authorizedParent=options.retryOf;
      if(options.continueSubmission){
        const history=await submissionChain(root,plan,item,original,existing,zy&&!!original&&
          (!!original.successorId||!!existing?.retryOf||['failed','submit_unknown'].includes(original.status)));
        if(history.conflict)fail('RETRY_CONFLICT','后继操作授权链待核对：'+history.conflict);
        const leaf=history.chain.at(-1);
        if(leaf?.retryOf&&leaf.planId===plan.batchId&&history.chain.length>1){
          const child=await recoverSubmissionRecord(root,leaf);
          if(child.status==='prepared'&&!unattemptedYingman(child))fail('RETRY_CONFLICT','后继操作已有发起记录，待核对：'+child.operationId);
          if(child.status==='prepared'||child.taskId||!original?.taskId){
            job=child;authorizedParent=child.retryOf;
          }
        }
        if(job.retryOf&&job.status==='prepared'&&!authorizedParent)
          fail('RETRY_CONFLICT','该后继操作属于其他授权，待核对：'+job.operationId);
      }else if(!options.operation && !options.retryOf && options.confirm){
        if(zy&&job.successorId&&original?.planId===plan.batchId){
          const history=await submissionChain(root,plan,item,original,existing);
          if(history.conflict)fail('RETRY_CONFLICT','智赢原单授权链待核对。');
        }
        if(job.successorId)job=await deliveryAttempt(root,job);
        if(pair && job.requestHash===pair.legacy.requestHash && job.status==='prepared' && job.retryOf){
          const parent=await seedOperation(root,job.retryOf);
          if(parent?.status==='submit_unknown' && parent.requestHash===job.requestHash &&
            (!parent.successorId || parent.successorId===job.operationId))job=parent;
        }
      }
      if(options.confirm && !options.operation && !original && existing && plan.route!=='圆-BD')await batchAttempt(root,plan,row,existing);
      const remember=()=>viewed.set(row.requestHash,{job,...(pair && job.requestHash===pair.legacy.requestHash && job.status!=='prepared'?
        {historicalPrompt:String(redact(pair.legacy.request!.prompt,[process.env.METASOCLI_YICIYUANG_VIDEO_API_KEY??''])).replace(/\bsk-[\w-]+/giu,'[secret]')}:{})});
      remember();
      if(options.confirm||ym)job=await interrupted(root,job);
      if(pausedCost&&options.retryOf)fail('ZY_COST_PAUSED',costNotice()!);
      if(options.retryOf){
        const parent=await seedOperation(root,options.retryOf);
        if(!parent)fail('RETRY_CONFLICT','Original operation is missing.');
        if(ym){
          requireAutomaticRoute(plan,parent);
          await interrupted(root,parent);
          if((parent.status==='submit_unknown'&&!options.acceptUnknown)||
             (parent.status!=='submit_unknown'&&options.acceptUnknown&&!parent.successorId))
            fail('RETRY_CONFLICT','请核对原操作状态及一次性重试授权。');
          await checkLegacy(root,plan,item);
        }
        client??=await configured(plan.model);
        if(!parent.credentialRef||parent.credentialRef!==client.credentialRef)fail('CREDENTIAL_CHANGED','Use the credential which created '+parent.operationId);
        if(pair && heads && parent.requestHash===pair.legacy.requestHash && (parent.correction || parent.status==='submit_unknown') &&
          (parent.correction || !existing || existing.operationId===parent.operationId || existing.status==='prepared')){
          const corrected=await correctedRetry(root,parent,plan,pair,heads,client.credentialRef,!!options.acceptUnknown);
          job=await interrupted(root,corrected.job);activePlan=corrected.plan;item=corrected.item;
        }else job=await retrySameRequest(root,plan,item,parent,job,!!options.acceptUnknown);
        await capacity(root,options.runtime,options.retryOf,plan.concurrency,'release');
        remember();
      }
      if(job.requestHash!==item.requestHash){
        activePlan=await readPlan(root,job.planId);item=frozenItem(activePlan,job);
      }
      if(ym&&job.taskId)await originalEntry(root,job);
      // Keep reading later rows' existing receipts after creation has stopped in this invocation.
      if(stopCreating&&job.status==='prepared')return {state:'done'};
      if(ym&&job.status==='prepared'&&!options.operation){
        const previous=priorSources?.get(row.requestHash);
        if(previous)fail('OUTSTANDING_ORDER','源分镜 '+row.sourceSegment?.id+' 曾以另一段号提交，请按原操作核对 '+previous);
        if(options.confirm)requireAutomaticRoute(plan,job);
        await checkLegacy(root,plan,item);
      }
      if(options.submitOnly&&job.taskId){
        client??=await configured(plan.model);
        if(job.credentialRef!==client.credentialRef)fail('CREDENTIAL_CHANGED','请使用原单账号。');
        await accountGrant(root,plan,row,job,client,true);
        await verifySubmitted(root,plan,row,job,authorizedParent);
        if(job.status==='downloaded'&&!job.archive){
          try{await reconcileOutput(root,job,true);}
          catch(error){outputIssues.set(row.requestHash,publicError(error));}
        }
        if(zy&&job.planId===plan.batchId&&job.acceptedCost!=null&&job.acceptedCost>plan.maxUnitPoints!){
          pausedCost=await recordCost(root,plan,job,'create');
          if(pausedCost){stopCreating=true;pauseNotice=costNotice();}
        }
        return {state:'done'};
      }
      if(!options.confirm){
        if(job.status==='prepared'){
          const local=isZyModel(plan.model)?previews?.get(item.requestHash)?.[plan.model]:undefined;
          if(local){
            if(local.status==='blocked')fail(local.issue.code,local.issue.message);
            await verifiedRequest(root,item,plan.model);
            await checkOutstanding(root,item,plan.route);
          }else if(ym)await previewYingman(root,item,plan);else{checkMediaUrls(item.request!);await verifiedFiles(root,item.request!);}}
        if(job.output&&!job.archive)await reconcileOutput(root,job,true);
        return {state:'done'};
      }
      if(complete(job)||job.status==='submit_unknown')await capacity(root,options.runtime,job.operationId,plan.concurrency,'release');
      if(job.status==='downloaded'){
        if(ym){
          if(!options.observeOnly)await useYingmanFile(root,plan,job,item.request!,options.verifyAv);
          else {
            if(!job.archive)await reconcileOutput(root,job,true);
            if(options.recheck==='status'){
              const original=await directClient(job.model);
              const seen=await queryOriginal(root,original,job);
              if(seen.status!=='completed')fail('SEED_CONTRACT','已下载原单返回了不同终态。');
              await save(root,job);
            }
          }
          return {state:job.status==='downloaded'?'done':'download'};
        }
        try{await reconcileOutput(root,job,true);
          const audio=options.verifyAv||item.request!.requireAudio;
          const av=await verifyAv(await projectPath(root,job.output!.path),job.output!,undefined,audio);
          if(!av.passed)fail(audio?'VIDEO_AUDIO':'VIDEO_DECODE',av.reason!);
          return {state:'done'};
        }catch(e){if(!isCode(e,'OUTPUT_MISSING'))throw e;job.status='generated';await save(root,job);}
      }
      if(['failed','cancelled','submit_unknown'].includes(job.status))return {state:'done'};
      if(job.status==='prepared' && !options.retryOf && !canCreate){
        if(options.operation)return {state:'done'};
        await verifiedFiles(root,item.request!);
        fail('GENERATION_NOT_AUTHORIZED','This batch has only a local preview. Select its episodes or segments to authorize creation.');
      }
      if(ym&&job.status==='prepared'){
        if(options.operation)return {state:'done'};
        if(job.retryOf&&job.retryOf!==authorizedParent)fail('RETRY_CONFLICT','请明确指定原操作号重试 '+job.retryOf);
      }
      if(ym&&job.status!=='prepared'){
        frozenItem(await readPlan(root,job.planId),job);
        if(!job.credentialRef||!job.taskId)fail('SEED_STATE','Missing original receipt.');
      }
      client??=await configured(plan.model);
      if(job.credentialRef&&job.credentialRef!==client.credentialRef)fail('CREDENTIAL_CHANGED','Use the credential which created this Seedance task.');
      if(job.status==='prepared'){
        if(options.operation)return {state:'done'};
        if(job.retryOf && heads?.legacy?.correction?.operationId===job.operationId && !options.retryOf)
          fail('RETRY_CONFLICT','Resume the authorized retry with its original operation: '+job.retryOf);
        if(pair && job.requestHash===pair.legacy.requestHash)fail('PLAN_STALE','Historical rendered text cannot be sent. Use the corrected segment.');
        if(ym){
          // Do not pin an unsent operation to a key rejected by either batch.
          await accountGrant(root,activePlan,item,job,client,false);
          job.credentialRef=client.credentialRef;
        }
        if(!existing||ym)await save(root,job);
        await batchAttempt(root,activePlan,item,job);
        if(job.retryAfterAt&&job.retryAfterAt>Date.now())return {state:'capacity',retryAt:job.retryAfterAt};
        if(options.submitOnly){
          const claim=await claimYingmanPost(root,options.runtime,job.operationId,client.credentialRef,job.provider);
          if(!claim.claimed)return {state:'capacity',retryAt:claim.retryAt};
        }else if(!await capacity(root,options.runtime,job.operationId,plan.concurrency,'claim'))return {state:'capacity'};
        try{
          const stage=await acquireVideoStage(root);
          try{
            if(zy&&(pausedCost=await costPause(root,activePlan,client.credentialRef))){
              stopCreating=true;pauseNotice=costNotice();return {state:'done'};
            }
            const result=await submit(root,activePlan,item,job,client,options);
            if(options.submitOnly&&job.createRejectionSource==='response'&&!job.taskId)newlyRejected.add(row.requestHash);
            if(options.submitOnly&&job.taskId){
              await verifySubmitted(root,plan,row,job,authorizedParent);
              if(zy){
                try{pausedCost=await recordCost(root,activePlan,job,'create');}
                catch(error){
                  stopCreating=true;pauseNotice='费用记录待恢复，请核对本批原回执。';
                  problems.set(row.requestHash,publicError(error));
                }
                if(pausedCost){stopCreating=true;pauseNotice=costNotice();}
              }
              newlyAccepted.add(row.requestHash);
            }
            return result;
          }
          finally{await stage.release();}
        }catch(error){
          if(!options.submitOnly&&job.status==='prepared')await capacity(root,options.runtime,job.operationId,plan.concurrency,'release');
          throw error;
        }finally{if(options.submitOnly)await capacity(root,options.runtime,job.operationId,plan.concurrency,'release');}
      }
      if(job.status==='generated'){
        if(options.observeOnly)return {state:'done'};
        if(!fetchOutput)return {state:'download'};
        await collect(root,plan,job,item.request!,client,options.verifyAv);return {state:'done'};
      }
      if(!accepted(job))fail('SEED_STATE','Unsupported local job state.');
      if(Date.now()>=(job.nextPollAt??0))counts.set(row.requestHash,(counts.get(row.requestHash)??0)+1);
      return await observe(root,plan,job,client,options);
    }finally{await lease.release();}
  }
  let capacityDeadline:number|undefined,remainingWait=options.capacityWaitMs??30000,resumeAt:number|undefined;
  while(pending.length){
    const remaining:Entry[]=[];let delay=Infinity,capacityOnly=true;
    for(const item of pending){
      const key=item.requestHash;
      if(downloading.has(key)){remaining.push(item);continue;}
      if(problems.has(key))continue;
      try{
        const result=await turn(item);
        if(result.linePaused){
          stopCreating=true;resumeAt=undefined;pauseNotice='智赢本条专线维护，已暂停其余新提交。';
        }
        if(result.accountPauseWithoutTime){
          stopCreating=true;resumeAt=undefined;pauseNotice=zy?'智赢账号暂停提交，请核对账号、余额或冷却时间。':'平台要求暂停提交，未给恢复时间';
        }
        if(result.state==='done'){
          if(options.submitOnly){
            if(!stopCreating)resumeAt=undefined;
            const job=viewed.get(key)?.job;
            if(job?.taskId){
              submitted.add(key);
              const submission=newlyAccepted.has(key)?'已受理':'复用原单';
              if(pointer){
                handedOff.set(key,{episodeId:job.episodeId,segmentId:job.segmentId,operationId:job.operationId,taskId:job.taskId,submission});
                await writePointer([...handedOff.values()]);
              }
              process.stderr.write(job.episodeId+'/'+job.segmentId+' '+submission+' '+job.status+'，本轮新增 '+newlyAccepted.size+'，复用 '+(submitted.size-newlyAccepted.size)+'，任务号 '+job.taskId+'\n');
            }
          }
          continue;
        }
        if(result.state==='capacity'&&options.submitOnly){
          if(stopCreating)continue;
          resumeAt=result.retryAt;
          const wait=resumeAt?Math.max(0,resumeAt-Date.now()):options.capacityPollMs??250;
          if(remainingWait<=0||wait>remainingWait){stopCreating=true;continue;}
          remaining.push(...pending.slice(pending.indexOf(item)));break;
        }
        remaining.push(item);
        if(result.state==='capacity')continue;
        capacityOnly=false;
        if(result.state==='download'){
          if(options.observeOnly){remaining.pop();continue;}
          if(downloading.size<2){
            const task=turn(item,true).catch(error=>{
              const attempts=(downloadFailures.get(key)??0)+1;downloadFailures.set(key,attempts);
              if(attempts>=3||!['DOWNLOAD_FAILED','DOWNLOAD_TRUNCATED'].some(code=>isCode(error,code)))problems.set(key,publicError(error));
              else return sleep(1000*attempts);
            }).then(()=>{}).finally(()=>downloading.delete(key));
            downloading.set(key,task);
          }
          continue;
        }
        if(options.maxPolls&&(counts.get(key)??0)>=options.maxPolls)remaining.pop();
        else delay=Math.min(delay,result.delay??0);
      }catch(error){
        const issue=publicError(error);problems.set(key,issue);
        if(zy&&issue.code==='ZY_COST_PAUSED'){
          pausedCost=await costPause(root,plan);stopCreating=true;pauseNotice=costNotice()??issue.message;continue;
        }
        if(options.submitOnly&&zy&&['ZY_PAUSED','ZY_MODEL','ZY_BALANCE','ZY_ACCOUNT','ZY_PRICE','ZY_NETWORK','API_KEY_MISSING','API_KEY_INVALID'].includes(issue.code)){
          stopCreating=true;pauseNotice=issue.message;continue;
        }
        if(options.submitOnly&&isNztModel(plan.model)&&['NZT_PAUSED','NZT_BALANCE','NZT_MODEL','API_KEY_MISSING','API_KEY_INVALID'].includes(issue.code)){
          stopCreating=true;pauseNotice=issue.message;continue;
        }
        if(options.submitOnly&&['SEED_STATE','BATCH_TAMPERED','CREDENTIAL_CHANGED','LOCK_LOST','INVALID_JSON','LOCAL_ERROR'].includes(issue.code)){
          pending=[];break;
        }
      }
    }
    pending=remaining;
    if(!pending.length)break;
    if(downloading.size){await Promise.race([...downloading.values(),...(Number.isFinite(delay)?[sleep(delay)]:[])]);continue;}
    if(capacityOnly&&options.submitOnly){
      const wait=resumeAt?Math.max(0,resumeAt-Date.now()):options.capacityPollMs??250;
      const start=Date.now();await sleep(wait);remainingWait-=Math.max(1,Date.now()-start);
      continue;
    }
    if(capacityOnly){
      capacityDeadline??=Date.now()+(options.capacityWaitMs??30000);
      if(Date.now()>=capacityDeadline){
        for(const item of pending)problems.set(item.requestHash,{code:'WAITING_CAPACITY',message:'Resume this batch when a Seedance generation slot is available.'});
        break;
      }
      await sleep(Math.min(options.capacityPollMs??500,capacityDeadline-Date.now()));
      continue;
    }
    capacityDeadline=undefined;
    await sleep(Number.isFinite(delay)?delay:0);
  }
  await Promise.all(downloading.values());
  const segments=await Promise.all(scope.map(async(item,order)=>{
    const view=viewed.get(item.requestHash);
    const job=view?(await seedOperation(root,view.job.operationId)??(view.job.status!=='prepared'?view.job:undefined)):selected;
    const paused=pauseNotice&&(!job||job.status==='prepared')?{code:pausedCost?'ZY_COST_PAUSED':'ACCOUNT_PAUSED',message:pauseNotice}:undefined;
    const {issue,output,...review}=await delivery(root,job,problems.get(item.requestHash)??outputIssues.get(item.requestHash)??item.issue??paused);
    const status=problems.has(item.requestHash)||item.issue?'blocked':job?.status??'prepared';
    const local=previews?.get(item.requestHash);
    const zyDetail=isZyModel(plan.model)?{zhiyingEligibility:local,
      eligibleModels:local?Object.values(local).filter(s=>s.status==='ready').map(s=>s.model):undefined,account:options.confirm?undefined:'待账号确认',limits:zyLines[plan.model],
      estimatedPoints:newlyAccepted.has(item.requestHash)?job?.quotedPrice??plan.maxUnitPoints:job?.taskId?0:job?.status==='submit_unknown'||job?.status==='submitting'?undefined:
        issue||job?.status==='failed'||job?.status==='cancelled'?0:job?.quotedPrice??plan.maxUnitPoints,
      previousOrder:issue?.code==='OUTSTANDING_ORDER'?issue.message:undefined}:undefined;
    return {order,...zyDetail,provider:plan.provider,version:job?.generation?.sequence,cost:job?.cost,...(ym?{...yingmanSummary(item,plan.model),request:item.request,bindings:item.bindings,...review,submission:submissionLabel(status,job?.taskId,issue?.code)}:{}),
      episodeId:item.episodeId,segmentId:item.segmentId,model:plan.model,status,...(ym?{originalStatus:job?.status}:{}),
      operationId:job?.operationId,operationBatchId:job?.planId,requestHash:job?.requestHash,historicalSentPrompt:view?.historicalPrompt,retryOf:job?.retryOf,successorId:job?.successorId,taskId:job?.taskId,acceptedAt:job?.submittedAt,firstWindowReported:job?.firstWindowReported,output,issue};
  }));
  if(options.submitOnly){
    const rows=segments.map((s,i)=>{
      const item=scope[i]!,key=item.requestHash,sent=submitted.has(key);
      const skipped=!item.request||['ZY_FILE','ZY_REFERENCES','ZY_DURATION','ZY_PROMPT','ZY_FRAMES','ZY_RATIO','MISSING_ASSET','ASSET_TYPE','ASSET_CHANGED','ASSET_ROLE','PLAN_STALE'].includes(s.issue?.code??'');
      const submission=sent?(newlyAccepted.has(key)?'已受理':'复用原单'):
        s.taskId||s.originalStatus==='submit_unknown'||s.originalStatus==='submitting'?'受理待查':
        newlyRejected.has(key)?'拒收':s.originalStatus==='failed'?'历史拒收':skipped?'预检跳过':'未提交';
      const issue=s.issue??(submission==='未提交'?{code:resumeAt?'ACCOUNT_COOLDOWN':'WAITING_SUBMISSION',
        message:resumeAt?'原账号冷却至 '+new Date(resumeAt).toISOString():'本轮尚未取得提交名额。'}:undefined);
      const next=outputIssues.has(key)?'本机原片待恢复，请按原单取回':sent?originalNext(s.status,submission==='复用原单',!!s.output):
        submission==='受理待查'?'先核对原回执，禁止重发':(submission==='拒收'||submission==='历史拒收')?'修正后明确重试':
        submission==='预检跳过'?'核对原稿和素材后重新点名':pausedCost?'核对超价回执，另行授权后续发':'检查缺项后续发';
      return {...s,submission,issue,next};
    });
    const state=submitted.size===scope.length?'submitted':'partial';
    // The verified receipts already cover every slot. Do not rescan the full story after the last Nzt receipt.
    const held=options.continueSubmission&&(isNztModel(plan.model)||zy)&&state==='submitted'?[]:options.continueSubmission?(await (await import('../yingman/collection.js')).submissionAttempts(root,plan)).held:undefined;
    const data={provider:plan.provider,route:plan.route,model:plan.model,billing:videoBilling(plan.model),root,projectId:plan.projectId,batchId:plan.batchId,scopeHash:plan.scopeHash,held,
      state,status:state,total:scope.length,submitted:submitted.size,accepted:newlyAccepted.size,
      newlyAccepted:newlyAccepted.size,reused:submitted.size-newlyAccepted.size,verifiedOutputs:rows.filter(s=>s.output).length,
      reusedStatuses:Object.fromEntries(['queued','running','query_unknown','generated','downloaded','failed','cancelled'].map(status=>
        [status,rows.filter(s=>s.submission==='复用原单'&&s.status===status).length])),
      ...(zy?{costPause:pausedCost,estimatedPoints:rows.reduce((sum,s)=>sum+(s.submission==='已受理'?s.estimatedPoints??s.quotedPrice??plan.maxUnitPoints!:0),0),
        uncertainCharges:rows.filter(s=>s.submission==='受理待查').length}:{}),
      pauseNotice,...(state==='partial'&&resumeAt?{retryAfterAt:new Date(resumeAt).toISOString()}:{}),
      counts:Object.fromEntries(['已受理','未提交','拒收','受理待查','复用原单','预检跳过','历史拒收'].map(k=>[k,rows.filter(r=>r.submission===k).length])),segments:rows};
    if(pointer)await writePointer(rows.map(({episodeId,segmentId,operationId,taskId,submission,version,status,next})=>({episodeId,segmentId,operationId,taskId,submission,version,status,next})));
    return {exitCode:state==='submitted'?0:2,data};
  }
  const done=segments.every(s=>s.output),blocked=segments.some(s=>s.issue);
  const state=done?'complete':options.confirm||blocked?'partial':'prepared';
  return {exitCode:state==='partial'?2:0,data:{...(zy?{estimatedPoints:segments.reduce((sum,s)=>sum+(s.estimatedPoints??0),0),account:'待账号确认'}:{}),provider:plan.provider??'yiciyuang',...(ym?{billing:videoBilling(plan.model),route:plan.route,routeLabel:zy||isNztModel(plan.model)?undefined:plan.route==='auto'?'平台自动选线':'历史圆-BD 授权'}:{}),model:plan.model,batchId:plan.batchId,scopeHash:plan.scopeHash,state,status:state,segments}};
}

export async function attachSeedTask(root:string,original:State,value:string,confirm:boolean,runtime?:string){
  if(!confirm)fail('GENERATION_NOT_AUTHORIZED','Confirm linking the original task.');
  const id=parse(TaskId,value),plan=await readPlan(root,original.planId);
  const item=plan.items.find(i=>i.requestHash===original.requestHash);
  if(!item)fail('BATCH_SCOPE','Cannot locate original segment.');
  const pair=await renderPair(root,plan,item,original);
  const lease=await lockRequests(root,pair?[pair.current.requestHash,pair.legacy.requestHash]:[item.requestHash]);
  try{
    const job=await seedOperation(root,original.operationId);
    if(job?.provider==='zhiying')fail('SEED_STATE','请按智赢原始受理回执恢复，不能使用未经核实的候选任务号。');
    if(job?.provider==='nzt')fail('SEED_STATE','请按原牛炸天受理回执恢复，不能用候选任务号替代。');
    if(job?.provider==='yingman')await restoreYingmanAttempt(root,job);
    const previous=job?.provider==='yingman'?(job.taskId??(await savedAcceptance(root,job))?.identity.taskId):undefined;
    if(previous&&previous!==id)fail('YINGMAN_TASK_CONFLICT','原回执任务号 '+previous+' 与本次确认号 '+id+' 冲突。保留原回执及文件。');
    if(!job||job.operationId!==original.operationId||(!previous&&!['submitting','submit_unknown'].includes(job.status)))fail('SEED_STATE','Only an unresolved creation may be linked.');
    const client=await configured(plan.model);
    if(job.credentialRef!==client.credentialRef)fail('CREDENTIAL_CHANGED','Use original account credential.');
    if(client instanceof YingmanClient){
      await batchAuthorized(root,plan,false);
      await accountGrant(root,plan,item,job,client,false);
      const index=await seedPath(root,'tasks/'+canonicalSha256([job.credentialRef,id])+'.json');
      if(await exists(index)&&await readJson(index)!==job.operationId)
        fail('YINGMAN_TASK_CONFLICT','任务号 '+id+' 已绑定其他操作，与本次确认冲突。');
    }
    const seen=client instanceof YingmanClient?await client.query(id,plan.model,true,frozenItem(plan,job).request,job,item.bindings):await client.query(id,plan.model,true);
    if(previous&&job.status==='downloaded'&&seen.status!=='completed')fail('YINGMAN_TASK_CONFLICT','已有原片与平台当前任务状态冲突。');
    if(isStoryVideo(plan.model)&&seen.status==='completed')job.completedAt??=new Date(Date.now()).toISOString();
    const observed={...job};
    applyObservation(observed,seen);
    await receipt(root,job,id,observed,isStoryVideo(plan.model)?'confirmed':undefined);
    await capacity(root,runtime,job.operationId,plan.concurrency,accepted(job)?'restore':'release');
    if(previous)return {operationId:job.operationId,taskId:id,batchId:plan.batchId};
    let successor=job.successorId?await seedOperation(root,job.successorId):await stateFor(root,plan,item);
    if(job.correction && !successor){
      const target=await readPlan(root,job.correction.planId),entry=target.items[0];
      if(!pair || !entry || target.items.length!==1 || !matchesEntry(entry,pair.current) || entry.requestHash!==job.correction.requestHash)
        fail('RETRY_CONFLICT','Cannot verify the reserved corrected attempt.');
      successor={...initial(target,entry),operationId:job.correction.operationId,retryOf:job.operationId,attempt:job.attempt+1};
    }
    if(successor?.retryOf===job.operationId && successor.status==='prepared'){
      successor.status='cancelled';
      successor.lastError={code:'RETRY_SUPERSEDED',message:'Original receipt recovered before the new attempt was sent.'};
      await save(root,successor);
      await capacity(root,runtime,successor.operationId,plan.concurrency,'release');
      await save(root,job,true);
    }
    return {operationId:job.operationId,taskId:id,batchId:plan.batchId};
  }finally{await lease.release();}
}
