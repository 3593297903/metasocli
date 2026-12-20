// Offline assertions over real Skill/CLI child processes and their receiver ledger.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import * as fs from 'node:fs/promises';

export async function runOrders(t){
 const {fixture,low26,full25,send,launch,child,take,say,resume,read,write,count,events,test,episode}=t;
 const lines=[...fixture.lines,...['$ym2.5sd720p9:16','$ym2.5sd720p9:16:s','$nzt2.5gouzi720pi9:16(398)','$nzt-wan3-720p9:16(68)']
  .map((trigger,i)=>({trigger,entry:['ym2','ym2s','nzt2','nzt-wan3'][i]}))];
 const run=(name,cb)=>test('order-fix',name,cb);
 const rejected={status:400,data:{accepted:false,error:{message:'素材不合规，明确拒收，本次未受理'}}};
 const seed=(f,...p)=>join(f.root,'.metasocli','seedance',...p);
 const path=(f,id)=>seed(f,'operations',id+'.json');
 const job=(f,id)=>read(path(f,id));
 const args=(f,r)=>['video','run','--root',f.root,'--provider',r.provider,'--model',r.model,'--batch',r.batchId,
   '--expect-scope',r.scopeHash,'--confirm','--submit-only'];
 const retry=(f,r,id,unknown=true)=>[...args(f,r),'--retry-of',id,...unknown?['--accept-unknown-result']:[]];
 const edition=(f,id=randomUUID())=>say(f,low26.trigger+'再生成第1集第1段一版','generate',{authorizationId:id});
 const verify=(r,n,k)=>{
   assert.equal(r.accepted,n,JSON.stringify(r).slice(0,400));assert.equal(r.newlyAccepted,n);assert.equal(r.reused,k);
   assert.equal(r.submitted,n+k);assert.equal(r.counts['已受理'],n);assert.equal(r.counts['复用原单'],k);
   assert.equal(Object.values(r.counts).reduce((a,b)=>a+b,0),r.total);assert.equal(r.segments.length,r.total);
   for(const [key,num] of Object.entries(r.counts))assert.equal(r.segments.filter(s=>s.submission===key).length,num);
   for(const s of r.segments)assert.ok(s.status&&s.next);
 };
 const chain=async(f,ids)=>{
   assert.equal(count('create'),ids.length);
   const jobs=await Promise.all(ids.map(id=>job(f,id)));
   assert.deepEqual(events('create').map(r=>r.op),ids);
   assert.equal(new Set(events('create').map(r=>r.key)).size,ids.length);
   assert.equal(new Set(jobs.map(j=>j.requestHash)).size,1);
   for(const [i,j] of jobs.entries()){
     assert.equal(j.retryOf,ids[i-1]);assert.equal(j.successorId,ids[i+1]);
     if(i)assert.ok(j.retryProof);
   }
   return jobs;
 };
 await run('Z5-01-unknown-chain',async()=>{
   const f=await launch();t.cfg.replies=['drop','drop'];
   const a=await send(f),A=a.segments[0].operationId;verify(a,0,0);
   await child(f,retry(f,a,A,false));await resume(f);assert.equal(count('create'),1);
   t.cfg.phase='retry-A';const b=await child(f,retry(f,a,A));verify(b,0,0);const B=b.segments[0].operationId;
   assert.notEqual(A,B);assert.equal(count('create'),2);
   await child(f,retry(f,a,A));await child(f,retry(f,a,B,false));await send(f);await resume(f);await edition(f);
   assert.equal(count('create'),2);
   t.cfg.phase='retry-B';
   const next=await Promise.all([child(f,retry(f,a,B)),child(f,retry(f,a,B))]);
   assert.equal(next.reduce((n,r)=>n+(r.accepted??0),0),1);
   const C=events('create')[2].op;
   t.cfg.phase='replay';
   await child(f,retry(f,a,A));await child(f,retry(f,a,B));await send(f);await resume(f);
   const jobs=await chain(f,[A,B,C]);
   assert.deepEqual(jobs.map(j=>j.status),['submit_unknown','submit_unknown','queued']);
   assert.equal((await take(f)).segments.find(s=>s.output)?.operationId,C);
   await write('unknown-chain.json',jobs);
 });
 await run('Z5-02-rejected-retry-edition',async()=>{
   const f=await launch();t.cfg.replies=[rejected];
   const a=await send(f),A=a.segments[0].operationId;assert.equal(a.counts['拒收'],1);
   t.cfg.phase='retry';
   const b=await child(f,retry(f,a,A,false));verify(b,1,0);
   const B=b.segments[0].operationId;await chain(f,[A,B]);
   const original=(await take(f)).segments.find(s=>s.output);assert.equal(original.operationId,B);
   t.cfg.phase='another';const id=randomUUID();
   const both=await Promise.all([edition(f,id),edition(f,id)]);
   assert.equal(both.reduce((n,r)=>n+(r.accepted??0),0),1);
   const c=both.find(r=>r.accepted===1);assert.notEqual(c.batchId,a.batchId);
   const C=c.segments[0].operationId;
   t.cfg.phase='replay';verify(await edition(f,id),0,1);await child(f,retry(f,a,A,false));await resume(f);
   assert.equal(count('create'),3);assert.equal(new Set(events('create').map(r=>r.key)).size,3);
   t.cfg.clip='six'; // Give the new operation distinguishable media, including on replay.
   const all=await say(f,'都取回第1集第1段','collect');
   const got=all.segments.filter(s=>s.output);
   assert.deepEqual(got.map(r=>r.operationId),[B,C]);assert.ok(got[1].version>got[0].version);
   assert.notEqual(got[0].output.sha256,got[1].output.sha256);
   assert.deepEqual(got.map(r=>r.output.sha256),events('download').map(r=>r.sha256));
   for(const r of got){
     const only=await say(f,'取回第1集第1段第'+r.version+'版','collect');
     assert.equal(only.segments.find(s=>s.output)?.operationId,r.operationId);
     assert.equal(only.segments.find(s=>s.output)?.output.sha256,r.output.sha256);
   }
   assert.equal(count('download'),2);assert.equal(count('create'),3);
   await write('rejected-editions.json',{A,B,C,got});
 });
 const stop=['seedance/run','await save(root, job, true);','after'];
 for(const kind of ['unique','orphan','fork','loop','broken'])await run('Z5-03-'+kind,async()=>{
   const f=await launch();t.cfg.replies=['drop'];
   const a=await send(f),A=a.segments[0].operationId,cmd=retry(f,a,A);
   t.cfg.phase='interrupt';await child(f,cmd,{stop});
   const names=await fs.readdir(seed(f,'operations'));assert.equal(names.length,2);
   const B=names.find(n=>n!==A+'.json').slice(0,-5),b=await job(f,B),parent=await job(f,A);
   assert.equal(parent.successorId,undefined);assert.equal(b.retryOf,A);assert.ok(b.retryProof);
   assert.equal(count('create'),1);
   if(kind==='orphan')b.retryOf=randomUUID();
   if(kind==='fork'){const d=randomUUID();await fs.writeFile(path(f,d),JSON.stringify({...b,operationId:d}));}
   if(kind==='loop')b.successorId=A;
   if(kind==='broken')b.retryProof='0'.repeat(64);
   if(kind!=='unique')await fs.writeFile(path(f,B),JSON.stringify(b));
   t.cfg.phase='concurrent';await Promise.all([child(f,cmd,{offset:600000}),child(f,cmd,{offset:600000})]);
   t.cfg.phase='replay';await child(f,cmd,{offset:600000});await resume(f,{offset:600000});
   assert.equal(count('create'),kind==='unique'?2:1);
   if(kind==='unique')await chain(f,[A,B]);
   else assert.equal((await job(f,A)).successorId,undefined);
 });
 await run('Z5-04-authorization',async()=>{
   const f=await launch([{},{}]);t.cfg.replies=['drop','drop'];
   const a=await send(f),[A,B]=a.segments.map(s=>s.operationId);assert.equal(count('create'),2);
   t.cfg.phase='invalid';
   const cmd=retry(f,a,A);
   await child(f,cmd,{owner:'B'});await child(f,cmd.map(x=>x===a.model?full25.model:x));
   await child(f,cmd.map(x=>x===a.scopeHash?'0'.repeat(64):x));
   await edition(f);await send(f,full25,'第1集第1段');await child(f,retry(f,a,B,false));
   await episode(f,1,[{prompt:'新内容'.repeat(50)},{}],true);
   await child(f,cmd);await edition(f);await resume(f);
   assert.equal(count('create'),2);
   for(const op of [A,B]){const j=await job(f,op);assert.equal(j.status,'submit_unknown');assert.equal(j.successorId,undefined);}
 });
 for(const line of lines){
   const reply=(...list)=>{t.cfg[line.entry.startsWith('zy')?'replies':'legacyReplies']=list;};
   await run('S5-01-'+line.entry,async()=>{
     const f=await launch([{},{},{}]);
     const original=await send(f,line,'第1集第1至2段');verify(original,2,0);
     t.cfg.queries=[{status:'failed',error:'审核不通过'},{status:'cancelled',error:{message:'平台取消'}}];
     const got=await take(f,'第1集第1至2段');
     assert.deepEqual(got.segments.map(s=>s.status),['failed','cancelled']);
     const deliveryRoot=join(t.work,'pointer-'+line.entry);await fs.mkdir(deliveryRoot);
     for(const [phase,n,k] of [['append',1,2],['repeat',0,3]]){
       t.cfg.phase=phase;
       const r=await say(f,line.trigger+'生成第1集','generate',{deliveryRoot});
       verify(r,n,k);assert.equal(events('create',phase).length,n);assert.equal(r.verifiedOutputs,0);
       assert.equal(r.reusedStatuses.failed,1);assert.equal(r.reusedStatuses.cancelled,1);
       assert.deepEqual(r.segments.slice(0,2).map(s=>s.issue),got.segments.map(s=>s.issue));
       assert.deepEqual(r.segments.slice(0,2).map(s=>s.operationId),original.segments.map(s=>s.operationId));
       assert.match(r.segments[0].next,/失败/);assert.match(r.segments[1].next,/取消/);
       const p=await read(join(deliveryRoot,r.provider+'-'+r.batchId+'.json'));
       assert.equal(p.accepted,n);assert.equal(p.reused,k);
       assert.deepEqual(p.segments.map(s=>s.submission),r.segments.map(s=>s.submission));
       await write(line.entry+'-'+phase+'-pointer.json',p);
     }
     assert.equal(count('create'),3);assert.equal(count('query'),2);assert.equal(count('download'),0);
   });
   await run('S5-02-'+line.entry,async()=>{
     const f=await launch([{},{},{},{},{images:1},{},{},{}]);
     reply(null,null,rejected,'drop');
     const initial=await send(f,line,'第1集第1至4段');verify(initial,2,0);
     assert.equal(initial.counts['拒收'],1);assert.equal(initial.counts['受理待查'],1);
     assert.equal((await take(f,'第1集第1段')).delivered,1);
     const asset=join(f.root,f.segments.get('ep-1/s05').assets[0].path);
     await fs.rename(asset,asset+'.absent');
     reply(null,{status:401,data:{accepted:false,error:{message:'账号不可用，请求未受理'}}});
     t.cfg.phase='mixed';const r=await send(f,line);verify(r,1,2);
     assert.equal(r.verifiedOutputs,1);assert.equal(r.reusedStatuses.downloaded,1);
     assert.deepEqual(r.segments.map(s=>s.submission),['复用原单','复用原单','历史拒收','受理待查','预检跳过','已受理','拒收','未提交']);
     assert.equal(count('create'),6);assert.equal(count('download'),1);
   });
   await run('S5-03-cooldown-'+line.entry,async()=>{
     const f=await launch([{},{},{}]);
     reply(null,{status:429,data:{error:{message:'account rate limit'}},headers:{'Retry-After':'1800'}});
     const first=await send(f,line);verify(first,1,0);
     assert.equal(first.counts['受理待查'],1);assert.equal(first.counts['未提交'],1);
     assert.equal(count('create'),2);
     const cmd=[...args(f,first),'--continue-submission'];
     t.cfg.phase='cooldown';
     const cooling=await child(f,[...cmd,'--capacity-wait-ms','0']);
     verify(cooling,0,1);assert.equal(count('create'),2);
     t.cfg.phase='after-cooldown';
     const after=await child(f,cmd,{offset:2000000});
     verify(after,1,1);assert.equal(count('create'),3);
     assert.equal(after.segments[1].operationId,first.segments[1].operationId);
     assert.equal(after.segments[2].submission,'已受理');
     assert.equal(count('query')+count('download'),0);
   });
   await run('S5-03-'+line.entry,async()=>{
     const f=await launch([{},{}]);
     const r=await say(f,line.trigger+'预览第1集','prepare');
     await send(f,line,'第1集',{stop:['seedance/store','await writeJson(link, job.operationId);','before']});
     assert.equal(count('create'),1);
     const names=await fs.readdir(seed(f,'accepted'));assert.equal(names.length,1);
     const original=await read(seed(f,'accepted',names[0]));
     const cmd=[...args(f,r),'--continue-submission'];
     t.cfg.phase='recover';
     const results=await Promise.all([child(f,cmd,{offset:600000}),child(f,cmd,{offset:600000})]);
     assert.equal(results.reduce((n,o)=>n+(o.accepted??0),0),1);
     assert.equal(count('create'),2);
     t.cfg.phase='replay';
     const again=await child(f,cmd,{offset:600000});verify(again,0,2);
     assert.equal(again.segments[0].taskId,original.identity.taskId);
     assert.equal(count('create'),2);assert.equal(count('query')+count('download'),0);
   });
 }
 await run('R-04-eight-lines',async()=>{
   const f=await launch(lines.map(()=>({})));
   const calls=[];
   for(const [index,line] of lines.entries()){
     const r=await send(f,line,'第1集第'+(index+1)+'段');
     verify(r,1,0);calls.push(r.segments[0]);
   }
   assert.equal(count('create'),8);
   const wanted=calls.map(s=>[s.provider,s.model,s.operationId,s.taskId]);
   assert.equal(new Set(calls.map(s=>s.model)).size,8);
   t.cfg.phase='collect';
   const out=await take(f);assert.equal(out.delivered,8);assert.equal(out.reused,8);
   assert.deepEqual(out.segments.map(s=>[s.provider,s.model,s.operationId,s.taskId]),wanted);
   assert.equal(new Set(out.segments.map(s=>s.output.absolutePath)).size,8);
   const before=t.rows.length;
   t.cfg.phase='repeat';const repeat=await take(f);
   assert.equal(t.rows.length,before);assert.equal(count('create'),8);
   assert.deepEqual(repeat.segments.map(s=>s.output.sha256),out.segments.map(s=>s.output.sha256));
   assert.equal(count('download'),8);
   t.cfg.phase='damage';
   const prior=out.segments[0];
   await fs.writeFile(prior.output.absolutePath,Buffer.from('damaged mock output'));
   const check=await send(f,lines[0],'第1集第1段');
   verify(check,0,1);assert.equal(check.verifiedOutputs,0);assert.ok(check.segments[0].issue);
   assert.equal(count('create'),8);assert.equal(events('put','damage').length,0);
 });
 await run('Z2-01-fork-paused',async()=>{
   const f=await launch([{},{}]);
   t.cfg.replies=[receipt=>({data:{...receipt,cost_points:500}})];
   const first=await send(f);verify(first,1,0);assert.equal(first.costPause.actual,500);
   const before=await fs.readdir(seed(f,'authorizations'));
   t.cfg.phase='bypass';
   const fork=await say(f,low26.trigger+'再生成第1集一版','generate',{authorizationId:randomUUID()});
   assert.match(JSON.stringify(fork),/ZY_COST_PAUSED/);
   assert.deepEqual(await fs.readdir(seed(f,'authorizations')),before);
   await resume(f);assert.equal(count('create'),1);
 });
 await run('Z5-04-unrelated',async()=>{
   const f=await launch();t.cfg.replies=[null,'drop'];
   const first=await send(f);verify(first,1,0);
   const other=await edition(f);assert.equal(other.counts['受理待查'],1);assert.equal(count('create'),2);
   t.cfg.phase='recover';
   t.cfg.queries=[{status:'failed',error:'审核不通过'}];
   const a=first.segments[0].operationId;
   const out=await child(f,['seedance','collect','--root',f.root,'--operation',a]);
   assert.equal(out.segments[0].status,'failed');
   await child(f,retry(f,first,a,false));await resume(f);await edition(f);
   assert.equal(count('create'),2);
   assert.equal((await job(f,other.segments[0].operationId)).status,'submit_unknown');
 });
}
