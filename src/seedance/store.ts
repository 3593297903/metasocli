import { verifyZyTask, isZyModel, zyDispatchKey, zyLines } from '../zhiying/models.js';
import { costPause } from '../zhiying/cost.js';
import { originalLines } from '../yingman/source.js';
import { randomUUID } from 'node:crypto';
import { readdir, realpath } from 'node:fs/promises';
import { z } from 'zod';
import { loadStory } from '../core/project.js';
import { fail, publicError } from '../core/errors.js';
import { Hash, Id, seedCounts, SeedInputs, SeedAsset, parse, type Story } from '../contracts/story.js';
import { JobSchema, Output } from '../contracts/job.js';
import { batchSelection } from '../jobs/batch-store.js';
import { canonicalSha256, sha256Hex } from '../storage/canonical.js';
import { readJson, writeJson } from '../storage/io.js';
import { exists, projectPath, pathIdentity, samePath } from '../storage/paths.js';
import { waitLease, withProjectWrite, type Lease } from '../storage/locking.js';
import { NZT_WAN3, isNztModel, YM_LEGACY, isStoryVideo, isYingman, Model, Request, orderedBindings, planRequest } from './request.js';
import { attempted, versionOrder } from '../yingman/versions.js';

const issue=z.object({code:z.string(),message:z.string()});
const binding=z.object({role:SeedAsset.shape.role,ordinal:z.number().int().positive(),sha256:Hash,assetId:Id.optional(),recipeHash:Hash.optional()}).strict();
const entry=z.object({episodeId:Id,segmentId:Id,sourceSegment:SeedInputs.shape.sourceSegment,review:z.object({targetDuration:z.number(),duration:z.number(),counts:z.object({image:z.number(),audio:z.number(),video:z.number()})}).optional(),requestHash:Hash,request:Request.optional(),bindings:z.array(binding).optional(),issue:issue.optional()}).strict();
const Route=z.enum(['auto','圆-BD']);
const scope=z.object({versionAuthorization:z.uuid().optional(),provider:z.enum(['yingman','nzt','zhiying']).optional(),maxUnitPoints:z.number().int().positive().optional(),storyRoot:z.string().optional(),route:Route.optional(),version:z.literal(1),projectId:z.uuid(),model:Model,concurrency:z.number().int().min(1).max(2),items:z.array(entry).min(1)}).strict();
const Plan=scope.extend({batchId:z.uuid(),scopeHash:Hash}).refine(p=>
  (!p.versionAuthorization||isZyModel(p.model))&&p.items.every(i=>!i.request||i.request.model===p.model) &&
  (isZyModel(p.model) ? p.provider==='zhiying'&&!!p.storyRoot&&!p.route&&!!p.maxUnitPoints&&p.maxUnitPoints<=zyLines[p.model].points&&p.concurrency===1 :
   isNztModel(p.model) ? p.provider==='nzt'&&!!p.storyRoot&&!p.route : isYingman(p.model) ? p.provider==='yingman'&&!!p.route&&(p.model===YM_LEGACY||p.route==='auto') : !p.provider&&!p.route));
export type SeedPlan=z.infer<typeof Plan>;
export type Entry=z.infer<typeof entry>;
const Correction=z.object({operationId:z.uuid(),planId:z.uuid(),requestHash:Hash,replacesPrepared:z.uuid().optional()}).strict();
const MaterialCheck=z.object({
  result:z.enum(['matched','unverified','conflict']),checkedAt:z.iso.datetime(),summary:z.string()
}).strict();
const State=JobSchema.extend({
  materialCheck:MaterialCheck.optional(), mediaNotes:z.array(z.string()).optional(),
  generation:z.object({sequence:z.number().int().positive(),startedAt:z.iso.datetime(),fixed:z.literal(true).optional()}).strict().optional(),
  candidateTaskId:JobSchema.shape.taskId,
  createRejectionSource:z.literal('response').optional(),
  retryAfterAt:z.number().int().nonnegative().optional(),
  archive:z.object({identity:Hash,original:Output}).strict().optional(),
  dispatch:z.object({key:z.string(),bodyHash:Hash,body:z.string()}).strict().optional(),cost:z.number().optional(),
  refunded:z.boolean().optional(),acceptedCost:z.number().int().nonnegative().nullish(),queryCost:z.number().int().nonnegative().nullish(),
  retryProof:Hash.optional(),
  promptEcho:z.enum(['matched','missing']).optional(),
  provider:z.enum(['yiciyuang','yingman','nzt','zhiying']),route:Route.optional(), quotedPrice:z.number().optional(),uploads:z.array(z.object({durationMs:z.number().int().positive().optional(),bytes:z.number(),width:z.number().optional(),height:z.number().optional()})).optional(),echoConflict:z.boolean().optional(),completedAt:z.iso.datetime().optional(),queryFailures:z.number().optional(),model:Model,credentialRef:Hash.optional(),firstWindowReported:z.boolean().optional(),nextPollAt:z.number().optional(),successorId:z.uuid().optional(),correction:Correction.optional()}).refine(j=>isZyModel(j.model)
    ? j.provider==='zhiying'&&!j.route&&!j.archive&&!j.correction&&(!j.dispatch||j.dispatch.key===zyDispatchKey(j.operationId)&&sha256Hex(j.dispatch.body)===j.dispatch.bodyHash)
    : isNztModel(j.model) ? j.provider==='nzt'&&!j.route&&!j.archive&&!j.correction&&(!j.dispatch||j.dispatch.key==='nzt-'+j.operationId&&sha256Hex(j.dispatch.body)===j.dispatch.bodyHash) : isYingman(j.model) ? j.provider==='yingman' && !!j.route && (j.model===YM_LEGACY||j.route==='auto') && !j.correction : j.provider==='yiciyuang' && !j.route && !j.materialCheck && !j.archive);
