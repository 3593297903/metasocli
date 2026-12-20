import {afterEach,describe,expect,it,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {fixture,cleanup} from './helpers.js';
import {importStory} from '../src/core/project.js';
import {seedanceEntries,skillDecision} from '../scripts/seedance-skill.mjs';

afterEach(cleanup);
afterEach(()=>{vi.unstubAllEnvs();});
// Independent cases from the 2026-12-19 handoff. Keep package tests self-contained.
const lines=[
  ['zy26l1','$zhiying2.6专线1（满血）-720p9:16(348)','seedance-2.6-line1',348],
  ['zy26l3','$zhiying2.6专线3（特价）-720p9:16(258)','seedance-2.6-line3',258],
  ['zy25l1','$zhiying2.5专线1（满血）-720p9:16(348)','sd-2.5-fullblood-line1',348],
  ['zy25l2','$zhiying2.5专线2（特价）-720p9:16(268)','sd-2.5-fullblood-line2',268],
] as const;
const cmd='生成第17集第5段视频';
const story=async()=>{
  const source='甲：“请打开参考图1。”\n离开。';
  const f=await fixture(source);
  await importStory(f.root,{...f.draft,episodeId:'ep-17',segments:[
    {id:'s080',start:0,end:source.length,duration:5.6,seedance:{assets:[],sourceSegment:{id:'S080',ordinal:5}}}
  ]});
  return f.root;
};
describe('Exact Chinese video triggers',()=>{
  it.each(lines)('%s resolves the shared typed wrapper and a distinct selected item',async(entry,trigger,model,points)=>{
    expect(seedanceEntries[entry]).toMatchObject({trigger,model,points,provider:'zhiying'});
    for(const input of [{entry:'zy26l1',message:trigger},{entry:'yingman2',message:trigger},
        {entry,message:'只选型号',selectedInUI:true},{entry,message:'',selectedInUI:true}]){
      const result=await skillDecision({...input,intent:'select'});
      expect(result).toMatchObject({status:'model_selected',model,provider:'zhiying',points});
      expect(result.args).toBeUndefined();
    }
  });
  it.each(lines)('%s does not grant a mismatched click even at the same price',async(entry,trigger)=>{
    for(const [other] of lines)if(entry!==other)
      expect(await skillDecision({entry:other,message:trigger+cmd,selectedInUI:true,intent:'generate'})).toEqual({status:'no_submission'});
  });
  it.each(lines)('%s rejects altered punctuation, labels, prices and examples',async(entry,trigger)=>{
    const cases=[trigger.replace('（','('),trigger.replace('）',')'),trigger.replace('专线',''),
      trigger.replace(/（.+）/u,'（满血满参）'),trigger.replace(/\(\d+\)$/u,''),trigger.replace(/\(\d+\)$/u,'(349)'),
      trigger.replace(/\((\d+)\)$/u,'（$1）'),trigger.replace('.','。'),trigger.replace(':','：'),
      trigger.replace('p','P'),trigger.replace('-','－'),trigger.replace('z','Z'),trigger.replace('$','＄'),
      '$zhiying2','$zhiying2.5专线2',trigger+' '+trigger,'讨论 '+trigger,'“'+trigger+'”',
      '\x60\x60\x60'+trigger+'\x60\x60\x60','附件台词 '+trigger,trigger+' 不要',trigger+' 估价',
      trigger+' 这是示例',trigger+' $ym2.5sd720p9:16',trigger+' '+seedanceEntries.nzt2.trigger];
    for(const text of cases)for(const id of [entry,'zy26l1','ym2','yingman2'])
      expect(await skillDecision({entry:id,message:text+cmd,intent:'generate'})).toEqual({status:'no_submission'});
  });
  it.each(lines)('%s freezes the selected scope without executing the returned command',async(entry,trigger,model)=>{
    const root=await story();
    for(const gap of ['',' ']){
      const r=await skillDecision({entry:'zy26l1',intent:'generate',root,message:trigger+gap+cmd});
      expect(r.model).toBe(model);
      expect(r.args).toEqual(['video','run','--root',expect.any(String),'--provider','zhiying','--model',model,
        '--batch',expect.any(String),'--expect-scope',expect.any(String),'--confirm','--submit-only']);
    }
    const preview=await skillDecision({entry,intent:'prepare',root,message:trigger+'预览第17集'});
    expect(preview.model).toBe(model);expect(preview.args).not.toContain('--confirm');
  });
  it('binds a one-use selection to the story and rejects stale, altered or skipped priors',async()=>{
    // This case specifically tests absence of proof, even inside a Codex terminal.
    vi.stubEnv('CODEX_THREAD_ID',undefined);
    const root=await story(),other=await story();
    const select=async(i=0)=>(await skillDecision({root,entry:'zy26l1',message:lines[i]![1],intent:'select'})).prior;
    const next={root,entry:'ym2',message:cmd,intent:'generate'};
    const first=await select();
    expect(await skillDecision({...next,root:other,prior:first})).toMatchObject({status:'no_submission'});
    expect(await skillDecision({...next,prior:first})).toMatchObject({status:'no_submission'});
    expect(await skillDecision({...next,entry:'yingman2'})).toMatchObject({status:'no_submission'});
    const noProof=await select();
    expect(await skillDecision({...next,prior:noProof})).toMatchObject({status:'no_submission'});
    expect(await skillDecision({...next,prior:noProof})).toMatchObject({status:'no_submission'});
    const altered=await select();
    expect(await skillDecision({...next,prior:{...altered,message:lines[2][1]}})).toMatchObject({status:'no_submission'});
    const skipped=await select();
    await skillDecision({...next,intent:'discuss',message:'只讨论当前型号'});
    expect(await skillDecision({...next,prior:skipped})).toMatchObject({status:'no_submission'});
    const old=await select(2);await select(0);
    expect(await skillDecision({...next,prior:old})).toMatchObject({status:'no_submission'});
    const prior=await select(2);
    expect((await skillDecision({...next,prior,message:lines[0][1]+cmd})).model).toBe(lines[0][2]);
  });
  it('requires the original id for replaying an explicit new version',async()=>{
    const root=await story();
    const input={root,entry:'zy25l1',message:lines[2][1]+' 再生成第17集第5段一版',intent:'generate'};
    expect(await skillDecision(input)).toEqual({status:'no_submission'});
    const authorizationId=randomUUID();
    for(let i=0;i<2;i++){
      const r=await skillDecision({...input,authorizationId});
      expect(r.args.slice(-3)).toEqual(['--new-version','--authorization-id',authorizationId]);
    }
  });
  it.each([
    ['ym2','$ym2.5sd720p9:16','seedance-2.5-max'],
    ['ym2s','$ym2.5sd720p9:16:s','guan-seedance-2.5'],
    ['nzt2','$nzt2.5gouzi720pi9:16(398)','m-1b16a005c2'],
    ['nzt-wan3','$nzt-wan3-720p9:16(68)','m-4ba856d394'],
  ])('preserves %s selection',async(entry,message,model)=>{
    expect(await skillDecision({entry,message,intent:'select'})).toMatchObject({model,status:'model_selected'});
  });
});
