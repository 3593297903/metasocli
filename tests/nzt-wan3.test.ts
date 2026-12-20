import {describe,it,expect} from 'vitest';
import {NZT,NZT_WAN3 as wan,Request,planRequest,videoBilling} from '../src/seedance/request.js';
import {supported} from '../src/niuzhatian/client.js';
import {sha256Hex} from '../src/storage/canonical.js';
import {seedanceEntries,skillDecision} from '../scripts/seedance-skill.mjs';

const entry='nzt-wan3',token='$nzt-wan3-720p9:16(68)';
const caps={id:wan,type:'video',resolutions:['720p'],aspect_ratios:['9:16'],durations:{min:5,max:30},
  references:{images:30,audios:10,videos:10},price:{unit:'per_task'}};
function plan(seconds=5,images=0,audios=0,videos=0,duration=Math.ceil(seconds),prompt='甲：“请打开参考图1。”',model:typeof wan|typeof NZT=wan){
  const assets=[images,audios,videos].flatMap((n,i)=>Array.from({length:n},(_,k)=>({
    role:['reference_image','reference_audio','reference_video'][i],mime:['image/png','audio/wav','video/mp4'][i],
    path:'local/'+i+'-'+k,sha256:sha256Hex(i+'-'+k)})));
  const seedance={assets,ratio:'9:16'};
  return planRequest({assets:[]} as any,{id:'s080',references:[],targetDurationSeconds:seconds,duration,
    prompt,promptHash:sha256Hex(prompt),seedance} as any,model);
}
describe('Wan 3 explicit selection',()=>{
  it('distinguishes discovery name and directory',async()=>{
    expect(seedanceEntries[entry]).toMatchObject({trigger:token,skillName:'nzt-wan3-720p9:16',provider:'nzt',model:wan});
    expect(await skillDecision({entry,message:token,intent:'select'})).toMatchObject({status:'model_selected',model:wan});
    expect(videoBilling(wan)).toBe('per_task');
  });
  it.each([token.slice(0,-4),token.replace('68','69'),token.replace('-wan','wan'),token.replace(':','：'),
    token.replace('(68)','（68）'),'$nzt-wan3','“'+token+'”',token+' 示例',token+' 不要',token+' 估价',token+' '+seedanceEntries.nzt2.trigger])('blocks %s',async prefix=>{
    for(const id of [entry,'yingman2','ym2'])expect((await skillDecision({entry:id,message:prefix+'生成第1集',intent:'generate'})).status).toBe('no_submission');
  });
});
describe('Wan 3 local and frozen limits',()=>{
  it.each([4.9,15.01,16,30,NaN,Infinity])('rejects %s before rounding',t=>expect(()=>plan(t)).toThrow(/5–15/));
  it.each([[5,5],[5.6,6],[14.9,15],[15,15]])('accepts %s as %s',(t,d)=>expect(Request.parse(plan(t)).duration).toBe(d));
  it('rejects inconsistent or substituted frozen duration',()=>{
    expect(()=>plan(15,0,0,0,16)).toThrow(/登记 16/);
    for(const bad of [{duration:16},{targetDuration:4.9},{targetDuration:15.01},{ratio:'16:9'}])
      expect(Request.safeParse({...plan(),...bad}).success).toBe(false);
    expect(Request.safeParse({...plan(16,11,6,6,16,'原文',NZT),model:wan}).success).toBe(false);
    expect(plan(30,30,10,10,30,'原文',NZT).duration).toBe(30);
  });
  it.each([[11,0,0,'参考图 11'],[0,6,0,'参考音频 6'],[0,0,6,'参考视频 6']] as const)('blocks excess %s/%s/%s',(i,a,v,reason)=>{
    expect(()=>plan(5,i,a,v)).toThrow(reason);
  });
  it('totals registered picture, narration and local files in order',()=>{
    const story={assets:[['hero','character','image/png'],['voice','narration','audio/wav']].map(([assetId,kind,mime])=>({
      recipe:{assetId,kind},media:{path:'registered/'+assetId,mime,sha256:sha256Hex(assetId!)}}))};
    const prompt='{{ref:hero}} '+Array.from({length:9},(_,i)=>'@图'+(i+2)).join('、')+'\r\n{{ref:voice}} @音频2 @音频3 @音频4 @音频5 甲：“请打开参考图1。”';
    const segment=(images:number,audio:number)=>({id:'s080',duration:6,references:[{assetId:'hero',role:'reference_image'}],
      narration:{assetId:'voice'},prompt,promptHash:sha256Hex(prompt),seedance:{ratio:'9:16',assets:plan(6,images,audio,5).assets}});
    const run=(i:number,a:number)=>planRequest(story as any,segment(i,a) as any,wan);
    const r=run(9,4);expect(r.assets.length).toBe(20);expect(r.assets.slice(0,2).map(a=>a.path)).toEqual(['registered/hero','registered/voice']);
    expect(r.prompt).toContain('甲：“请打开参考图1。”');
    expect(()=>run(10,4)).toThrow('参考图 11');expect(()=>run(9,5)).toThrow('参考音频 6');
  });
  it.each(['@图2','@视频1','@音频1','必须首帧','@图片0','@图１'])('does not invent a binding for %s',p=>expect(()=>plan(6,1,0,0,6,p)).toThrow());
  it('intersects local and per-account limits',()=>{
    const r=plan(5.6,10,5,5);
    expect(()=>supported(caps as any,r)).not.toThrow();
    for(const patch of [{id:NZT},{durations:[5,10,15]},{max_duration_by_resolution:{'720p':5}},
      {modes:['first_frame']},{references:{images:8}},{price:{unit:'per_second'}},{type:'image'}])
      expect(()=>supported({...caps,...patch} as any,r)).toThrow();
    expect(()=>supported(caps as any,{...r,duration:16,targetDuration:16})).toThrow();
  });
});