export type State=z.infer<typeof State>;
export const seedPath=(root:string,rel:string)=>projectPath(root,'.metasocli/seedance/'+rel);
// Legacy heads keep their original paths. Both routes still share the content lock.
const statePath=(root:string,hash:string,route:State['route'])=>
  seedPath(root,(route==='auto'?'jobs/auto/':'jobs/')+parse(Hash,hash)+'.json');
const operationPath=(root:string,id:string)=>seedPath(root,'operations/'+parse(z.uuid(),id)+'.json');
export async function seedOperation(root:string,id:string){
  const file=await operationPath(root,id);
  if(!await exists(file))return;
  const job=parse(State,await readJson(file));
  if(job.operationId!==id)fail('SEED_STATE','Operation ID mismatch.');
  return job;
}
export async function hasSeedPlan(root:string,id:string){return exists(await seedPath(root,'plans/'+parse(z.uuid(),id)+'.json'));}
export function currentRequest(story:Story,row:{episodeId:string;segmentId:string},model:Model){
  const segment=story.episodes.find(e=>e.id===row.episodeId)?.segments.find(s=>s.id===row.segmentId);
  if(!segment)fail('SEGMENT_MISSING','Segment is absent: '+row.episodeId+'/'+row.segmentId);
  const request=planRequest(story,segment,model);
  const ordinals=new Map<string,number>();
  const bindings=orderedBindings(story,segment).map(({role,assetId,asset})=>{
    const ordinal=(ordinals.get(role)??0)+1;
    ordinals.set(role,ordinal);
    const recipeHash=assetId?story.assets.find(a=>a.recipe.assetId===assetId)!.recipeHash:undefined;
    return {role,ordinal,sha256:asset!.sha256,...(assetId?{assetId,recipeHash}:{})};
  });
  // Keep the existing request identity so upgraded clients can reuse receipts from older frozen plans.
  return {request,bindings,requestHash:canonicalSha256({projectId:story.projectId,...row,request,...(isZyModel(model)||isNztModel(model)?{bindings,sourceSegment:segment.seedance?.sourceSegment}:{})})};
}
export async function prepare(root:string,model:Model,concurrency:number,input:{episodes?:string[];selection?:unknown}){
  return withProjectWrite(root,async()=>{
    const story=await loadStory(root);
    const rows=batchSelection(story,input);
    const items:Entry[]=[];
    for(const {episodeId,segmentIds} of rows){
      const segments=story.episodes.find(e=>e.id===episodeId)!.segments.filter(s=>segmentIds.includes(s.id));
      let view:Story|undefined;
      try{view=isStoryVideo(model)?await originalLines(root,story,episodeId,segmentIds):story;}catch{/* isolate the affected segments below */}
      for(const segment of segments){
        const {id:segmentId,seedance}=segment;
        const row={episodeId,segmentId};
        try{items.push({...row,...(isStoryVideo(model)&&seedance?.sourceSegment?{sourceSegment:seedance.sourceSegment}:{}),...currentRequest(view??await originalLines(root,story,episodeId,[segmentId]),row,model)});}
        catch(error){
          const issue=publicError(error),counts=seedCounts(segment);
          const review=model===NZT_WAN3||isZyModel(model)?{sourceSegment:seedance?.sourceSegment,review:{
            targetDuration:segment.targetDurationSeconds??segment.duration,duration:segment.duration,
            counts:{image:counts.reference_image,audio:counts.reference_audio,video:counts.reference_video}}}:{};
          items.push({...row,...review,issue,requestHash:canonicalSha256({projectId:story.projectId,...row,model,issue})});
        }
      }
    }
    const body=scope.parse({...(isZyModel(model)?{provider:'zhiying',maxUnitPoints:zyLines[model].points,storyRoot:pathIdentity(await realpath(root))}:
      isNztModel(model)?{provider:'nzt',storyRoot:pathIdentity(await realpath(root))}:isYingman(model)?{provider:'yingman',route:'auto'}:{}),version:1,projectId:story.projectId,model,concurrency,items});
    return freezeScope(root,body);
  });
}
// Called under the story write lock. A deliberate extra version has a separate
// batch and pins, while the input hash and the lock protecting it stay unchanged.
async function freezeScope(root:string,body:z.infer<typeof scope>){
  const scopeHash=canonicalSha256(body),index=await seedPath(root,'scopes/'+scopeHash+'.json');
  if(await exists(index))return readPlan(root,parse(z.uuid(),await readJson(index)),scopeHash);
  const plan={...body,scopeHash,batchId:randomUUID()};
  await writeJson(await seedPath(root,'plans/'+plan.batchId+'.json'),plan);
  await writeJson(index,plan.batchId);
  return plan;
}
export async function zyVersionPlan(root:string,source:SeedPlan,id:string,credentialRef:string){
  if(!isZyModel(source.model)||source.versionAuthorization&&source.versionAuthorization!==id)
    fail('GENERATION_NOT_AUTHORIZED','另做一版需要普通预览和匹配的独立授权。');
  const {scopeHash,batchId,...original}=source;
  const body=scope.parse({...original,versionAuthorization:parse(z.uuid(),id)});
  const file=await seedPath(root,'zhiying/versions/'+body.versionAuthorization+'.json');
  const grant={scopeHash:canonicalSha256(body),credentialRef};
  return withProjectWrite(root,async()=>{
    if(await exists(file)){
      if(canonicalSha256(await readJson(file))!==canonicalSha256(grant))
        fail('GENERATION_NOT_AUTHORIZED','此授权已对应另一批次或账号。');
    }else if(source.versionAuthorization)fail('GENERATION_NOT_AUTHORIZED','缺少另做一版的原授权。');
    else await writeJson(file,grant);
    const plan=await freezeScope(root,body);
    if(source.versionAuthorization&&(batchId!==plan.batchId||scopeHash!==plan.scopeHash))
      fail('GENERATION_NOT_AUTHORIZED','额外版本的原批次归属不符。');
    return plan;
  });
}
export async function readPlan(root:string,id:string,expected?:string){
  const plan=parse(Plan,await readJson(await seedPath(root,'plans/'+parse(z.uuid(),id)+'.json')));
  const {scopeHash,batchId,...body}=plan;
  if((isNztModel(plan.model)||isZyModel(plan.model))&&plan.storyRoot!==pathIdentity(await realpath(root))||batchId!==id||canonicalSha256(body)!==scopeHash||(expected&&expected!==scopeHash)||(await loadStory(root)).projectId!==plan.projectId||
    await readJson(await seedPath(root,'scopes/'+scopeHash+'.json'))!==id)fail('BATCH_TAMPERED','Seedance frozen scope mismatch.');
  return plan;
}
export async function stateFor(root:string,plan:SeedPlan,item:Entry):Promise<State|undefined>{
  const file=await statePath(root,item.requestHash,plan.route);
  if(!await exists(file))return;
  const job=parse(State,await readJson(file));
  if(job.requestHash!==item.requestHash||job.inputHash!==item.requestHash||job.projectId!==plan.projectId||job.route!==plan.route||job.model!==plan.model||
     job.episodeId!==item.episodeId||job.segmentId!==item.segmentId)fail('SEED_STATE','Operation identity mismatch.');
  if(['queued','running','generated','downloaded'].includes(job.status)&&(!job.taskId||!job.submittedAt||!job.credentialRef))fail('SEED_STATE','Accepted operation lacks a receipt.');
  const op=await seedOperation(root,job.operationId);
  if(!op||op.requestHash!==job.requestHash||op.planId!==job.planId||op.projectId!==job.projectId||
     op.route!==job.route||op.model!==job.model||op.episodeId!==job.episodeId||op.segmentId!==job.segmentId||op.inputHash!==job.inputHash)
    fail('SEED_STATE','Request index and operation disagree: '+job.operationId);
  if(plan.versionAuthorization&&op.planId!==plan.batchId){
    const pin=await batchAttempt(root,plan,item);
    if(pin&&pin.planId!==plan.batchId)fail('SEED_STATE','额外版本的原始操作归属不符。');
    return pin?deliveryAttempt(root,pin):undefined;
  }
  return op; // save() persists the operation before refreshing the request index.
}
export function historicalRendering(projectId:string,item:Entry):Entry {
  const r=item.request;
  if(!r)return item;
  const prompt=r.prompt.replace(/参考图([1-9]\d*)/gu,'@图$1');
  if(prompt===r.prompt)return item;
  const request={...r,prompt,promptHash:sha256Hex(prompt)};
  const requestHash=canonicalSha256({projectId,episodeId:item.episodeId,segmentId:item.segmentId,request});
  return {...item,requestHash,request};
}
export function matchesEntry(a:Entry,b:Entry){
  return a.episodeId===b.episodeId && a.segmentId===b.segmentId && a.requestHash===b.requestHash &&
    !!a.request && !!b.request && canonicalSha256(a.request)===canonicalSha256(b.request) &&
    (!a.bindings||!b.bindings||canonicalSha256(a.bindings)===canonicalSha256(b.bindings));
}
export function frozenItem(plan:SeedPlan,job:State) {
  const item=plan.items.find(i=>i.requestHash===job.requestHash && i.episodeId===job.episodeId && i.segmentId===job.segmentId);
  if(!item?.request || plan.projectId!==job.projectId || plan.route!==job.route || plan.model!==job.model || plan.batchId!==job.planId ||
     plan.scopeHash!==job.planHash || job.inputHash!==job.requestHash ||
     canonicalSha256({projectId:plan.projectId,episodeId:item.episodeId,segmentId:item.segmentId,request:item.request,...(isZyModel(plan.model)||isNztModel(plan.model)?{bindings:item.bindings,sourceSegment:item.sourceSegment}:{})})!==item.requestHash)
    fail('SEED_STATE','Operation and frozen request disagree: '+job.operationId);
  return item;
}
export async function lockRequests(root:string,hashes:string[],waitMs?:number) {
  const leases:Lease[]=[];
  const release=async()=>{try{await Promise.all(leases.map(l=>l.release()));}finally{leases.length=0;}};
  try{
    for(const hash of [...new Set(hashes)].sort())
      leases.push(await waitLease(await seedPath(root,'locks/'+parse(Hash,hash)+'.lock'),waitMs));
  }catch(error){await release();throw error;}
  return {release};
}
export async function batchAuthorized(root:string,plan:SeedPlan,grant:boolean) {
  const path=await seedPath(root,'authorizations/'+plan.batchId+'.json');
  const scope={batchId:plan.batchId,scopeHash:plan.scopeHash,projectId:plan.projectId,...(plan.provider?{root:pathIdentity(await realpath(root))}:{}),
    segments:plan.items.map(({episodeId,segmentId,requestHash})=>({episodeId,segmentId,requestHash}))};
  if(await exists(path)) {
    if(canonicalSha256(await readJson(path))!==canonicalSha256(scope))fail('BATCH_SCOPE','Stored generation authorization differs from the frozen scope.');
    return true;
  }
  if(grant)await withProjectWrite(root,()=>writeJson(path,scope));
  return grant;
}
// A shared request can be observed by several batches. Pin each batch's original attempt separately from the current head.
export async function batchAttempt(root:string,plan:SeedPlan,item:Entry,bind?:State) {
  const file=await seedPath(root,'bindings/'+plan.batchId+'/'+item.requestHash+'.json');
  if(await exists(file)) {
    const id=parse(z.uuid(),await readJson(file));
    const job=await seedOperation(root,id);
    if(!job || job.requestHash!==item.requestHash || job.projectId!==plan.projectId || job.episodeId!==item.episodeId ||
      job.segmentId!==item.segmentId || job.route!==plan.route||job.model!==plan.model)fail('SEED_STATE','Original attempt differs from the frozen segment.');
    return job;
  }
  if(bind){
    if(bind.route!==plan.route||bind.model!==plan.model||bind.requestHash!==item.requestHash)
      fail('SEED_STATE','Cannot bind a different route or request.');
    await writeJson(file,bind.operationId);return bind;
  }
  return undefined;
}
// The child is published before the parent link. A durable, scoped grant is
// required to finish that interrupted write. Older fully linked orders remain readable.
const retryFile=(root:string,id:string)=>seedPath(root,'zhiying/retries/'+parse(z.uuid(),id)+'.json');
const retryIdentity=(parent:State,child:State)=>({
  projectId:parent.projectId,batchId:parent.planId,scopeHash:parent.planHash,requestHash:parent.requestHash,
  model:parent.model,credentialRef:parent.credentialRef,parent:parent.operationId,child:child.operationId,
  attempt:child.attempt,acceptUnknown:parent.status==='submit_unknown'
});
export async function authorizeZyRetry(root:string,parent:State,child:State){
  const file=await retryFile(root,parent.operationId);
  if(await exists(file))fail('RETRY_CONFLICT','该授权已有后继记录，请先核对原操作。');
  const grant=retryIdentity(parent,child);
  child.retryProof=canonicalSha256(grant);
  await writeJson(file,grant);
}

