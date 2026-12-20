import { operationCommand, recordIds, startedAt, uncollected, yingmanHistory } from './history.js';
import { projectPath } from '../storage/paths.js';
import { reconcileOutput } from '../jobs/video.js';
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import { Selection } from '../contracts/batch.js';
import { Id, parse, type Story } from '../contracts/story.js';
import { TaskId } from '../contracts/task.js';
import { fail, isCode, publicError } from '../core/errors.js';
import { YingmanClient } from './client.js';
import { loadStory } from '../core/project.js';
import { isLegacyNzt, YM_LEGACY } from '../seedance/request.js';
import { batchAttempt, batchAuthorized, fixedVersions, lockRequests, readPlan, savedAcceptance, stateFor,
  submissionChain, unattemptedYingman, unverifiedYingmanTask, type SeedPlan, type State } from '../seedance/store.js';
import { costPause } from '../zhiying/cost.js';
import { originalNext, collectYingmanOperation, recoverSubmissionRecord, recoverYingmanHistory } from '../seedance/run.js';

export async function collectionCatalog(root:string,story:Story){
  return {episodes:(await yingmanHistory(root,story,true)).episodes};
}
async function bookedRetries(root:string){
  const history=await yingmanHistory(root,await loadStory(root),true);
  return [...history.jobs.values()].filter(j=>j.retryOf&&j.status==='prepared');
}
export async function submissionAttempts(root:string,plan:SeedPlan,bookings?:State[]){
  const held=[];
  const booked=(bookings??await bookedRetries(root)).filter(j=>j.planId===plan.batchId);
  let unfinished=false;
  for(const item of plan.items){
    if(!item.request)continue;
    const row={batchId:plan.batchId,episodeId:item.episodeId,segmentId:item.segmentId};
    let lease,operationId:string|undefined;
    try{
      lease=await lockRequests(root,[item.requestHash],0);
      const pin=await batchAttempt(root,plan,item),head=await stateFor(root,plan,item);
      operationId=head?.operationId??pin?.operationId;
      const {chain,conflict}=await submissionChain(root,plan,item,pin,head,plan.provider==='zhiying'&&!!pin&&
        (!!head?.retryOf||!!pin.successorId||booked.some(j=>j.requestHash===item.requestHash)));
      const orphan=booked.find(j=>j.requestHash===item.requestHash&&!chain.some(node=>node.operationId===j.operationId));
      if(conflict||orphan){
        operationId=conflict??orphan!.operationId;
        fail('RETRY_CONFLICT','原批次的双向授权链不完整：'+operationId);
      }
      const noteUnsent=()=>{
        if(plan.model===YM_LEGACY||isLegacyNzt(plan.model))held.push({...row,operationId,reason:'旧型号已停用，此段未发，请重新点名生成。'});
        else unfinished=true;
      };
      if(!chain.length){noteUnsent();continue;}
      for(const record of chain){
        operationId=record.operationId;
        const job=await recoverSubmissionRecord(root,record);
        if(job.status==='prepared'){
          if(unattemptedYingman(job)&&(!job.retryOf||job.planId===plan.batchId&&chain.length>1))noteUnsent();
          else held.push({...row,operationId,retryOf:job.retryOf,reason:'发起记录或原批次授权待核对',issue:job.lastError});
        }
        if(job.status==='submit_unknown'||job.status==='failed'&&!job.taskId||job.lastError?.code==='RETRY_SUPERSEDED'){
          const reason=job.status==='submit_unknown'?'受理待查':job.status==='cancelled'?'原授权已撤销':'拒收';
          held.push({...row,operationId,retryOf:job.retryOf,reason,issue:job.lastError});
        }
      }
    }catch(error){
      const issue=publicError(error);
      if(isCode(error,'LOCK_BUSY')){
        const head=await stateFor(root,plan,item).catch(()=>undefined);
        held.push({...row,operationId:head?.operationId,reason:'其他窗口正在处理本段',issue});
      }else held.push({...row,operationId,reason:'原操作或授权链待核对',issue});
    }finally{await lease?.release();}
  }
  return {unfinished,held};
}
export async function unfinishedSubmissions(root:string){
  const pending=[],held=[],bookings=await bookedRetries(root);
  for(const id of await recordIds(root,'authorizations')){
    const plan=await readPlan(root,id);
    if(plan.provider!=='nzt'&&plan.provider!=='zhiying'&&plan.route!=='auto'||!await batchAuthorized(root,plan,false))continue;
    const snapshot=await submissionAttempts(root,plan,bookings);
    if(snapshot.unfinished){
      const pause=plan.provider==='zhiying'?await costPause(root,plan):undefined;
      pending.push({batchId:id,model:plan.model,scopeHash:plan.scopeHash,...(pause?{costPause:pause}:{})});
      if(pause)held.push({batchId:id,operationId:pause.operationId,reason:'超出授权费用，须核对后明确授权剩余段。',costPause:pause});
    }
    held.push(...snapshot.held);
  }
  return {pending,held};
}


