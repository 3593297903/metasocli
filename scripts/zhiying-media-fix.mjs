// Additional loopback cases for the existing zhiying-smoke.mjs receiver. All controls
// are injected at the receiver or by killing the test child at a compiled checkpoint.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { mkdir, writeFile, unlink, readdir } from 'node:fs/promises';
import { canonicalSha256 } from '../dist/storage/canonical.js';
import { pathIdentity } from '../dist/storage/paths.js';

const X='file_'+'X'.repeat(24);
const over=reply=>({data:{...reply,cost_points:500}});
const seed=(f,...parts)=>join(f.root,'.metasocli','seedance',...parts);
const one='第1集第1段',two='第1集第2段';
const pinned=(f,line,p)=>['video','run','--root',f.root,'--provider','zhiying','--model',line.model,
  '--batch',p.batchId,'--expect-scope',p.scopeHash,'--submit-only','--confirm','--continue-submission'];
const continueAfter=(f,line,p,id)=>[...pinned(f,line,p),'--review-cost',p.costPause.hash,'--authorization-id',id];
const verifyPause=(pause,line,task,phase='create')=>{
  assert.match(pause.hash,/^[a-f0-9]{64}$/u);
  assert.equal(pause.operationId,task.op);
  assert.equal(pause.taskId,task.id);
  assert.equal(pause.phase,phase);
  assert.equal(pause.limit,line.points720p);
  assert.equal(pause.quoted,line.points720p);
  assert.equal(pause.actual,500);
  assert.equal(pause.difference,500-line.points720p);
};