// Only inspect the complete graph on retry and recovery paths, not for each normal POST.
async function zyLineage(root:string,plan:SeedPlan,item:Entry,pin:State,repair:boolean){
  if(!pin.credentialRef||pin.attempt!==1||pin.retryOf)fail('RETRY_CONFLICT','智赢原操作或账号异常。');
  const all=new Map<string,State>();
  for(const file of await readdir(await seedPath(root,'operations'))){
    if(!file.endsWith('.json'))continue;
    const j=await seedOperation(root,file.slice(0,-5));
    if(j)all.set(j.operationId,j);
  }
  const byParent=new Map<string,State[]>();
  for(const j of all.values())if(j.retryOf){
    const children=byParent.get(j.retryOf)??[];
    children.push(j);byParent.set(j.retryOf,children);
  }
  const seen=new Set<string>();
  let parent=pin,missing:{parent:State;child:State}|undefined;
  while(true){
    if(seen.has(parent.operationId))fail('RETRY_CONFLICT','智赢重试链循环。');
    seen.add(parent.operationId);
    frozenItem(plan,parent);
    const children=byParent.get(parent.operationId)??[];
    const file=await retryFile(root,parent.operationId);
    const granted=await exists(file);
    if(!children.length&&!parent.successorId&&!granted)break;
    const child=children[0];
    if(!child||children.length!==1||child.planId!==plan.batchId||child.provider!=='zhiying'||child.requestHash!==item.requestHash||
       child.credentialRef!==pin.credentialRef||child.attempt!==parent.attempt+1||parent.successorId&&parent.successorId!==child.operationId)
      fail('RETRY_CONFLICT','智赢重试链的后继不唯一或归属冲突。');
    const proof=canonicalSha256(retryIdentity(parent,child));
    if(granted||child.retryProof){
      if(!granted||proof!==child.retryProof||canonicalSha256(await readJson(file))!==proof)
        fail('RETRY_CONFLICT','智赢重试授权与父子操作不一致。');
    }
    if(!parent.successorId){
      if(!repair||!granted||!unattemptedYingman(child)||child.successorId||missing)
        fail('RETRY_CONFLICT','智赢重试链缺少可信反向绑定。');
      missing={parent,child};
    }
    parent=child;
  }
  for(const j of all.values())if(j.planId===plan.batchId&&j.requestHash===item.requestHash&&!seen.has(j.operationId))
    fail('RETRY_CONFLICT','智赢批次存在孤立操作，请先核对。');
  if(missing){
    const {parent,child}=missing;
    const head=await stateFor(root,plan,item);
    if(!head||![parent.operationId,child.operationId].includes(head.operationId))fail('RETRY_CONFLICT','智赢重试头部不符。');
    await save(root,child,true);
    parent.successorId=child.operationId;
    await save(root,parent);
  }
}

