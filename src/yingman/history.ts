import { readdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startedAt } from './versions.js';
export { startedAt, versionOrder } from './versions.js';
import { z } from 'zod';
import { parse, type Story } from '../contracts/story.js';
import { fail, isCode, publicError } from '../core/errors.js';
import { inReview, reconcileOutput } from '../jobs/video.js';
import { readJson } from '../storage/io.js';
import { exists, projectPath } from '../storage/paths.js';
import { videoBilling } from '../seedance/request.js';
import { readPlan, seedOperation, seedPath, type State } from '../seedance/store.js';

type Row=Pick<State,'episodeId'|'segmentId'>;
type Problem=Partial<Row>&{operationId?:string;batchId?:string;issue:ReturnType<typeof publicError>};
type Source={id:string;ordinal:number;part?:string};
type Binding=Row&{batchId:string;operationId:string;sourceSegment?:Source};
export async function recordIds(root:string,folder:string){
  const path=await seedPath(root,folder);
  return await exists(path)?(await readdir(path)).filter(f=>f.endsWith('.json')).map(f=>f.slice(0,-5)):[];
}

// Read each original once. Batch pins also identify a damaged or missing operation by segment.
export async function yingmanHistory(root:string,story:Story,unified=false){
  const jobs=new Map<string,State>(),unreadable=new Map<string,Problem>(),issues:Problem[]=[],bindings:Binding[]=[];
  for(const operationId of await recordIds(root,'operations')){
    try{
      const job=await seedOperation(root,operationId);
      if((job?.provider==='yingman'||unified&&(job?.provider==='nzt'||job?.provider==='zhiying'))&&job.projectId===story.projectId)jobs.set(operationId,job);
    }catch(error){unreadable.set(operationId,{operationId,issue:publicError(error)});}
  }
  const dir=await seedPath(root,'bindings');
  for(const batchId of await exists(dir)?await readdir(dir):[]){
    try{
      const plan=await readPlan(root,batchId);
      if(plan.provider!=='yingman'&&!(unified&&(plan.provider==='nzt'||plan.provider==='zhiying')))continue;
      for(const {episodeId,segmentId,requestHash,sourceSegment} of plan.items){
        const row={episodeId,segmentId,batchId};
        let operationId:string|undefined;
        try{
          const file=await seedPath(root,'bindings/'+batchId+'/'+requestHash+'.json');
          if(!await exists(file))continue;
          operationId=parse(z.uuid(),await readJson(file));
          bindings.push({...row,operationId,sourceSegment});
          const job=jobs.get(operationId);
          if(!job||job.requestHash!==requestHash||job.episodeId!==episodeId||job.segmentId!==segmentId||job.provider!==plan.provider||job.route!==plan.route)
            fail('SEED_STATE','批次绑定的原操作缺失、损坏或归属不符。');
        }catch(error){issues.push({...row,operationId,issue:(operationId&&unreadable.get(operationId)?.issue)||publicError(error)});}
      }
    }catch(error){issues.push({batchId,issue:publicError(error)});}
  }
  for(const job of jobs.values()){
    const bad=job.successorId&&unreadable.get(job.successorId);
    if(bad)issues.push({...bad,episodeId:job.episodeId,segmentId:job.segmentId});
  }
  for(const bad of unreadable.values())if(!issues.some(i=>i.operationId===bad.operationId))issues.push(bad);
  const episodes=new Map(story.episodes.map(e=>[e.id,new Set(e.segments.map(s=>s.id))]));
  for(const row of [...jobs.values(),...bindings]){
    const ids=episodes.get(row.episodeId)??new Set<string>();ids.add(row.segmentId);episodes.set(row.episodeId,ids);
  }
  // Resolve ordinary collection against the frozen source, even after a draft
  // was reordered or an ID was renamed. Do not let a recycled ID claim an old shot.
  const catalog=[...episodes].map(([id,ids])=>{
    const current=story.episodes.find(e=>e.id===id)?.segments??[];
    const pins=bindings.filter(b=>b.episodeId===id&&b.sourceSegment);
    const segments=[];
    for(const segmentId of ids){
      const live=current.find(s=>s.id===segmentId)?.seedance?.sourceSegment;
      const past=pins.filter(b=>b.segmentId===segmentId);
      if(unified&&!past.length&&live&&pins.some(b=>b.sourceSegment?.id===live.id&&b.sourceSegment.part===live.part)&&
        !bindings.some(b=>b.episodeId===id&&b.segmentId===segmentId))continue;
      const sourceSegment=(unified&&past[0]?.sourceSegment)||live;
      if(unified&&sourceSegment&&past.length){
        const identities=[...past.map(b=>b.sourceSegment!),...(live?[live]:[])];
        if(identities.some(s=>s.id!==sourceSegment.id||s.part!==sourceSegment.part||s.ordinal!==sourceSegment.ordinal))
          issues.push({episodeId:id,segmentId,issue:{code:'SOURCE_AMBIGUOUS',
            message:'该集段来源已变化，请按原操作号取回。候选 '+past.map(b=>b.sourceSegment!.id+' '+b.operationId).join('、')}});
      }
      segments.push({id:segmentId,...(sourceSegment?{seedance:{sourceSegment}}:{})});
    }
    return {id,segments};
  });
  return {jobs,bindings,issues,episodes:catalog};
}

