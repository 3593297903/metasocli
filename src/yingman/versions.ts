import type { State } from '../seedance/store.js';

// Historical ordinals were the ranks of visible receipts. A late receipt could change several ranks.
export type VersionSlots=Record<string,string[]>;
export const startedAt=(job:State)=>job.generation?.startedAt??job.createdAt;
export const attempted=(job:State)=>job.lastError?.code!=='RETRY_SUPERSEDED'&&
  (!!job.generation||!!job.taskId||job.status!=='prepared'||job.lastError?.code==='CREATE_RATE_LIMITED');

export function versionOrder(input:State[],saved:VersionSlots={}){
  const jobs=input.filter(attempted),byId=new Map(jobs.map(j=>[j.operationId,j]));
  function descends(job:State,other:State){
    const seen=new Set<string>();
    for(let id=job.retryOf;id&&!seen.has(id);id=byId.get(id)?.retryOf){
      if(id===other.operationId)return true;
      seen.add(id);
    }
    return false;
  }
  function compare(a:State,b:State){
    if(a===b)return 0;
    if(descends(a,b))return 1;
    if(descends(b,a))return -1;
    if(a.generation&&b.generation)return a.generation.sequence-b.generation.sequence;
    return startedAt(a).localeCompare(startedAt(b));
  }
  const legacy=jobs.filter(j=>!j.generation?.fixed);
  const possible=legacy.filter(j=>j.taskId||!['failed','cancelled'].includes(j.status)||j.lastError?.code==='CREATE_RATE_LIMITED');
  const slots:VersionSlots={};
  for(const j of possible){
    const others=possible.filter(other=>other!==j);
    const visibleAt=j.submittedAt??startedAt(j);
    // A still-missing receipt can first become visible after the receipts already on disk.
    const min=1+others.filter(o=>compare(o,j)<0&&o.taskId&&(!j.taskId||o.submittedAt&&o.submittedAt<visibleAt)).length;
    const max=1+others.filter(o=>compare(o,j)<=0).length;
    for(let n=min;n<=max;n++)(slots[n]??=[]).push(j.operationId);
  }
  // Frozen historical commands keep their original meaning after later receipt recovery.
  for(const [n,ids] of Object.entries(saved))slots[n]=ids;
  for(const job of jobs){
    if(!job.generation?.fixed)continue;
    const ids=slots[job.generation.sequence]??=[];
    if(!ids.includes(job.operationId))ids.push(job.operationId);
    slots[job.generation.sequence]=ids;
  }
  const versions=[...jobs].sort(compare);
  function version(job:State){
    for(const [n,ids] of Object.entries(slots))if(ids.length===1&&ids[0]===job.operationId)return Number(n);
    return undefined;
  }
  const latest=(eligible:State[])=>eligible.find(j=>eligible.every(other=>j===other||compare(j,other)>0));
  return {versions,slots,version,latest,compare};
}