type CollectScope={episodes?:string[];selection?:unknown;operation?:string;task?:string;batch?:string;
  version?:number;allVersions?:boolean;wait?:boolean;runtime?:string};
export async function collectYingman(root:string,scope:CollectScope,unified=false){
  if([scope.episodes,scope.selection,scope.operation,scope.task].filter(x=>x!==undefined).length!==1||
     (scope.version!==undefined&&(!Number.isSafeInteger(scope.version)||scope.version<1||scope.allVersions))||
     ((scope.operation||scope.task)&&(scope.version||scope.allVersions||scope.batch)))
    fail('BATCH_SCOPE','指定一个取片范围。版本、原操作及任务号不能混用。');
  parse(z.object({episodes:z.array(Id).nonempty().optional(),selection:Selection.optional(),operation:z.uuid().optional(),task:TaskId.optional(),
    batch:z.uuid().optional(),version:z.number().int().positive().optional(),allVersions:z.boolean().optional(),wait:z.boolean().optional(),runtime:z.string().optional()}).strict(),scope);
  const story=await loadStory(root);
  const selected=scope.selection===undefined?undefined:parse(Selection,scope.selection).episodes;
  const filterPlan=scope.batch?await readPlan(root,scope.batch):undefined;
  if(filterPlan&&filterPlan.provider!=='yingman'&&!(unified&&(filterPlan.provider==='nzt'||filterPlan.provider==='zhiying')))fail('BATCH_SCOPE','请指定萤漫批次。');
  const history=await yingmanHistory(root,story,unified);
  let exact:State|undefined;
  if(scope.operation)exact=history.jobs.get(scope.operation);
  if(scope.task){
    let matches:State[]=[];
    for(const j of history.jobs.values()){
      try{if((j.taskId??(await savedAcceptance(root,j))?.identity.taskId)===scope.task)matches.push(j);}
      catch(error){history.issues.push({episodeId:j.episodeId,segmentId:j.segmentId,operationId:j.operationId,issue:publicError(error)});}
    }
    if(unified&&matches.length>1)fail('SEED_STATE','任务号对应多个原单，请指定 --operation '+matches.map(j=>j.provider+' '+j.operationId).join(' / '));
    if(matches.length>1){const account=await YingmanClient.configured();matches=matches.filter(j=>j.credentialRef===account.credentialRef);}
    if(matches.length===1)exact=matches[0];
  }
  if((scope.operation||scope.task)&&!exact)fail('SEED_STATE','未找到唯一匹配的原故事操作和账号：'+(scope.operation??scope.task));
  const episodeIds=selected?.map(e=>e.episodeId)??scope.episodes??[exact!.episodeId];
  if(new Set(episodeIds).size!==episodeIds.length)fail('BATCH_SCOPE','集不能重复。');
  const rows:{episodeId:string;segmentId:string}[]=[];
  for(const episodeId of episodeIds){
    const all=history.episodes.find(e=>e.id===episodeId)?.segments.map(s=>s.id)??[];
    const pick=selected?.find(e=>e.episodeId===episodeId)?.segmentIds??(exact?[exact.segmentId]:undefined);
    if(!all.length||pick&&(pick.some(id=>!all.includes(id))||new Set(pick).size!==pick.length))fail('BATCH_SCOPE','故事中找不到指定集段或范围重复：'+episodeId);
    for(const segmentId of all)if(!pick||pick.includes(segmentId))rows.push({episodeId,segmentId});
  }
  const reminders:NonNullable<Awaited<ReturnType<typeof uncollected>>>[]=[];
  const submissions=[],exceptions=[];
  const segments=[];
  const waiting=new Map<string,{at:number;poll:()=>Promise<void>}>();
  for(const row of rows){
    const {episodeId,segmentId}=row;
    try{
      if(filterPlan&&!filterPlan.items.some(i=>i.episodeId===episodeId&&i.segmentId===segmentId)){
        segments.push({...row,status:'outside_batch'});continue;
      }
      const forRow=(j:{episodeId?:string;segmentId?:string})=>j.episodeId===episodeId&&j.segmentId===segmentId;
      const pins=history.bindings.filter(forRow);
      const boundId=filterPlan?pins.find(b=>b.batchId===filterPlan.batchId)?.operationId:undefined;
      const targetId=exact?.operationId??boundId;
      const damaged=history.issues.filter(i=>forRow(i)&&!(targetId&&i.issue.code==='SOURCE_AMBIGUOUS')&&(!targetId||!i.operationId||i.operationId===targetId));
      if(damaged.length){
        segments.push({...row,status:'blocked',operationId:damaged[0]!.operationId,issue:damaged[0]!.issue,records:damaged});continue;
      }
      const attempts:State[]=[],unsent:State[]=[];
      for(const original of history.jobs.values()){
        if(!forRow(original))continue;
        try{
          const job=await recoverYingmanHistory(root,original);
          if(job.status==='prepared'||job.lastError?.code==='RETRY_SUPERSEDED'){unsent.push(job);continue;}
          attempts.push(job);
        }catch(error){
          if(!targetId||original.operationId===targetId){
            segments.push({...row,operationId:original.operationId,status:'blocked',issue:publicError(error)});
            damaged.push({operationId:original.operationId,issue:publicError(error)});
          }
        }
      }
      if(damaged.length)continue;
      const order=await fixedVersions(root,attempts);
      const describe=(j:State)=>({provider:j.provider,cost:j.cost,model:j.model,operationId:j.operationId,taskId:j.taskId,startedAt:startedAt(j),acceptedAt:j.submittedAt,
        version:order.version(j),batches:[...new Set([j.planId,...pins.filter(b=>b.operationId===j.operationId).map(b=>b.batchId)])],status:j.status});
      const eligible=(jobs:State[])=>jobs.filter(j=>(!targetId||j.operationId===targetId)&&(!filterPlan||j.operationId===boundId));
      const details=async(j:State)=>{
        const output=j.status==='downloaded'&&j.output&&!j.archive&&!await unverifiedYingmanTask(root,j)&&await reconcileOutput(root,j,true).catch(()=>false)?j.output:undefined;
        return {...describe(j),path:output&&await projectPath(root,output.path),sha256:output?.sha256,
          command:operationCommand(root,j),localCommand:operationCommand(root,j,true)};
      };
      const pending=eligible(unsent).map(j=>({...row,...describe(j),submission:'未提交',retryAfterAt:j.retryAfterAt,issue:j.lastError}));
      submissions.push(...pending);
      const candidates=eligible(attempts);
      let jobs:State[];
      if(scope.version){
        const ids=order.slots[scope.version]??[];
        if(!ids.length)fail('VERSION_MISSING','此集段没有该固定版号。');
        if(ids.length!==1){
          segments.push({...row,status:'version_order_unknown',requestedVersion:scope.version,
            operations:await Promise.all(order.versions.filter(j=>ids.includes(j.operationId)).map(details))});continue;
        }
        const version=candidates.find(j=>j.operationId===ids[0]);
        if(!version)fail('VERSION_MISSING','此版号无法匹配指定范围内的原操作。');
        jobs=[version];
      }else if(scope.allVersions||targetId)jobs=candidates.sort(order.compare);
      else{
        const latest=order.latest(candidates);
        if(!latest&&candidates.length){segments.push({...row,status:'version_order_unknown',operations:await Promise.all(candidates.map(details))});continue;}
        jobs=latest?[latest]:[];
      }
      if(!jobs.length){segments.push({...row,...pending[0],status:'prepared',submission:'未提交'});continue;}
      if(!scope.version&&!scope.allVersions&&!targetId){
        for(const older of candidates){
          if(jobs.includes(older))continue;
          if(await unverifiedYingmanTask(root,older)){
            exceptions.push({...row,...describe(older),reason:'原片归属待核对'});continue;
          }
          if(!older.taskId||['failed','cancelled'].includes(older.status)){
            exceptions.push({...row,...describe(older),reason:older.status==='submit_unknown'?'受理待查':older.taskId?'原任务终止':'拒收',issue:older.lastError});continue;
          }
          const notice=await uncollected(root,older,order.version(older),story.episodes.find(e=>e.id===older.episodeId)?.segments.find(s=>s.id===older.segmentId)?.seedance?.sourceSegment?.ordinal);
          if(notice)reminders.push(notice);
        }
      }
      for(const job of jobs){
        try{
          const check=(first:boolean)=>collectYingmanOperation(root,job.operationId,!!scope.wait,scope.runtime,first);
          const {nextCheckAt,...result}=await check(true);
          const detail={...row,...describe(job),...result,submission:result.status==='ownership_review'?'原片归属待核对':result.taskId?'已受理':result.status==='submit_unknown'?'受理待查':result.status==='failed'?'拒收':'未提交',
            ...(result.status==='submit_unknown'&&!targetId&&!scope.allVersions?{note:'最新尝试受理待查，原操作号 '+job.operationId}:{} )};
          segments.push(detail);
          if(scope.wait&&detail.output)process.stderr.write(episodeId+'/'+segmentId+' 已收片 '+detail.output.absolutePath+'\n');
          if(nextCheckAt!==undefined){
            const pending={at:nextCheckAt,async poll(){
              try{
                const {nextCheckAt:next,...update}=await check(false);
                Object.assign(detail,update);
                if(next!==undefined){pending.at=next;return;}
                if(update.output)process.stderr.write(episodeId+'/'+segmentId+' 已收片 '+update.output.absolutePath+'\n');
              }catch(error){Object.assign(detail,{status:'blocked',issue:publicError(error)});}
              waiting.delete(job.operationId);
            }};
            waiting.set(job.operationId,pending);
          }
        }catch(error){segments.push({...row,...describe(job),status:'blocked',issue:publicError(error)});}
      }
    }catch(error){segments.push({...row,status:'blocked',issue:publicError(error)});}
  }
  while(waiting.size){
    const pending=[...waiting.values()];
    const at=Math.min(...pending.map(p=>p.at));
    await sleep(Math.max(0,at-Date.now()));
    for(const p of pending)if(p.at<=Date.now())await p.poll();
  }
  const labels:Record<string,string>={prepared:'未提交',queued:'已受理，排队中',running:'仍在生成',submit_unknown:'受理待查',
    query_unknown:'原单状态待核实',failed:'生成失败',cancelled:'已取消',downloaded:'已收片',generated:'原片待恢复',
    blocked:'请核对本段记录',ownership_review:'原片归属待核对',version_order_unknown:'历史版次先后待核对',outside_batch:'原批次范围外'};
  const resultRows=segments.map(s=>({...s,...('taskId' in s&&s.taskId&&s.status!=='blocked'&&s.status!=='ownership_review'?
    {submission:'复用原单',next:originalNext(s.status,true,'output' in s&&!!s.output)}:{}),statusText:('rawStatus' in s&&s.rawStatus==='review'&&s.status==='running')?'平台待确认':('issue' in s&&s.issue&&/^(?:OUTPUT_|DOWNLOAD_|VIDEO_|YINGMAN_EXPIRED)/u.test(s.issue.code))
    ?'原片待恢复':'submission' in s&&s.submission==='拒收'?'拒收':labels[s.status]??s.status}));
  const unfinished=new Set(segments.filter(s=>!('output' in s&&s.output)).map(s=>s.episodeId+'/'+s.segmentId));
  const delivered=rows.length-unfinished.size;
  const state=delivered===rows.length?'complete':'partial';
  return {exitCode:segments.some(s=>'issue' in s&&s.issue)?2:0,data:{provider:unified?'seedance':'yingman',projectId:story.projectId,root,state,
    total:rows.length,delivered,accepted:0,newlyAccepted:0,reused:resultRows.filter(s=>s.submission==='复用原单').length,segments:resultRows,reminders,exceptions,submissions,unlocated:history.issues.filter(i=>!i.episodeId)}};
}