export async function runMediaFix(h){
  const {test,story,episode,material,choose,send,child,read,events,tally,take,fixture,launch,afterReceipt,write,say}=h;
  const cases=[],check=(name,run)=>test('media-fix',name,async()=>{
    await run();
    const rows=events(),phases=Object.fromEntries([...new Set(rows.map(r=>r.phase))].map(p=>[p,tally(p)]));
    const creates=events('create').map(r=>({phase:r.phase,source:r.source,model:r.fields.model,id:r.id,
      key:r.key,operation:r.op,batch:r.batch,cost:r.reply.cost_points??r.reply.cost??null,assets:r.assets}));
    cases.push({name,passed:true,phases,creates});
    await write('media-fix.json',cases);
  });
  const phase=name=>{h.cfg.phase=name;};
  const total=(...expected)=>assert.deepEqual(['put','create','query','download'].map(k=>events(k).length),expected);
  const operation=(f,id)=>read(seed(f,'operations',id+'.json'));
  const source=p=>events('create',p).map(row=>row.source);
  const noNew=p=>{
    for(const k of ['prepare','put','complete','create'])assert.equal(events(k,p).length,0,p+' '+k);
  };
  for(const [i,line] of fixture.lines.entries()){
    await check('Z1-01-02-03-'+line.entry,async()=>{
      const f=await story(),a=await material(f),b=await material(f),c=await material(f);
      await episode(f,1,[[a,b],[a],[b],[c],[a],[b]].map(assets=>({assets})));
      await choose(f);
      h.cfg.conflict=new Set([a.sha256,b.sha256]);
      phase('blocked');
      const first=await send(f,line,'第1集第1至4段视频');
      assert.deepEqual([first.accepted,first.counts.未提交],[1,3]);
      assert.deepEqual(source('blocked'),['S004']);
      assert.equal(tally('blocked').put,3);
      const blocked=events('complete','blocked').filter(row=>row.returnedId===X);
      assert.deepEqual(new Set(blocked.map(r=>events('put').find(t=>r.id===t.id).sha256)),new Set([a.sha256,b.sha256]));
      for(const segment of first.segments.slice(0,3)){
        assert.equal(segment.issue.code,'ZY_UPLOAD');
        assert.ok(!segment.version&&!segment.taskId);
      }
      for(const [label,route,ordinal] of [['repeat-X',line,5],['switch-X',fixture.lines[(i+1)%4],6]]){
        phase(label);
        const other=await send(f,route,'第1集第'+ordinal+'段视频');
        assert.notEqual(other.batchId,first.batchId);
        assert.equal(other.accepted,0);
        assert.equal(other.segments[0].issue.code,'ZY_UPLOAD');
        assert.deepEqual(events('complete',label).map(r=>r.returnedId),[X]);
        assert.equal(tally(label).put,1);
        assert.equal(tally(label).create,0);
      }
      phase('restored');
      delete h.cfg.conflict;
      const args=pinned(f,line,first),done=await child(f,args);
      assert.deepEqual([done.batchId,done.accepted,done.reused],[first.batchId,3,1]);
      assert.deepEqual(source('restored'),['S001','S002','S003']);
      assert.deepEqual(events('put','restored').map(p=>p.sha256).sort(),[a.sha256,b.sha256].sort());
      assert.ok(events('create').every(r=>r.assets.every(a=>a.id!==X)));
      assert.ok(events('create').every(r=>r.sequence===1));
      phase('replay');
      await child(f,args);
      noNew('replay');
    });

    await check('Z1-04-'+line.entry,async()=>{
      const f=await story(),a=await material(f),b=await material(f);
      await episode(f,1,[[a],[b],[a],[b]].map(assets=>({assets})));await choose(f);
      h.cfg.conflict=new Set([a.sha256,b.sha256]);
      phase('first');
      const first=await send(f,line,one);
      assert.equal(first.accepted,1);
      phase('same');
      assert.equal((await send(f,line,'第1集第3段')).accepted,1);
      assert.deepEqual(events('complete').map(r=>r.returnedId),[X,X]);
      assert.deepEqual(events('create').map(r=>r.assets[0].sha256),[a.sha256,a.sha256]);
      phase('conflict');
      assert.equal((await send(f,line,two)).accepted,0);
      assert.equal(tally('conflict').put,1);
      assert.equal(tally('conflict').create,0);
      phase('warn');
      const prev=await send(f,line,one);
      assert.equal(prev.segments[0].operationId,first.segments[0].operationId);
      assert.match(prev.segments[0].notes.join(' '),/冲突/u);
      assert.equal((await take(f,one)).delivered,1);
      assert.deepEqual(events('query').map(r=>r.id),[first.segments[0].taskId]);
      noNew('warn');
      phase('account-B');
      assert.equal((await send(f,line,'第1集第4段',{owner:'B'})).accepted,1);
      assert.equal(events('create').at(-1).owner,'B');
      phase('other-story');
      const g=await launch([{images:1}],'other');
      assert.equal((await send(g,line,one)).accepted,1);
      assert.deepEqual(events('create').map(r=>r.assets[0].id),[X,X,X,X]);
      total(5,4,1,1);
    });

    await check('Z1-05-mixed-'+line.entry,async()=>{
      const f=await story(),image=await material(f),audio=await material(f,'audio');
      const assets=[audio,image];
      if(line.maxReferences.videos)assets.push(await material(f,'video'));
      await episode(f,1,[{assets}]);await choose(f);
      phase('mixed-conflict');h.cfg.delayFirst=true;h.cfg.conflict=true;
      const first=await send(f,line);
      assert.equal(first.accepted,0);
      assert.equal(first.segments[0].issue.code,'ZY_UPLOAD');
      const complete=events('complete');
      assert.deepEqual(new Set(complete.map(r=>r.returnedId)),new Set([X]));
      assert.deepEqual(new Set(events('put').map(r=>r.sha256)),new Set(assets.map(a=>a.sha256)));
      assert.ok(events('put')[0].returned>events('put')[1].returned);
      phase('fresh-ids');h.cfg.conflict=false;
      const result=await child(f,pinned(f,line,first));
      assert.equal(result.accepted,1);
      const sent=events('create')[0];
      assert.ok(sent.assets.every(item=>item.id!==X));
      assert.deepEqual(sent.assets.map(item=>item.sha256),[image.sha256,audio.sha256,...assets.slice(2).map(a=>a.sha256)]);
      total(2*assets.length,1,0,0);
    });
    await check('Z2-01-04-'+line.entry,async()=>{
      const f=await launch([{images:1},{images:1}]);
      h.cfg.replies=[over];h.cfg.usage={balance:500};
      phase('pause');
      const first=await send(f,line);
      const task=events('create')[0];
      assert.deepEqual([first.accepted,first.counts.未提交],[1,1]);total(1,1,0,0);
      assert.equal(first.segments[0].originalCost,500);assert.equal(first.segments[0].taskId,task.id);
      assert.equal(first.segments[0].quoted,line.points720p);
      assert.equal(first.segments[1].issue.code,'ZY_COST_PAUSED');
      assert.equal((await read(seed(f,'accepted',task.op+'.json'))).acceptedCost,500);
      verifyPause(first.costPause,line,task);
      phase('blocked');
      await send(f,line);await child(f,pinned(f,line,first));
      const grant=randomUUID(),args=continueAfter(f,line,first,grant);
      const wrong=args.map(s=>s===first.costPause.hash?'e'.repeat(64):s);
      await child(f,wrong);
      noNew('blocked');
      phase('authorized');
      const resumed=await child(f,args);
      assert.deepEqual([resumed.accepted,resumed.reused],[1,1]);
      assert.deepEqual(source('authorized'),['S002']);
      assert.equal(tally('authorized').put,1);
      phase('review-replay');
      await child(f,args);noNew('review-replay');
      total(2,2,0,0);
    });
    await check('Z2-04-prices-'+line.entry,async()=>{
      const f=await launch([{}, {}, {}]);
      h.cfg.replies=[null,r=>({data:{...r,cost_points:undefined}}),r=>({data:{...r,cost_points:line.points720p-10}})];
      phase('prices');
      const result=await send(f,line);
      assert.equal(result.accepted,3);
      assert.deepEqual(result.segments.map(r=>r.originalCost),[line.points720p,null,line.points720p-10]);
      assert.equal(result.segments[1].costPending,true);
      assert.ok(!result.costPause);
      total(0,3,0,0);
    });

    for(const [checkpoint,file,statement,side] of [
      ['receipt','seedance/store','await writeJson(link, job.operationId);','before'],
      ['indexed','seedance/store','await writeJson(link, job.operationId);','after'],
      ['pre-ledger','zhiying/cost','await writeJson(path, ledger);','before'],
      ['post-ledger','zhiying/cost','await writeJson(path, ledger);','after']
    ])await check('Z2-02-'+checkpoint+'-'+line.entry,async()=>{
      const f=await launch([{}, {images:1}]);
      h.cfg.replies=[over];phase('interrupt');
      await send(f,line,'第1集',{stop:[file,statement,side]});
      total(0,1,0,0);
      const task=events('create')[0];
      const receipt=await read(seed(f,'accepted',task.op+'.json'));
      assert.equal(receipt.acceptedCost,500);assert.equal(receipt.identity.taskId,task.id);
      const plan=await read(seed(f,'plans',task.batch+'.json'));
      const args=pinned(f,line,plan);
      phase('parallel');
      const pair=await Promise.all([child(f,args),child(f,args)]);
      assert.ok(pair.some(r=>r.costPause));
      for(const output of pair.filter(r=>r.costPause))verifyPause(output.costPause,line,task);
      phase('replay');
      const result=await send(f,line);verifyPause(result.costPause,line,task);
      assert.equal(result.segments[0].taskId,task.id);
      assert.equal(result.accepted,0);
      assert.equal(result.counts.未提交,1);
      phase('collect');
      assert.equal((await take(f,one)).delivered,1);
      total(0,1,1,1);
      for(const p of ['parallel','replay','collect'])noNew(p);
      assert.equal(events('query')[0].id,task.id);
    });

    await check('Z2-03-'+line.entry,async()=>{
      const f=await launch([{}, {images:1}]);
      phase('interrupt');await send(f,line,'第1集',{stop:afterReceipt});total(0,1,0,0);
      const task=events('create')[0],plan=await read(seed(f,'plans',task.batch+'.json'));
      const args=pinned(f,line,plan);
      h.cfg.queries=[{status:'processing',cost_points:500},{cost_points:line.points720p-10,refunded:true}];
      phase('query-over');
      await take(f,one);
      const result=await child(f,args);
      verifyPause(result.costPause,line,task,'query');
      assert.equal(result.segments[0].latestCost,500);
      assert.equal(result.segments[0].originalCost,line.points720p);
      phase('query-lower');
      assert.equal((await take(f,one)).delivered,1);
      const checked=await child(f,args);
      assert.equal(checked.costPause.hash,result.costPause.hash);
      assert.equal(checked.segments[0].originalCost,line.points720p);
      assert.equal(checked.segments[0].latestCost,line.points720p-10);
      assert.equal(checked.segments[0].refunded,true);
      total(0,1,2,1);
      for(const p of ['query-over','query-lower'])noNew(p);
    });

    await check('Z2-05-'+line.entry,async()=>{
      const f=await launch([{images:1},{images:1}]);
      if(line===h.low25){
        phase('balance-499');h.cfg.usage={balance:499};
        const denied=await send(f,line,one);
        assert.equal(denied.accepted,0);
        assert.match(JSON.stringify(denied),/ZY_BALANCE/u);
        noNew('balance-499');
      }
      phase('balance-500');
      h.cfg.usage={balance:500};
      const accepted=await send(f,line,one);
      assert.equal(accepted.accepted,1);assert.equal(accepted.segments[0].quoted,line.points720p);
      for(const issue of ['maintenance','missing','price']){
        phase(issue);
        h.cfg.catalog=data=>data.flatMap(row=>{
          if(row.id!==line.model)return [row];
          if(issue==='missing')return [];
          if(issue==='maintenance'){row.status='maintenance';row.available=false;}
          if(issue==='price')row.resolutions['720p'].points_per_generation++;
          return [row];
        });
        const denied=await send(f,line,two);
        assert.equal(denied.accepted,0);
        assert.match(JSON.stringify(denied),/ZY_(?:MODEL|PRICE)/u);
        assert.equal(tally(issue).models,1);noNew(issue);
      }
      phase('collect');
      assert.equal((await take(f,one)).delivered,1);
      assert.equal(tally('collect').models,0);total(1,1,1,1);
    });
  }
  // Issue a real synthetic complete receipt, then stop before the durable dispatch.
  // Damage only the synthetic story's index and require a new, unambiguous ID.
  for(const problem of ['missing','damaged'])await check('Z1-05-'+problem,async()=>{
    const f=await launch([{images:1}]);
    h.cfg.conflict=true;phase('freeze-interrupted');
    await send(f,h.low26,'第1集',{stop:['zhiying/media','await freeze();','before']});
    total(1,0,0,0);
    const ops=await readdir(seed(f,'operations'));
    const job=await read(seed(f,'operations',ops.find(name=>name.endsWith('.json'))));
    assert.equal(job.status,'prepared');assert.ok(!job.dispatch&&!job.generation);
    const owner=canonicalSha256({provider:'zhiying',root:pathIdentity(f.root),credentialRef:job.credentialRef,projectId:job.projectId});
    const path=seed(f,'zhiying','media-ids',canonicalSha256({owner,id:X}),'binding.json');
    const {checksum,...claim}=await read(path);
    assert.equal(checksum,canonicalSha256(claim));
    if(problem==='damaged')await writeFile(path,'{');
    else await unlink(path);
    const plan=await read(seed(f,'plans',job.planId+'.json')),args=pinned(f,h.low26,plan);
    phase('broken');
    const refused=await child(f,args);
    assert.equal(refused.segments[0].issue.code,'ZY_UPLOAD');
    assert.equal(refused.accepted,0);total(2,0,0,0);
    phase('restored');h.cfg.conflict=false;
    const ok=await child(f,args);
    assert.equal(ok.accepted,1);assert.equal(ok.segments[0].operationId,job.operationId);
    total(3,1,0,0);
    assert.notEqual(events('create')[0].assets[0].id,X);
  });

  await check('Z1-05-interrupted-reverse',async()=>{
    const f=await launch([{images:1},{images:1}]);
    h.cfg.conflict=true;phase('accepted');
    const a=await send(f,h.full25,one);
    assert.equal(a.accepted,1);
    phase('interrupted');
    const point="await writeJson(path + '/binding.json', record);";
    await send(f,h.full25,two,{stop:['zhiying/media',point,'before']});
    total(2,1,0,0);
    phase('restart');
    const block=await send(f,h.full25,two);
    assert.equal(block.accepted,0);assert.equal(block.segments[0].issue.code,'ZY_UPLOAD');
    phase('collect');
    assert.equal((await take(f,one)).delivered,1);
    total(3,1,1,1);noNew('collect');
    assert.equal(events('query')[0].id,a.segments[0].taskId);
  });

  await check('Z1-05-legacy',async()=>{
    h.cfg.conflict=true;
    const line=h.full25;
    phase('known');
    const firstStory=await launch([{images:1}],'control');
    const first=await send(firstStory,line);
    const job=await operation(firstStory,first.segments[0].operationId);
    const credentialRef=job.credentialRef;
    const known=events('put')[0];
    const identity=canonicalSha256({kind:'image',sha256:known.sha256,mime:'image/png',size:known.bytes});
    // Verify the original binding before deliberately replacing X at the receiver.
    for(const conflicted of [false,true]){
      const label=conflicted?'legacy-negative':'legacy-positive';
      phase(label);
      const f=await launch([{images:1},{images:1}],label);
      const plan=await say(f,line.trigger+' 预览'+one,'prepare');
      const batch=plan.batchId,scope=canonicalSha256({root:f.root,provider:'zhiying',batch,credentialRef,model:line.model});
      const catalog={scope,files:{[identity]:X},conflicts:conflicted?[X]:[]};
      await mkdir(seed(f,'zhiying','uploads'),{recursive:true});
      await mkdir(seed(f,'accounts'),{recursive:true});
      const path=seed(f,'zhiying','uploads',scope+'.json');
      await writeFile(path,JSON.stringify({...catalog,checksum:canonicalSha256(catalog)}));
      await writeFile(seed(f,'accounts',batch+'.json'),JSON.stringify({provider:'zhiying',credentialRef,scopeHash:plan.scopeHash}));
      const result=await send(f,conflicted?h.low26:line,conflicted?two:one);
      assert.equal(result.accepted,conflicted?0:1);
      assert.equal(tally(label).put,conflicted?1:0);
      assert.equal(tally(label).create,conflicted?0:1);
      if(conflicted)assert.equal(result.segments[0].issue.code,'ZY_UPLOAD');
      else assert.equal(events('create',label)[0].assets[0].id,X);
      assert.deepEqual((await read(path)).conflicts,catalog.conflicts);
    }
  });

  for(const [entry,trigger,cost] of [
    ['nzt2','$nzt2.5gouzi720pi9:16(398)',500],['nzt-wan3','$nzt-wan3-720p9:16(68)',500],
    ['ym2','$ym2.5sd720p9:16',null],['ym2s','$ym2.5sd720p9:16:s',null]
  ])await check('Z2-06-'+entry,async()=>{
    const f=await launch([{},{}]);h.cfg.legacyCost=cost;
    phase('other-platform');
    const result=await send(f,{trigger});
    assert.equal(result.accepted,2);
    assert.ok(!result.costPause);
    assert.deepEqual(result.segments.map(r=>r.cost??null),[cost,cost]);
    assert.deepEqual(events('create').map(r=>r.reply.cost??null),[cost,cost]);
    total(0,2,0,0);
  });
}
