import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { initializeStory, loadStory } from '../src/core/project.js';
import { resolveZyMedia } from '../src/zhiying/media.js';
import { describe, expect, it } from 'vitest';
import { ImportDraft, Segment, type Story } from '../src/contracts/story.js';
import { planRequest, Request, YM, YM_SECONDS, NZT_WAN3, NZT } from '../src/seedance/request.js';
import { sha256Hex } from '../src/storage/canonical.js';
import { ZY, zyIssue, zyLines, type ZyModel } from '../src/zhiying/models.js';

const fixture=(file:string)=>readFileSync(new URL('./fixtures/zhiying/'+file,import.meta.url),'utf8').replace(/^\uFEFF/u,'');
const lines=JSON.parse(fixture('expected.json')).lines as {
  model:ZyModel; entry:string;trigger:string;points720p:number;minBalance:number;
  durationSeconds:number[];promptCharacters:[number,number];createPath:string;sendTaskUrlsHeader:boolean;
  maxReferences:{images:number;audios:number;videos:number;total:number}
}[];
const counts=(reference_image=0,reference_audio=0,reference_video=0)=>({
  first_frame:0,last_frame:0,reference_image,reference_audio,reference_video
});
const story={assets:['a','b','voice'].map(id=>({recipe:{assetId:id,kind:id==='voice'?'narration':'character'},
  media:{mime:id==='voice'?'audio/wav':'image/png',path:id,sha256:sha256Hex(id)}}))} as unknown as Story;
