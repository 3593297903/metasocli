import assert from 'node:assert/strict';

export default async function accountPauseCases(ctx){
  const {test,fixture,choose,episode,say,more,attempts,calls}=ctx;
  const ids=['s01','s02','s03'];
  const counts=rows=>ids.map(id=>rows.filter(r=>r.segmentId===id).length);
  const summarize=reply=>reply.segments.map(({segmentId,operationId,taskId,submission,issue})=>({segmentId,operationId,taskId,submission,issue}));
  const rejection={error:{scope:'account',message:'整个账号已暂停提交，请稍后再试。本次请求未受理。'}};
  await test('four-account-pause-no-recovery-time',3,async()=>{
    const f=await fixture();await choose(f);await episode(f,'ep-1',ids);
    ctx.c.onPost=({fields})=>fields.prompt.includes('s02')?{http:429,body:rejection}:{};
    const first=await say(f,'生成第一集的视频','generate');
    const initial=attempts().slice();
    ctx.c.details={initial:counts(initial),before:summarize(first)};
    assert.deepEqual(counts(initial),[1,1,0]);
    assert.deepEqual(first.segments.map(s=>s.submission),['已受理','拒收','未提交']);
    assert.match(JSON.stringify(first),/平台要求暂停提交，未给恢复时间/u);
    assert.equal(first.retryAfterAt,undefined);
    const resumed=await say(f,more,'continue');
    const additional=attempts().slice(initial.length);
    assert.deepEqual(counts(additional),[0,0,1]);
    assert.equal(resumed.accepted,1);assert.equal(resumed.reused,1);assert.equal(resumed.segments[1].operationId,first.segments[1].operationId);
    await say(f,more,'continue');
    assert.deepEqual(counts(attempts()),[1,1,1]);
    assert.deepEqual(calls.filter(c=>c.scenario===ctx.c.name).map(c=>c.method),['POST','POST','POST']);
    Object.assign(ctx.c.details,{additional:counts(additional),after:summarize(resumed),accepted:attempts().filter(o=>o.validTaskId).length});
  });
  await test('four-account-pause-preserves-receipt',3,async()=>{
    const f=await fixture();await choose(f);await episode(f,'ep-1',ids);
    const saved=(await say(f,'生成第一集第三段','generate')).segments[0];
    ctx.c.onPost=({fields})=>fields.prompt.includes('s02')?{http:429,body:rejection}:{};
    const out=await say(f,'生成第一集的视频','generate');
    assert.deepEqual(out.segments.map(r=>r.submission),['已受理','拒收','复用原单']);
    assert.equal(out.accepted,1);assert.equal(out.reused,1);assert.equal(out.segments[2].taskId,saved.taskId);
    assert.equal(out.segments[2].operationId,saved.operationId);
    assert.deepEqual(attempts().map(r=>r.segmentId),['s03','s01','s02']);
    assert.deepEqual(calls.filter(c=>c.scenario===ctx.c.name).map(c=>c.method),['POST','POST','POST']);
    ctx.c.details={saved:saved.taskId,after:summarize(out),postOrder:attempts().map(r=>r.segmentId)};
  });
  await test('four-segment-retry-after-no-account-pause',3,async()=>{
    const f=await fixture();await choose(f);await episode(f,'ep-1',ids);
    ctx.c.onPost=({fields})=>fields.prompt.includes('s02')?{http:429,retryAfter:'120',body:{error:{message:'本次请求未受理'}}}:{};
    const out=await say(f,'生成第一集的视频','generate');
    assert.deepEqual(out.segments.map(r=>r.submission),['已受理','拒收','已受理']);
    assert.deepEqual(counts(attempts()),[1,1,1]);
    assert.equal(out.retryAfterAt,undefined);
    ctx.c.details={counts:counts(attempts()),segments:summarize(out)};
  });
  for(const [name,http,message] of [
    ['not-limited',422,'本次素材被拒。账号未限流，可继续提交其他段。'],
    ['limit-lifted',429,'本段请求未受理，账号限流已解除，请继续提交。'],
  ])await test('four-account-pause-'+name,3,async()=>{
    const f=await fixture();await choose(f);await episode(f,'ep-1',ids);
    ctx.c.onPost=({fields})=>fields.prompt.includes('s02')?{http,body:{error:{message}}}:{};
    const out=await say(f,'生成第一集的视频','generate');
    ctx.c.details={message,counts:counts(attempts()),segments:summarize(out)};
    assert.deepEqual(counts(attempts()),[1,1,1]);
    assert.deepEqual(out.segments.map(r=>r.submission),['已受理','拒收','已受理']);
    assert.equal(out.retryAfterAt,undefined);
  });
  for(const [name,http,retryAfter,initial,label] of [
    ['already-eligible',429,'0',[1,1,1],'拒收'],
    ['unknown-creation',503,'not-a-date',[1,1,0],'受理待查'],
  ])await test('four-account-pause-'+name,3,async()=>{
    const f=await fixture();await choose(f);await episode(f,'ep-1',ids);
    ctx.c.onPost=({fields})=>fields.prompt.includes('s02')?{http,retryAfter,body:rejection}:{};
    const out=await say(f,'生成第一集的视频','generate');
    assert.equal(out.segments[1].submission,label);
    assert.deepEqual(counts(attempts()),initial);
    if(!initial[2]){
      assert.match(JSON.stringify(out),/平台要求暂停提交，未给恢复时间/u);
      assert.equal(out.retryAfterAt,undefined);
      await say(f,more,'continue');
      assert.deepEqual(counts(attempts()),[1,1,1]);
    }
    ctx.c.details={initial,final:counts(attempts()),segments:summarize(out)};
  });
}