const quotePath=(path:string)=>/[$\x60"]/u.test(path)?"'"+path.replaceAll("'","''")+"'":'"'+path+'"';
export function operationCommand(root:string,job:State,local=false){
  const cli=local?'node '+quotePath(fileURLToPath(new URL('../cli/main.js',import.meta.url))):'metasocli';
  return cli+(job.provider==='nzt'||job.provider==='zhiying'?' seedance':' yingman')+' collect --root '+quotePath(resolve(root))+' --operation '+job.operationId;
}

export async function uncollected(root:string,job:State,version?:number,ordinal?:number){
  if(!job.taskId||['failed','cancelled'].includes(job.status))return;
  let lastKnown:string;
  if(job.archive||inReview(job))lastKnown='旧待核对原片，待归档';
  else{
    try{
      if(await reconcileOutput(root,job,!!job.output))return;
      if(await exists(await projectPath(root,'.metasocli/receipts/'+job.operationId+'-download.json')))lastKnown='曾取回，正式原片缺失';
      else if(job.status==='generated')lastKnown='已完成，未取回';
      else if(job.status==='running')lastKnown='最近查询仍在生成，未取回';
      else if(job.status==='query_unknown')lastKnown='已受理，最近查询未核实';
      else lastKnown=job.taskId?'已受理，未取回':'受理待查';
    }catch(error){lastKnown=isCode(error,'OUTPUT_MISSING')?'曾取回，正式原片缺失':'本地交付记录冲突（'+publicError(error).code+'）';}
  }
  const ep=/^(?:ep|episode|e)[_-]?(\d+)$/iu.exec(job.episodeId),seg=/^(?:s|seg|segment)[_-]?(\d+)$/iu.exec(job.segmentId);
  const scope=ep&&seg?'第'+Number(ep[1])+'集第'+(ordinal??Number(seg[1]))+'段':job.episodeId+'/'+job.segmentId;
  const command=version?'取回'+scope+'的第'+('零一二三四五六七八九十'[version]??version)+'版':
    operationCommand(root,job);
  return {...(job.provider==='zhiying'?{retention:'成功后请在 48 小时内取回'}:{}),provider:job.provider,model:job.model,billing:videoBilling(job.model),episodeId:job.episodeId,segmentId:job.segmentId,version,operationId:job.operationId,taskId:job.taskId,
    startedAt:startedAt(job),acceptedAt:job.submittedAt,status:job.status,lastKnown,command,exactCommand:operationCommand(root,job)};
}
