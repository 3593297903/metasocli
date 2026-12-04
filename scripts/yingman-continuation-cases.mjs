import assert from 'node:assert/strict';
import {batchAttempt, readPlan, save, seedOperation} from '../dist/seedance/store.js';

export default async function continuationCases(ctx){
  const {test,fixture,choose,episode,say,child,frozen,retry,more,attempts,advanced,row,done}=ctx;
  async function book(){
    const f=await fixture();await choose(f);
    await episode(f,'ep-16',['s01','s02','s03'],'book');
    const first=await say(f,'生成第16集第1段','generate'),a=row(first);
    assert.equal(done(await say(f,'取回第16集第1段','collect')).operationId,a.operationId);
    ctx.c.onPost=()=>({http:429,retryAfter:'120',body:{error:{scope:'account',message:'整个账号暂停提交，本次未受理'}}});
    const overlap=await say(f,'生成第16集第一、二段的视频','generate');
    assert.equal(overlap.segments[0].operationId,a.operationId);
    assert.equal(overlap.segments[1].submission,'拒收');
    ctx.c.onPost=undefined;
    const pre=attempts().length,b=row(await retry(f,first,a.operationId));
    assert.equal(attempts().length,pre);
    assert.equal(b.retryOf,a.operationId);assert.equal(b.status,'prepared');
    assert.ok(!(await seedOperation(f.root,b.operationId)).generation);
    return {f,first,a,b,overlap,pre};
  }
  await test('four-continuation-booked-successor',3,async()=>{
    const {f,first,a,b,overlap,pre}=await book();
    const restart=(plan)=>child([...frozen(f,plan),'--continue-submission'],'dist/cli/main.js',advanced);
    const foreign=await restart(overlap);
    assert.equal(attempts().length,pre);assert.equal(foreign.segments[0].operationId,a.operationId);
    const windows=await Promise.all([say(f,more,'continue',{},advanced),say(f,more,'continue',{},advanced)]);
    const posts=attempts().slice(pre);assert.deepEqual(posts.map(p=>p.operationId),[b.operationId]);
    assert.ok(windows.some(r=>r.segments?.some(s=>s.operationId===b.operationId&&s.taskId===posts[0].validTaskId&&s.submission==='已受理')));
    const saved=await seedOperation(f.root,b.operationId);
    assert.equal(saved.taskId,posts[0].validTaskId);
    const original=await readPlan(f.root,first.batchId);
    assert.equal((await batchAttempt(f.root,original,original.items[0])).operationId,a.operationId);
    const beforeRepeat=attempts().length;
    await say(f,more,'continue',{},advanced);await restart(first);
    assert.equal(attempts().length,beforeRepeat);
    assert.equal(attempts().filter(p=>p.segmentId==='s03').length,0);
    ctx.c.byTask={[saved.taskId]:{clip:'silent'}};
    const delivered=done(await say(f,'取回第16集第1段','collect'));
    assert.equal(delivered.operationId,b.operationId);assert.equal(delivered.output.sha256,ctx.hash(ctx.clips.silent));
    ctx.c.details={originalBatch:first.batchId,overlapBatch:overlap.batchId,originalPin:a.operationId,delivered:delivered.output,
      booked:b.operationId,parent:saved.retryOf,beforePost:b.status,blockedPosts:0,
      overlapPosts:0,windowPosts:posts.map(({operationId,segmentId,validTaskId})=>({operationId,segmentId,validTaskId})),
      windows:windows.map(r=>({status:r.status,accepted:r.accepted,held:r.held})),repeatPosts:attempts().length-beforeRepeat,unselectedPosts:0};
  });
  await test('four-continuation-incomplete-chain',2,async()=>{
    const {f,a,b,pre}=await book();
    // Only the parent pointer was lost; the prepared child still exists as the request head.
    const parent=await seedOperation(f.root,a.operationId);delete parent.successorId;await save(f.root,parent);
    const result=await say(f,more,'continue',{},advanced);
    const issue=result.held?.find(r=>r.operationId===b.operationId);
    assert.ok(issue,JSON.stringify(result));assert.match(issue.reason,/核对/u);
    assert.equal(result.status,'submission_review_required');
    // An interrupted write may leave the child on disk before updating either index.
    await save(f.root,parent,true);
    const orphan=await say(f,more,'continue',{},advanced);
    assert.ok(orphan.held?.some(r=>r.operationId===b.operationId&&r.reason.includes('核对')));
    assert.equal(attempts().length,pre);
    ctx.c.details={parent:a.operationId,booked:b.operationId,issue,continuationPosts:0};
  });
}
