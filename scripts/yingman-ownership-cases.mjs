import assert from 'node:assert/strict';
import {access,readdir,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {canonicalSha256} from '../dist/storage/canonical.js';
import {seedOperation,save,seedPath} from '../dist/seedance/store.js';

export default async function ownershipCases(ctx){
  const {test,fixture,choose,say,child,row,done,attempts,calls,hash}=ctx;
  await test('receipt-prompt-cross-story-and-next-segment',3,async()=>{
    const a=await fixture(1,5,false,'-a'),b=await fixture(2,5,false,'-bc');
    await ctx.episode(a,'ep-16',['s01'],'旧故事',[a.assets]);
    await ctx.episode(b,'ep-16',['s01','s02','s03','s04'],'新故事',[[],[b.assets[1]],[b.assets[0]],[]]);
    await choose(a);await choose(b);
    const first=row(await say(a,'生成第16集第1段视频','generate'));
    const original=done(await say(a,'取回第16集第1段','collect')).output;
    const [firstOrder]=attempts();
    ctx.c.onPost=({fields})=>fields.prompt.includes('ep-16/s02')
      ? {accepted:false,body:{id:first.taskId,model:firstOrder.fields.model,prompt:firstOrder.fields.prompt}}
      : {};
    const batchStart=calls.length;
    const batch=await say(b,'生成第16集第二、三段视频','generate');
    const duringBatch=calls.slice(batchStart);
    const [second,third]=batch.segments;
    const job=await seedOperation(b.root,second.operationId);
    const exists=async path=>access(path).then(()=>true,error=>{if(error.code==='ENOENT')return false;throw error;});
    const receiptFile=await seedPath(b.root,'accepted/'+second.operationId+'.json');
    const wrongIndex=await seedPath(b.root,'tasks/'+canonicalSha256([job.credentialRef,first.taskId])+'.json');
    const onDisk={status:job.status,operationId:job.operationId,batchId:job.planId,generation:job.generation,
      issue:job.lastError,taskId:job.taskId??null,candidate:job.candidateTaskId??null,
      hasAccepted:await exists(receiptFile),hasWrongIndex:await exists(wrongIndex)};
    const collectStart=calls.length;
    const collected=await say(b,'取回第16集第2段','collect');
    const collectB=calls.slice(collectStart),misdelivered=row(collected).output;
    // Every Skill invocation starts a fresh CLI process, including both forms of ordinary resumption.
    const replayStart=calls.length;
    await say(b,ctx.more,'continue');
    await say(b,'生成第16集第二、三段视频','generate');
    const repeated=await say(b,'取回第16集第2段','collect');
    const replay=calls.slice(replayStart);
    const afterA=calls.length,cached=done(await say(a,'取回第16集第1段','collect')).output;
    const cachedRequests=calls.slice(afterA);
    ctx.c.byTask={[third.taskId]:{clip:'silent'}};
    const collectionC=calls.length;
    const resultC=row(await say(b,'取回第16集第3段','collect'));
    const outputs=await readdir(join(b.root,'outputs','ep-16'));
    const bFiles=outputs.filter(f=>f.startsWith('s02-')&&f.endsWith('.mp4'));
    const aHash=hash(await readFile(cached.absolutePath)),cHash=hash(await readFile(resultC.output.absolutePath));
    ctx.c.details={aRoot:a.root,bRoot:b.root,batchId:batch.batchId,
      a:{operationId:first.operationId,taskId:first.taskId,output:cached,confirmedSha256:aHash,repeatRequests:cachedRequests},
      b:{...onDisk,submission:second.submission,delivered:collected.delivered,collectCalls:collectB,
        repeatedDeliveries:repeated.delivered,replayCalls:replay,outputFiles:bFiles,output:misdelivered,
        fileSha256:misdelivered?hash(await readFile(misdelivered.absolutePath)):null},
      c:{operationId:third.operationId,taskId:third.taskId,submission:third.submission,output:resultC.output,
        confirmedSha256:cHash,collectCalls:calls.slice(collectionC)},batchCalls:duringBatch};

    const sent=attempts(),[aPost,bPost,cPost]=sent;
    assert.deepEqual(sent.map(o=>[o.root,o.segmentId,o.operationId,o.validTaskId]),[
      [a.root,'s01',first.operationId,first.taskId],[b.root,'s02',second.operationId,null],[b.root,'s03',third.operationId,third.taskId]]);
    assert.notEqual(aPost.fields.prompt,bPost.fields.prompt);
    assert.equal(bPost.http,200);assert.equal(bPost.returnedTaskId,first.taskId);
    assert.equal(duringBatch[0].response.prompt,aPost.fields.prompt);
    assert.deepEqual(aPost.files.map(f=>f.sha256),[a.assets[0].sha256]);
    assert.deepEqual(bPost.files.map(f=>f.sha256),[b.assets[1].sha256]);
    assert.notEqual(aPost.files[0].sha256,bPost.files[0].sha256);
    assert.deepEqual(duringBatch.map(c=>c.method),['POST','POST']);
    assert.ok(cPost.validTaskId);assert.equal(third.submission,'已受理');
    assert.equal(cHash,resultC.output.sha256);assert.equal(cHash,hash(ctx.clips.silent));
    assert.notEqual(cHash,aHash);
    assert.deepEqual(cachedRequests,[]);assert.equal(original.sha256,aHash);assert.equal(original.absolutePath,cached.absolutePath);
    assert.equal(second.submission,'受理待查');assert.equal(onDisk.status,'submit_unknown');
    assert.equal(onDisk.issue.code,'SUBMIT_UNKNOWN');assert.match(onDisk.issue.message,/提示词.*不符.*归属待核对/u);
    assert.ok(!onDisk.issue.message.includes(aPost.fields.prompt));assert.ok(!onDisk.issue.message.includes(bPost.fields.prompt));
    assert.equal(onDisk.taskId,null);assert.equal(onDisk.candidate,null);
    assert.equal(onDisk.hasAccepted,false);assert.equal(onDisk.hasWrongIndex,false);
    assert.equal(onDisk.batchId,batch.batchId);assert.ok(onDisk.generation.startedAt);
    assert.equal(onDisk.generation.sequence,bPost.sequence);assert.ok(onDisk.generation.sequence>0);
    assert.deepEqual(collectB,[]);assert.deepEqual(replay,[]);
    assert.equal(collected.delivered,0);assert.equal(repeated.delivered,0);assert.deepEqual(bFiles,[]);
  });
  const generate=f=>say(f,'生成第16集第1段','generate');
  const collect=f=>say(f,'取回第16集第1段','collect');
  const attach=(f,op,task)=>child(['attach-task','--root',f.root,'--operation',op,'--task',task,'--confirm-task-link']);
  await test('four-ownership-cross-story',2,async()=>{
    const a=await fixture(1,5,false,'-a'),b=await fixture(1,5,false,'-b');
    await choose(a);await choose(b);
    const first=row(await generate(a)),known=done(await collect(a));
    ctx.c.onPost=()=>({http:429,accepted:false,body:{error:{message:'本次请求未受理。上次任务供排查。',previous_task:{id:first.taskId,status:'completed'}}}});
    const second=row(await generate(b)),sent=attempts();
    assert.equal(sent[0].promptHash,sent[1].promptHash);assert.deepEqual(sent[0].files,sent[1].files);
    assert.equal(sent[0].validTaskId,first.taskId);assert.equal(sent[1].validTaskId,null);
    const mark=calls.length,result=await collect(b),observed=calls.slice(mark);
    ctx.c.details={original:first.taskId,aOperation:first.operationId,bOperation:second.operationId,previousTask:first.taskId,
      aHash:known.output.sha256,bDelivered:result.delivered,bRequests:observed,bSubmission:second.submission};
    assert.deepEqual(observed,[]);assert.equal(result.delivered,0);assert.equal(second.submission,'拒收');
    const old=await seedOperation(b.root,second.operationId);
    old.candidateTaskId=first.taskId;old.status='submit_unknown';old.lastError={code:'SUBMIT_UNKNOWN',message:'旧候选未核实'};await save(b.root,old);
    const before=calls.length,legacy=await collect(b);
    assert.equal(legacy.delivered,0);assert.deepEqual(calls.slice(before),[]);
    await assert.rejects(access(await seedPath(b.root,'accepted/'+second.operationId+'.json')),{code:'ENOENT'});
    assert.equal(done(await collect(a)).output.sha256,known.output.sha256);assert.equal(calls.length,before);
    Object.assign(ctx.c.details,{legacyCandidateRequests:[],acceptedReceiptForB:false,repeatARequests:[]});
  });
  await test('four-ownership-legacy-cache',1,async()=>{
    const f=await fixture(1);await choose(f);
    const own=row(await generate(f)),cached=done(await collect(f));
    const job=await seedOperation(f.root,own.operationId),file=await seedPath(f.root,'accepted/'+job.operationId+'.json');
    // Recreate the receipt fields written by the superseded automatic candidate lookup.
    const rec=JSON.parse(await readFile(file,'utf8'));
    const legacy={root:rec.root,identity:rec.identity,submittedAt:rec.submittedAt,observed:{status:'generated',rawStatus:'completed'}};
    await writeFile(file,JSON.stringify(legacy));job.candidateTaskId=own.taskId;await save(f.root,job);
    const mark=calls.length;
    // Only special1 may omit model. A max order with a model-less receipt must stay blocked.
    const mismatch=await collect(f);
    assert.equal(mismatch.delivered,0);assert.equal(mismatch.segments[0].issue.code,'SEED_STATE');
    assert.equal(calls.length,mark);
    await writeFile(file,JSON.stringify({...legacy,model:rec.model}));
    const held=await collect(f);
    assert.equal(held.delivered,0);assert.match(JSON.stringify(held),/归属待核对/u);assert.equal(calls.length,mark);
    assert.equal(hash(await readFile(cached.output.absolutePath)),cached.output.sha256);
    const exact=await child(['yingman','collect','--root',f.root,'--task',own.taskId]);
    assert.equal(exact.delivered,0);
    const legacyCli=await child(['resume','--root',f.root,'--operation',own.operationId,'--max-polls','1']);
    assert.ok(!legacyCli.segments?.some(r=>r.output));
    const partial={...job,status:'submitting'};
    delete partial.taskId;delete partial.submittedAt;delete partial.output;
    await save(f.root,partial);
    const during=await collect(f);assert.equal(during.delivered,0);assert.match(JSON.stringify(during),/归属待核对/u);
    assert.ok(!(await seedOperation(f.root,own.operationId)).taskId);
    assert.equal(calls.length,mark);await save(f.root,job);
    const different=await attach(f,own.operationId,'another_order');
    assert.match(JSON.stringify(different),/冲突/u);assert.equal(calls.length,mark);
    ctx.c.echo={prompt:'错误的提示词'};
    assert.ok(!(await attach(f,own.operationId,own.taskId)).taskId);
    assert.equal((await collect(f)).delivered,0);
    ctx.c.echo={};const verified=await attach(f,own.operationId,own.taskId);
    assert.equal(verified.taskId,own.taskId);
    const checks=calls.slice(mark);assert.deepEqual(checks.map(q=>q.path),Array(2).fill('/v1/videos/'+own.taskId));
    const again=done(await collect(f));assert.equal(again.output.absolutePath,cached.output.absolutePath);
    assert.equal(calls.length,mark+2);ctx.c.details={operationId:own.operationId,taskId:own.taskId,held,conflict:different,
      explicitConfirmationChecks:checks,cache:again.output,afterConfirmationRequests:[]};
  });
  await test('four-ownership-conflicting-success',1,async()=>{
    const f=await fixture();await choose(f);ctx.c.createEcho={accepted:false,error:{message:'本次未受理'}};
    const submitted=row(await generate(f));const mark=calls.length;
    assert.equal(submitted.submission,'受理待查');assert.ok(!submitted.taskId);
    assert.equal((await collect(f)).delivered,0);assert.equal(calls.length,mark);
    ctx.c.details={operationId:submitted.operationId,accepted:attempts()[0].validTaskId,submission:submitted.submission,collectRequests:[]};
  });
  for(const [name,body,expected] of [
    ['concurrency',{error:{code:'concurrency_limit_exceeded',message:'并发超限'}},'拒收'],
    ['rate',{error:{message:'请求过于频繁'}},'受理待查'],['opaque',{},'受理待查'],
    ['queued',{error:{code:'concurrency_limit_exceeded',message:'并发超限，本次已进入队列'}},'受理待查'],
  ]){
    await test('four-ownership-error-'+name,1,async()=>{
      const f=await fixture();await choose(f);
      ctx.c.onPost=()=>({http:429,accepted:name==='queued',body});
      const current=row(await generate(f));assert.equal(current.submission,expected);
      const mark=calls.length;assert.equal((await collect(f)).delivered,0);assert.equal(calls.length,mark);
      ctx.c.details={operationId:current.operationId,submission:current.submission,response:body,collectRequests:[]};
    });
  }
  for(const [name,echo,expected] of [
    ['id-only',()=>({}),'clean'],
    ['same-text',prompt=>({prompt}),'clean'],
    ['line-endings',prompt=>{const lf=prompt.replaceAll('\r\n','\n');return {prompt:lf===prompt?lf.replaceAll('\n','\r\n'):lf};},'clean'],
    ['nested-history',()=>({previous_task:{prompt:'另一段的参考图88。'}}),'clean'],
    ['null',()=>({prompt:null}),'accepted'],
    ['empty',()=>({prompt:''}),'accepted'],
    ['whitespace',()=>({prompt:' \t\r\n'}),'accepted'],
    ['nontext',()=>({prompt:{previous:'虚构的另一段'}}),'accepted'],
    ['other-metadata',prompt=>({prompt,seconds:19,size:'1280x720'}),'note'],
    ['different-padding',prompt=>({prompt:' '+prompt}),'unknown'],
    ['different-punctuation',prompt=>({prompt:prompt.replace('。','！')}),'unknown'],
    ['different-reference',prompt=>({prompt:prompt.replace('@图片1','@图片2')}),'unknown'],
    ['conflict-plus-malformed',()=>({prompt:'不属于本单的全文。',seconds:'无法解析的时长'}),'unknown'],
  ]){
    await test('receipt-prompt-'+name,1,async()=>{
      const f=await fixture(1);await choose(f);
      let reply;
      ctx.c.onPost=({fields,id})=>{
        reply={id,...echo(fields.prompt)};
        return {body:reply,accepted:true};
      };
      const start=calls.length,result=row(await generate(f)),job=await seedOperation(f.root,result.operationId);
      const sent=attempts()[0];
      ctx.c.details={receipt:reply,operationId:job.operationId,realTask:sent.validTaskId,submission:result.submission,
        issue:job.lastError,echoConflict:!!job.echoConflict,submissionRequests:calls.slice(start)};
      assert.deepEqual(calls.slice(start).map(r=>r.method),['POST']);
      assert.equal(reply.id,sent.validTaskId);
      if(name==='line-endings'||expected==='unknown')assert.notEqual(reply.prompt,sent.fields.prompt);
      if(expected==='unknown'){
        assert.equal(result.submission,'受理待查');assert.equal(job.status,'submit_unknown');
        assert.equal(job.lastError.code,'SUBMIT_UNKNOWN');assert.match(job.lastError.message,/提示词.*不符/u);
        assert.ok(!job.lastError.message.includes(reply.prompt));assert.ok(!job.taskId&&!job.candidateTaskId);
        await assert.rejects(access(await seedPath(f.root,'accepted/'+job.operationId+'.json')),{code:'ENOENT'});
      }else{
        assert.equal(result.submission,'已受理');assert.equal(result.taskId,sent.validTaskId);
        const saved=JSON.parse(await readFile(await seedPath(f.root,'accepted/'+job.operationId+'.json'),'utf8'));
        assert.equal(saved.identity.taskId,sent.validTaskId);
        if(expected==='clean')assert.ok(!job.echoConflict);
        if(expected==='note')assert.equal(job.echoConflict,true);
      }
    });
  }
  await test('receipt-prompt-confirm-correct-order',2,async()=>{
    const a=await fixture(1,5,false,'-a'),b=await fixture(1,5,false,'-b');
    await choose(a);await choose(b);
    await ctx.episode(b,'ep-16',['s01'],'正确原单',[b.assets]);
    const first=row(await generate(a)),old=attempts()[0];
    ctx.c.onPost=()=>({accepted:true,body:{id:first.taskId,prompt:old.fields.prompt}});
    const current=row(await generate(b)),own=attempts()[1].validTaskId;
    assert.ok(own&&first.taskId!==own);assert.notEqual(attempts()[1].promptHash,old.promptHash);
    const mark=calls.length;
    const held=await collect(b);
    assert.equal(held.delivered,0);assert.equal(calls.length,mark);
    const wrong=await attach(b,current.operationId,first.taskId);
    assert.ok(!wrong.taskId);
    ctx.c.byTask={[own]:{echo:{prompt:undefined},clip:'silent'}};
    const incomplete=await attach(b,current.operationId,own);
    assert.ok(!incomplete.taskId);
    assert.equal((await seedOperation(b.root,current.operationId)).status,'submit_unknown');
    ctx.c.byTask[own].echo={};
    const correct=await attach(b,current.operationId,own);
    assert.equal(correct.taskId,own);
    const out=done(await collect(b));
    assert.equal(out.taskId,own);assert.equal(out.operationId,current.operationId);
    assert.equal(hash(await readFile(out.output.absolutePath)),hash(ctx.clips.silent));
    const recovery=calls.slice(mark);
    assert.deepEqual(recovery.map(r=>[r.method,r.path]),[
      ['GET','/v1/videos/'+first.taskId],['GET','/v1/videos/'+own],
      ['GET','/v1/videos/'+own],['GET','/v1/videos/'+own+'/content'],
    ]);
    assert.equal(out.output.sha256,recovery.at(-1).sha256);
    ctx.c.details={operationId:current.operationId,wrongTask:first.taskId,correctTask:own,wrong,incomplete,correct,
      recovery,additionalCreates:recovery.filter(r=>r.method==='POST').length,output:out.output};
  });
}
