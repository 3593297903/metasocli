import { z } from 'zod';
import { Hash, parse } from '../contracts/story.js';
import { fail } from '../core/errors.js';
import { canonicalSha256 } from '../storage/canonical.js';
import { exists } from '../storage/paths.js';
import { readJson, writeJson } from '../storage/io.js';
import { withProjectWrite } from '../storage/locking.js';
import { isZyModel } from './models.js';
import { batchAttempt, frozenItem, savedAcceptance, seedOperation, seedPath, type State, type SeedPlan } from '../seedance/store.js';

const points=z.number().int().nonnegative();
const Event=z.object({
  operationId:z.uuid(),taskId:z.string().min(1),episodeId:z.string(),segmentId:z.string(),
  limit:points,quoted:points.nullable(),actual:points,difference:points,phase:z.enum(['create','query'])
}).strict();
const Review=z.object({hash:Hash,authorizationId:z.uuid(),at:z.iso.datetime()}).strict();
const Ledger=z.object({batchId:z.uuid(),scopeHash:Hash,credentialRef:Hash,events:z.array(Event),reviews:z.array(Review)}).strict();
type Ledger=z.infer<typeof Ledger>;

const costFile=(root:string,id:string)=>seedPath(root,'zhiying/cost/'+parse(z.uuid(),id)+'.json');
function fingerprint(ledger:Ledger,n=ledger.events.length){
  return canonicalSha256({batchId:ledger.batchId,scopeHash:ledger.scopeHash,credentialRef:ledger.credentialRef,events:ledger.events.slice(0,n)});
}
function active(ledger:Ledger){
  const last=ledger.events.at(-1);
  if(!last)return;
  const hash=fingerprint(ledger);
  if(!ledger.reviews.some(r=>r.hash===hash))return {...last,hash,events:ledger.events};
}
async function load(root:string,id:string,scopeHash:string,credentialRef?:string){
  const path=await costFile(root,id);
  if(!await exists(path))return;
  const ledger=parse(Ledger,await readJson(path));
  if(ledger.batchId!==id||ledger.scopeHash!==scopeHash||credentialRef&&ledger.credentialRef!==credentialRef)
    fail('SEED_STATE','智赢费用记录与原账号或批次不符。');
  for(const review of ledger.reviews){
    const grant=await seedPath(root,'zhiying/reviews/'+review.authorizationId+'.json');
    if(!ledger.events.some((_,i)=>fingerprint(ledger,i+1)===review.hash)||!await exists(grant)||await readJson(grant)!==review.hash)
      fail('SEED_STATE','费用复核授权无法验证。');
  }
  return ledger;
}
export async function costPause(root:string,plan:Pick<SeedPlan,'batchId'|'scopeHash'>,account?:string){
  const ledger=await load(root,plan.batchId,plan.scopeHash,account);
  return ledger&&active(ledger);
}

// Append evidence only. A lower observation or refund cannot erase a prior overrun.
export async function recordCost(root:string,plan:SeedPlan,job:State,phase:'create'|'query'){
  if(!isZyModel(plan.model)||plan.batchId!==job.planId)return;
  const actual=phase==='create'?job.acceptedCost:job.queryCost;
  const limit=plan.maxUnitPoints!;
  if(actual==null||actual<=limit)return;
  frozenItem(plan,job);
  const receipt=await savedAcceptance(root,job);
  if(!receipt||!job.credentialRef)fail('SEED_STATE','超价记录缺少可信受理回执。');
  const credentialRef=job.credentialRef;
  const {batchId,scopeHash}=plan;
  return withProjectWrite(root,async()=>{
    const path=await costFile(root,batchId);
    const ledger:Ledger=await load(root,batchId,scopeHash,credentialRef)??{batchId,scopeHash,credentialRef,events:[],reviews:[]};
    if(!ledger.events.some(e=>e.operationId===job.operationId&&e.actual>=actual)){
      ledger.events.push({operationId:job.operationId,taskId:receipt.identity.taskId,episodeId:job.episodeId,segmentId:job.segmentId,
        phase,limit,quoted:job.quotedPrice??null,actual,difference:actual-limit});
      await writeJson(path, ledger);
    }
    return active(ledger);
  });
}

// Check only this frozen batch once at entry. This also covers a crash between the
// durable receipt and the cost ledger. The per-POST guard reads just one ledger.
export async function recoverCosts(root:string,plan:SeedPlan,credentialRef:string,review?:{hash:string;authorizationId:string}){
  const {batchId,scopeHash}=plan;
  if(await exists(await seedPath(root,'bindings/'+batchId))){
    for(const item of plan.items){
      if(!item.request)continue;
      let job=await batchAttempt(root,plan,item);
      while(job?.planId===batchId){
        frozenItem(plan,job);
        if(job.credentialRef&&job.credentialRef!==credentialRef)fail('CREDENTIAL_CHANGED','费用核对须使用智赢原账号。');
        if(job.dispatch&&await savedAcceptance(root,job)){
          await recordCost(root,plan,job,'create');
          if(job.queryCost===undefined)job.queryCost=job.cost;
          await recordCost(root,plan,job,'query');
        }
        if(!job.successorId)break;
        const child=await seedOperation(root,job.successorId);
        if(!child||child.retryOf!==job.operationId||child.attempt!==job.attempt+1||child.planId!==batchId||child.requestHash!==item.requestHash)
          fail('RETRY_CONFLICT','智赢费用核对发现重试链异常。');
        job=child;
      }
    }
  }
  if(!review)return costPause(root,plan,credentialRef);
  await withProjectWrite(root,async()=>{
    const ledger=await load(root,batchId,scopeHash,credentialRef);
    if(!ledger||review.hash!==fingerprint(ledger)||!ledger.events.length)
      fail('GENERATION_NOT_AUTHORIZED','费用暂停记录已变更或不存在，请重新核对。');
    const prior=ledger.reviews.find(r=>r.hash===review.hash);
    if(prior){
      if(prior.authorizationId!==review.authorizationId)fail('GENERATION_NOT_AUTHORIZED','本次费用复核已经授权。');
      return;
    }
    const grant=await seedPath(root,'zhiying/reviews/'+parse(z.uuid(),review.authorizationId)+'.json');
    if(await exists(grant)&&await readJson(grant)!==review.hash)fail('GENERATION_NOT_AUTHORIZED','费用复核 ID 已用于其他范围。');
    await writeJson(grant,review.hash);
    ledger.reviews.push({...review,at:new Date().toISOString()});
    await writeJson(await costFile(root,batchId),ledger);
  });
  return costPause(root,plan,credentialRef);
}