// Read under the original request lease. A shared-content pin in another batch is observational only.
export async function submissionChain(root:string,plan:SeedPlan,item:Entry,pin:State|undefined,head:State|undefined,repair=false):Promise<{chain:State[];conflict?:string}>{
  const chain:State[]=pin?[pin]:[];
  const conflict=(id:string)=>({chain,conflict:id});
  if(pin?.planId!==plan.batchId){
    if(head?.retryOf&&head.planId===plan.batchId)return conflict(head.operationId);
    return {chain};
  }
  frozenItem(plan,pin);
  if(pin.retryOf)return conflict(pin.operationId);
  if(plan.provider==='zhiying'&&(repair||pin.successorId||head?.retryOf)){
    await zyLineage(root,plan,item,pin,repair);
    if(repair)head=await stateFor(root,plan,item);
  }
  for(let parent=pin;parent.successorId;){
    const child=await seedOperation(root,parent.successorId);
    if(!child||child.retryOf!==parent.operationId||child.provider!==plan.provider||!parent.credentialRef||
       child.credentialRef!==parent.credentialRef||child.attempt!==parent.attempt+1||
       child.requestHash!==item.requestHash||child.planId!==plan.batchId)return conflict(parent.successorId);
    frozenItem(plan,child);
    chain.push(child);
    parent=child;
  }
  if(head?.retryOf&&head.planId===plan.batchId&&!chain.some(j=>j.operationId===head.operationId))return conflict(head.operationId);
  const last=chain.at(-1)!;
  if(last.retryOf&&last.status==='prepared'){
    if(head?.operationId!==last.operationId)return conflict(last.operationId);
    const file=await seedPath(root,'accounts/'+plan.batchId+'.json');
    const grant={credentialRef:last.credentialRef,scopeHash:plan.scopeHash,provider:plan.provider,route:plan.route};
    if(!await exists(file)||canonicalSha256(await readJson(file))!==canonicalSha256(grant))return conflict(last.operationId);
  }
  return {chain};
}
export function unattemptedYingman(job:State){
  const localIssue=!job.lastError||['LOCK_BUSY','WAITING_CAPACITY','ACCOUNT_COOLDOWN','MISSING_ASSET','ASSET_CHANGED',
    'ASSET_TYPE','ASSET_ROLE','PLAN_STALE','YINGMAN_AUTHORIZATION'].includes(job.lastError.code);
  return job.status==='prepared'&&!job.taskId&&!job.candidateTaskId&&!job.dispatch&&!job.generation&&!job.submittedAt&&!job.rawStatus&&
    !job.output&&!job.archive&&localIssue;
}
/** Delivery may reuse a separately authorized successor, while local history always reports the original. */
export async function deliveryAttempt(root:string,original:State) {
  let job=original;
  while(job.successorId && (!job.taskId || ['failed','cancelled'].includes(job.status))){
    const next=await seedOperation(root,job.successorId);
    if(!next && job.correction?.operationId===job.successorId)return job;
    if(next&&job.provider==='zhiying'&&(next.provider!==job.provider||next.planId!==job.planId||next.planHash!==job.planHash||next.credentialRef!==job.credentialRef||next.projectId!==job.projectId||next.model!==job.model))
      fail('RETRY_CONFLICT','智赢后继操作与原批次或账号不符。');
    if(!next || next.route!==job.route || next.retryOf!==job.operationId || next.attempt!==job.attempt+1)
      fail('RETRY_CONFLICT','Successor operation does not match its original attempt.');
    if(next.requestHash!==job.requestHash){
      const grant=job.correction;
      if(grant?.operationId!==next.operationId || grant.planId!==next.planId || grant.requestHash!==next.requestHash)
        fail('RETRY_CONFLICT','No authorization for a different request hash: '+job.operationId);
      const before=frozenItem(await readPlan(root,job.planId),job),after=frozenItem(await readPlan(root,next.planId),next);
      if(job.projectId!==next.projectId || !matchesEntry(before,historicalRendering(job.projectId,after)))
        fail('RETRY_CONFLICT','Corrected attempt differs from the authorized historical input.');
    }
    job=next;
  }
  return job;
}
const LegacyVersions=z.object({projectId:z.uuid(),episodeId:Id,segmentId:Id,
  slots:z.record(z.string().regex(/^[1-9]\d*$/u),z.array(z.uuid()).nonempty())}).strict();