function scene(prompt:string,target=5.6){
  return Segment.parse({id:'s080',start:0,end:prompt.length,prompt,promptHash:sha256Hex(prompt),
    duration:Math.ceil(target),targetDurationSeconds:target,parameters:{},references:[],
    seedance:{shortDuration:true,sourceSegment:{id:'S080',ordinal:5}}});
}
describe('智赢独立验收数据',()=>{
  it('checks every manifest read and never returns a shared mutable draft',async()=>{
    const root=await mkdtemp(join(tmpdir(),'zy-manifest-'));
    try{
      await initializeStory(root,'初稿');
      const initial=await loadStory(root);
      initial.name='调用者的修改';
      expect((await loadStory(root)).name).toBe('初稿');
      const path=join(root,'metasocli.yaml');
      const raw=await readFile(path,'utf8');
      await writeFile(path,raw.replace('初稿','新稿'));
      expect((await loadStory(root)).name).toBe('新稿');
      await writeFile(path,'not valid: [ ');
      await expect(loadStory(root)).rejects.toThrow();
    }finally{await rm(root,{recursive:true,force:true});}
  });
  it('quarantines colliding file IDs, reacquires both files and only reuses valid IDs for that batch',async()=>{
    const root=await mkdtemp(join(tmpdir(),'zy-id-'));
    try{
      await initializeStory(root,'冲突恢复');
      const req=planRequest(story,{...scene('按原始顺序绑定两幅图。'),
        references:['a','b'].map(assetId=>({role:'reference_image' as const,assetId}))},'seedance-2.6-line3');
      const blobs=req.assets.map(a=>new Blob([a.path],{type:a.mime}));
      const measurements=req.assets.map(a=>({path:a.path,md5:'b'.repeat(32),bytes:1,kind:'image' as const,seconds:0}));
      const batch=randomUUID(),account=sha256Hex('offline');
      let conflict=true,count=0;
      const run=()=>resolveZyMedia(root,batch,account,req,blobs,measurements,async()=>{
        count++;
        return 'file_'+(conflict?'a':String(count)).repeat(18);
      });
      await expect(run()).rejects.toThrow('冲突');
      conflict=false;
      expect(await run()).toEqual(['file_'+'3'.repeat(18),'file_'+'4'.repeat(18)]);
      await run();
      expect(count).toBe(4);
    }finally{await rm(root,{recursive:true,force:true});}
  });
  it('exact four public contracts',()=>{
    expect([...ZY.options].sort()).toEqual(lines.map(l=>l.model).sort());
    for(const line of lines){
      expect(zyLines[line.model]).toMatchObject({model:line.model,entry:line.entry,trigger:line.trigger,path:line.createPath,
        points:line.points720p,minBalance:line.minBalance,minSeconds:line.durationSeconds[0],
        minChars:line.promptCharacters[0],maxChars:line.promptCharacters[1],taskUrls:line.sendTaskUrlsHeader,...line.maxReferences});
    }
  });
  for(const line of lines)describe(line.model,()=>{
    const m=line.model;
    it.each([3.9,4,4.1,4.9,5,5.6,30,30.01])('checks original length %s before rounding',t=>{
      const ok=t>=line.durationSeconds[0]!&&t<=30;
      expect(zyIssue(m,t,Math.ceil(t),counts())?.code).toBe(ok?undefined:'ZY_DURATION');
      expect(zyIssue(m,t,Math.ceil(t)+1,counts())?.code).toBe('ZY_DURATION');
    });
    it('uses Unicode scalars after rendering and verifies both hashes',()=>{
      const [lo,hi]=line.promptCharacters;
      for(const n of [lo-1,lo,hi,hi+1]){
        const p=n<4?'字'.repeat(n):'风\r\n🌸'+'雨'.repeat(n-4);
        if(n<lo||n>hi)expect(zyIssue(m,6,6,counts(),p)?.code).toBe('ZY_PROMPT');
        else {
          const req=planRequest(story,scene(p),m);
          expect(req).toMatchObject({prompt:p,sourcePrompt:p,duration:6});
          expect(Request.safeParse(req).success).toBe(true);
          for(const key of ['sourcePrompt','prompt'])expect(Request.safeParse({...req,[key]:'x'+p}).success).toBe(false);
        }
      }
      expect(zyIssue(m,6,6,counts(),'\ud800'.repeat(lo))?.code).toBe('ZY_PROMPT');
    });
    it('limits by class, rejects frame semantics',()=>{
      const {images,audios,videos}=line.maxReferences;
      for(const c of [counts(images),counts(1,audios),counts(0,0,videos)])expect(zyIssue(m,5,5,c)).toBeUndefined();
      for(const c of [counts(images+1),counts(1,audios+1),counts(0,0,videos+1)])
        expect(zyIssue(m,5,5,c)?.code).toBe('ZY_REFERENCES');
      expect(zyIssue(m,5,5,{...counts(),first_frame:1})?.code).toBe('ZY_FRAMES');
    });
    it('retains original speech, references in binding order and narration before extra audio',()=>{
      const speech='\r\n“请打开参考图1。@视频88 {{ref:none}}”';
      const seg=scene('先看 {{ref:b}}，再看 {{ref:a}}。@音频2 @音频1'+speech);
      seg.references=['a','b'].map(assetId=>({role:'reference_image',assetId}));
      seg.narration={assetId:'voice',cues:[{start:1,end:2}]};
      seg.seedance!.assets.push({role:'reference_audio',mime:'audio/wav',path:'extra',sha256:sha256Hex('extra')});
      const r=planRequest(story,seg,m);
      expect(r.assets.map(a=>a.path)).toEqual(['a','b','voice','extra']);
      expect(r.prompt).toBe('先看 @图片2，再看 @图片1。@音频2 @音频1'+speech);
      expect(r.sourcePrompt).toBe(seg.prompt);
      for(const p of ['@图2','@图片0 @图片1','@音频3','@视频1','{{ref:unknown}}','必须使用首帧']){
        const bad=scene('向右走，保持构图。'+p);
        expect(()=>planRequest(story,{...seg,prompt:bad.prompt,promptHash:bad.promptHash},m)).toThrow();
      }
    });
  });
  it('enforces combined and companion limits',()=>{
    expect(zyIssue('sd-2.5-fullblood-line1',5,5,counts(10,10,10))).toBeUndefined();
    expect(zyIssue('sd-2.5-fullblood-line1',5,5,counts(11,10,10))?.message).toContain('31');
    expect(zyIssue('sd-2.5-fullblood-line2',5,5,counts(0,1))?.code).toBe('ZY_REFERENCES');
    expect(zyIssue('sd-2.5-fullblood-line2',5,5,counts(0,1,1))).toBeUndefined();
  });
  it('neutral short segments do not relax 5 s legacy lines',()=>{
    const draft=(seedance:object)=>ImportDraft.safeParse({episodeId:'e',kind:'script',source:'风',
      segments:[{id:'s',start:0,end:1,duration:4.1,seedance}]}).success;
    expect([draft({}),draft({yingmanSeconds:true}),draft({shortDuration:true})]).toEqual([false,true,true]);
    const seg=scene('一阵风吹过，树影缓缓移动。',4.1);
    for(const model of [YM,NZT,NZT_WAN3,'sd-2.5-fullblood-line1','sd-2.5-fullblood-line2','seedance-2.5-face-full-5s-720p'] as const)
      expect(()=>planRequest(story,seg,model)).toThrow();
    for(const model of [YM_SECONDS,'seedance-2.6-line1','seedance-2.6-line3'] as const)
      expect(planRequest(story,seg,model).duration).toBe(5);
  });
  it('all timed rows use the independent expected seconds on every eligible line',()=>{
    const rows=fixture('durations.csv').trim().split(/\r?\n/u).slice(1).map(line=>line.split(','));
    expect(rows).toHaveLength(277);
    expect(new Set(rows.map(r=>r[0])).size).toBe(58);
    expect(rows.reduce((s,r)=>s+Number(r[4]),0)).toBe(6296);
    expect(rows.reduce((s,r)=>s+Number(r[3]),0)).toBeCloseTo(6175.2);
    for(const [, ,id,t,d] of rows){
      const seg=scene('山谷的风吹过湖面，镜头推进。'+id,Number(t));
      for(const {model,durationSeconds:[min]} of lines)if(Number(t)>=min!)
        expect(planRequest(story,seg,model).duration).toBe(Number(d));
    }
  });
});
