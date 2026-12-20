import { join } from 'node:path';
import { z } from 'zod';
import { parse } from '../contracts/story.js';
import { runtimeDirectory } from '../jobs/coordinator.js';
import { readJson,writeJson } from '../storage/io.js';
import { exists,safePath,samePath } from '../storage/paths.js';
import { liveProjectLease, waitLease } from '../storage/locking.js';
import { seedOperation } from './store.js';

const Slots=z.array(z.object({operation:z.uuid(),root:z.string(),untilTerminal:z.literal(true).optional()}).strict());
type Slot = z.infer<typeof Slots>[number];
async function stillHeld(slot:Slot) {
  try {
    const job=await seedOperation(slot.root,slot.operation);
    if(!job)return false;
    if(slot.untilTerminal||job.status==='prepared'||job.status==='submitting')
      return !!await liveProjectLease(slot.root,'.metasocli/seedance/locks/'+job.requestHash+'.lock');
    return (job.status==='queued'||job.status==='running') && !job.lastError;
  }catch{return false;} // An unavailable story releases the local reservation under the existing policy.
}
const accountDirectory=(runtime:string|undefined,credentialRef:string,provider:string)=>
  join(runtimeDirectory(runtime),provider,parse(z.string().regex(/^[a-f0-9]{64}$/u),credentialRef));
async function cooldown(dir:string){
  const file=await safePath(join(dir,'cooldown.json'));
  return await exists(file)?parse(z.number().int().nonnegative(),await readJson(file)):0;
}
export async function coolYingmanAccount(runtime:string|undefined,credentialRef:string,until:number,provider='yingman'){
  const dir=accountDirectory(runtime,credentialRef,provider),lock=await waitLease(await safePath(join(dir,'slots.lock')));
  try{await writeJson(await safePath(join(dir,'cooldown.json')),Math.max(until,await cooldown(dir)));}
  finally{await lock.release();}
}

// Use the existing slot format so a live older sender is visible to the new scheduler.
// Only its live request lease protects a POST. A remote queue or a dead PID needs no poll.
export async function claimYingmanPost(root:string,runtime:string|undefined,operation:string,credentialRef:string,provider='yingman'){
  const dir=accountDirectory(runtime,credentialRef,provider),file=await safePath(join(dir,'slots.json'));
  const lock=await waitLease(await safePath(join(dir,'slots.lock')));
  try{
    const retryAt=await cooldown(dir);
    if(retryAt>Date.now())return {claimed:false,retryAt};
    const slots=await exists(file)?parse(Slots,await readJson(file)):[];
    const keep:Slot[]=[];
    for(const slot of slots){
      if(samePath(slot.root,root)&&slot.operation===operation)continue;
      const job=await seedOperation(slot.root,slot.operation);
      if(!job)continue;
      if((slot.untilTerminal||job.status==='prepared'||job.status==='submitting')&&
         await liveProjectLease(slot.root,'.metasocli/seedance/locks/'+job.requestHash+'.lock'))return {claimed:false};
      if(!slot.untilTerminal&&await stillHeld(slot))keep.push(slot);
    }
    keep.push({root,operation,untilTerminal:true});
    await lock.assertOwned();await writeJson(file,keep);
    return {claimed:true};
  }finally{await lock.release();}
}
/** One local installation pool across stories and resolutions, independent of the remote task record. */
export async function capacity(root:string,runtime:string|undefined,operation:string,limit:number,action:'claim'|'restore'|'release'){
  const job=await seedOperation(root,operation);
  if((job?.provider==='yingman'||job?.provider==='nzt'||job?.provider==='zhiying') && !job.credentialRef) return false;
  const dir=join(runtimeDirectory(runtime),(job?.provider==='yingman'||job?.provider==='nzt'||job?.provider==='zhiying')?job.provider+'/'+job.credentialRef:'seedance'),file=await safePath(join(dir,'slots.json'));
  const lock=await waitLease(await safePath(join(dir,'slots.lock')));
  try{
    if(action==='claim'&&(job?.provider==='yingman'||job?.provider==='nzt'||job?.provider==='zhiying')&&await cooldown(dir)>Date.now())return false;
    let slots=await exists(file)?parse(Slots,await readJson(file)):[];
    const mine=slots.findIndex(s=>samePath(s.root,root)&&s.operation===operation);
    if(action!=='release'){
      if(mine>=0)return true;
      if(action==='claim'&&slots.length>=limit){
        const held=await Promise.all(slots.map(stillHeld));
        const remaining=slots.filter((_,i)=>held[i]);
        if(remaining.length!==slots.length)await writeJson(file,remaining);
        slots=remaining;
        if(slots.length>=limit)return false;
      }
      slots.push({operation,root});
    }else{
      if(mine<0)return true;
      slots.splice(mine,1);
    }
    await lock.assertOwned();await writeJson(file,slots);return true;
  }finally{await lock.release();}
}