async function segmentVersions(root:string,row:State,jobs:State[]){
  const file=await seedPath(root,'versions/'+row.episodeId+'/'+row.segmentId+'.json');
  const previous=await exists(file)?parse(LegacyVersions,await readJson(file)):undefined;
  if(previous&&(previous.projectId!==row.projectId||previous.episodeId!==row.episodeId||previous.segmentId!==row.segmentId))
    fail('SEED_STATE','历史版号记录与本集段不符。');
  const legacy=jobs.filter(j=>attempted(j)&&!j.generation?.fixed);
  const {slots}=versionOrder(legacy,previous?.slots);
  if(legacy.length&&(!previous||canonicalSha256(slots)!==canonicalSha256(previous.slots)))
    await writeJson(file,{projectId:row.projectId,episodeId:row.episodeId,segmentId:row.segmentId,slots});
  return versionOrder(jobs,slots);
}
export async function fixedVersions(root:string,jobs:State[]){
  if(!jobs.length)return versionOrder([]);
  return withProjectWrite(root,()=>segmentVersions(root,jobs[0]!,jobs));
}

// Operation identities never change. Only skip unrelated segments, always refresh matching states.
export async function segmentOperation(root:string,name:string,row:Pick<Entry,'episodeId'|'segmentId'>,index?:Map<string,string>){
  const tag=row.episodeId+'/'+row.segmentId;
  if(index?.has(name)&&index.get(name)!==tag)return;
  const job=await seedOperation(root,name.slice(0,-5));
  if(job)index?.set(name,job.episodeId+'/'+job.segmentId);
  return job;
}
// This is the last local step before the video POST. All callers share the durable latch.
export async function markGenerating(root:string,job:State,index?:Map<string,string>){
  if(isStoryVideo(job.model)){
    await withProjectWrite(root,async()=>{
      const original=await seedOperation(root,job.operationId);
      if(!original||original.provider!==job.provider||original.route!==job.route||job.provider==='yingman'&&original.route!=='auto'||(job.provider==='nzt'||job.provider==='zhiying')&&!job.dispatch||original.status!=='prepared'||
         original.generation||original.taskId||original.submittedAt||original.successorId||
         original.episodeId!==job.episodeId||original.segmentId!==job.segmentId||original.model!==job.model||
         original.lastError?.code==='CREATE_RATE_LIMITED'||(await savedAcceptance(root,original))||
         original.credentialRef!==job.credentialRef||original.planHash!==job.planHash||original.requestHash!==job.requestHash||
         original.planId!==job.planId||original.projectId!==job.projectId||original.retryOf!==job.retryOf)
        fail('YINGMAN_DISPATCH_STATE','原操作已经尝试提交或与本次授权不符。请核对原操作 '+job.operationId);
      if(job.provider==='zhiying'&&await costPause(root,{batchId:job.planId,scopeHash:job.planHash},job.credentialRef))
        fail('ZY_COST_PAUSED','智赢本批费用超出授权，未发出本段。');
      const file=await seedPath(root,'sequence/'+job.episodeId+'/'+job.segmentId+'.json');
      let high=await exists(file)?parse(z.number().int().nonnegative(),await readJson(file)):0;
      const jobs:State[]=[];
      for(const name of await readdir(await seedPath(root,'operations'))){
        if(!name.endsWith('.json'))continue;
        const other=await segmentOperation(root,name,job,index);
        if(other&&isStoryVideo(other.model)&&other.projectId===job.projectId&&other.episodeId===job.episodeId&&other.segmentId===job.segmentId&&attempted(other))jobs.push(other);
      }
      const order=await segmentVersions(root,job,jobs);
      for(const n of Object.keys(order.slots))high=Math.max(high,Number(n));
      for(const other of jobs)high=Math.max(high,other.generation?.sequence??0);
      job.generation={sequence:high+1,startedAt:new Date().toISOString(),fixed:true};
      await writeJson(file,job.generation.sequence);
      job.status='submitting';delete job.lastError;delete job.retryAfterAt;
      await save(root,job);
    });
    return;
  }
  job.status='submitting';delete job.lastError;await save(root,job);
}

// Read old rate-limit records only when this operation is selected, under its request lease.
export async function restoreYingmanAttempt(root:string,job:State){
  if(job.taskId)return;
  await restoreAcceptance(root,job);
  if(job.taskId)return;
  const error=job.lastError;
  if(job.status==='prepared'&&(job.generation||job.dispatch)&&error?.code!=='CREATE_RATE_LIMITED'){
    job.status='submit_unknown';job.lastError={code:'SUBMIT_UNKNOWN',message:'已保存发起序号，尚无可信受理回执。'};
    await save(root,job);return;
  }
  if(!error||job.provider!=='yingman')return;
  const oldPrepared=job.status==='prepared'&&error.code==='CREATE_RATE_LIMITED';
  const oldFailed=job.status==='failed'&&/^Seedance HTTP 429\b/u.test(error.message)&&
    (error.code==='CREATE_REJECTED'||error.code==='YINGMAN_CREATE_REJECTED'&&job.createRejectionSource!=='response');
  if(!oldPrepared&&!oldFailed)return;
  // Historical writers saved only the message. It cannot rule out an ID in the discarded envelope.
  job.status='submit_unknown';
  job.lastError={code:'SUBMIT_UNKNOWN',message:error.message};
  delete job.retryAfterAt;
  await save(root,job);
}
export async function save(root:string,job:State,replaceAttempt=false){
  job.updatedAt=new Date(Date.now()).toISOString();
  // The per-attempt record keeps its task receipt even after a separately authorized retry.
  await writeJson(await operationPath(root,job.operationId),parse(State,job));
  const path=await statePath(root,job.requestHash,job.route);
  if(!replaceAttempt && await exists(path) && parse(State,await readJson(path)).operationId!==job.operationId)return;
  await writeJson(path,parse(State,job));
}
type AcceptanceSource='create'|'confirmed';
export const taskIndex=(root:string,job:State,id:string)=>seedPath(root,(job.provider==='zhiying'?'zhiying/':job.provider==='nzt'?'nzt/':'')+'tasks/'+canonicalSha256([job.credentialRef,id])+'.json');
export async function receipt(root:string,job:State,id:string,observed?:Pick<State,'status'|'rawStatus'|'lastError'>,source?:AcceptanceSource){
  if(isZyModel(job.model)){
    verifyZyTask(job.model,id);
    if(job.acceptedCost===undefined)job.acceptedCost=job.cost??null;
  }
  const link=await taskIndex(root,job,id);
  const keepDownloaded=source==='confirmed'&&job.status==='downloaded'&&!!job.output&&observed?.status==='generated';
  await withProjectWrite(root,async()=>{
    if(await exists(link)&&await readJson(link)!==job.operationId){
      // The submitting caller will persist this as evidence, never as a usable task.
      if(job.provider==='zhiying'&&source==='create'&&!job.taskId)job.candidateTaskId=id;
      fail('SEED_CONTRACT','Provider task already belongs to another operation.');
    }
    if(isStoryVideo(job.model)){
      const file=await seedPath(root,'accepted/'+job.operationId+'.json');
      const identity=acceptanceIdentity(job,id);
      const observation=observed&&{status:observed.status,rawStatus:observed.rawStatus,lastError:observed.lastError};
      if(await exists(file)){
        const prior=parse(Acceptance,await readJson(file));
        if((prior.model??YM_LEGACY)!==job.model||!samePath(prior.root,root)||canonicalSha256(prior.identity)!==canonicalSha256(identity))fail('SEED_STATE','原始受理回执与故事根或操作不符。');
        job.submittedAt=prior.submittedAt;
        if(job.provider==='nzt'||job.provider==='zhiying')job.cost=prior.cost;
        if(job.provider==='zhiying'){
          job.refunded=prior.refunded;
          job.acceptedCost=prior.acceptedCost===undefined?prior.cost??null:prior.acceptedCost;
        }
        if(source==='confirmed'){
          await writeJson(file,parse(Acceptance,{...prior,source,observed:observation}));
        }else observed=prior.observed;
      }else{
        job.submittedAt??=new Date(Date.now()).toISOString();
        await writeJson(file,parse(Acceptance,{root:await realpath(root),model:job.model,cost:job.cost,acceptedCost:job.acceptedCost,refunded:job.refunded,identity,submittedAt:job.submittedAt,observed:observation,source}));
      }
    }
    await writeJson(link,job.operationId);
    job.taskId=id;job.status=keepDownloaded?'downloaded':observed?.status??'queued';job.rawStatus=observed?.rawStatus??'queued';job.submittedAt??=new Date(Date.now()).toISOString();
    job.lastError=observed?.lastError;await save(root,job);
  });
}
const Acceptance=z.object({
  refunded:z.boolean().optional(),cost:z.number().optional(),acceptedCost:z.number().int().nonnegative().nullish(),
  model:Model.optional(), // Pre-upgrade receipts were always special1.
  root:z.string().min(1),
  identity:z.object({projectId:z.uuid(),episodeId:Id,segmentId:Id,planId:z.uuid(),planHash:Hash,
    operationId:z.uuid(),requestHash:Hash,credentialRef:Hash,dispatchHash:Hash.optional(),taskId:JobSchema.shape.taskId.unwrap()}).strict(),
  submittedAt:z.iso.datetime(),observed:JobSchema.pick({status:true,rawStatus:true,lastError:true}).optional(),
  source:z.enum(['create','confirmed']).optional()
}).strict();
const acceptanceIdentity=(job:State,taskId:string)=>({
  projectId:job.projectId,episodeId:job.episodeId,segmentId:job.segmentId,planId:job.planId,
  planHash:job.planHash,operationId:job.operationId,requestHash:job.requestHash,credentialRef:job.credentialRef,...(job.provider==='nzt'||job.provider==='zhiying'?{dispatchHash:canonicalSha256(job.dispatch??null)}:{}),taskId
});
// Call under the original request lease. A hash or upload log cannot reconstruct a lost ID.
export async function savedAcceptance(root:string,job:State){
  const path=await seedPath(root,'accepted/'+job.operationId+'.json');
  if(!await exists(path))return;
  const saved=parse(Acceptance,await readJson(path)),id=saved.identity.taskId;
  if(isZyModel(job.model)){
    verifyZyTask(job.model,id);
    const original=saved.acceptedCost===undefined?saved.cost??null:saved.acceptedCost;
    if(original!==(saved.cost??null)||job.acceptedCost!==undefined&&job.acceptedCost!==original)
      fail('SEED_STATE','智赢原始受理费用与回执不一致。');
    job.acceptedCost=original;
  }
  if((saved.model??YM_LEGACY)!==job.model||!samePath(saved.root,root)||(job.taskId&&job.taskId!==id)||canonicalSha256(saved.identity)!==canonicalSha256(acceptanceIdentity(job,id)))
    fail('SEED_STATE','受理回执与原账号、操作或任务号不符。');
  return saved;
}
export async function unverifiedYingmanTask(root:string,job:State){
  if(job.provider!=='yingman'||!job.candidateTaskId)return;
  const saved=await savedAcceptance(root,job);
  const bound=job.taskId??saved?.identity.taskId;
  if(bound===job.candidateTaskId&&!saved?.source)return bound;
}
export async function restoreAcceptance(root:string,job:State){
  const saved=await savedAcceptance(root,job);
  if(saved&&(job.provider==='zhiying'||job.provider==='nzt'||job.provider==='yingman'&&job.route==='auto')&&saved.source==='create'){
    const link=await taskIndex(root,job,saved.identity.taskId);
    if(!job.taskId||!await exists(link)){
      if(job.provider!=='yingman'&&!job.dispatch||!job.credentialRef)
        fail('SEED_STATE','缺少可恢复的原始受理记录。');
      const plan=await readPlan(root,job.planId);
      frozenItem(plan,job);
      const account=await seedPath(root,'accounts/'+job.planId+'.json');
      const grant={credentialRef:job.credentialRef,scopeHash:plan.scopeHash,provider:plan.provider,route:plan.route};
      if(!await exists(account)||canonicalSha256(await readJson(account))!==canonicalSha256(grant))
        fail('CREDENTIAL_CHANGED','无法核对原批次账号。');
      // Only the index was lost. Replaying the initial observation would erase later status and delivery.
      if(job.taskId)await withProjectWrite(root,async()=>{
        if(!await exists(link))await writeJson(link,job.operationId);
      });
    }
  }
  if(saved&&!job.taskId&&(saved.source||saved.identity.taskId!==job.candidateTaskId))
    await receipt(root,job,saved.identity.taskId,saved.observed,saved.source);
}
export function initial(plan:SeedPlan,row:Entry):State{
  const now=new Date().toISOString();
  return {schemaVersion:1,...(isZyModel(plan.model)?{provider:'zhiying' as const}:isNztModel(plan.model)?{provider:'nzt' as const}:isYingman(plan.model)?{provider:'yingman' as const,route:plan.route}:{provider:'yiciyuang' as const}),model:plan.model,operationId:randomUUID(),projectId:plan.projectId,planId:plan.batchId,
    planHash:plan.scopeHash,episodeId:row.episodeId,segmentId:row.segmentId,revision:0,inputHash:row.requestHash,requestHash:row.requestHash,
    attempt:1,status:'prepared',createdAt:now,updatedAt:now};
}
