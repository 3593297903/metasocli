import { ZY, zyLines, type ZyModel } from '../zhiying/models.js';
import { checkZyFiles } from '../zhiying/media.js';
import type { Story, StorySegment } from '../contracts/story.js';
import { loadStory } from '../core/project.js';
import { readEpisodeSource } from '../core/planning.js';
import { fail, publicError } from '../core/errors.js';
import { seedCounts, type SeedRole } from '../contracts/story.js';
import { originalLines } from '../yingman/source.js';
import { checkedMultipart } from '../yingman/client.js';
import { checkFiles } from '../niuzhatian/media.js';
import { NZT, NZT_WAN3, type NztModel, YM, YM_SECONDS, maxReferenceIssue, orderedBindings, prepareInputs, verifiedFile } from './request.js';

// All four lines inspect the same local snapshots. A line-specific rejection does not
// change the assets or prevent the other providers from preparing their own payload.
export async function zyEligibility(root:string,story:Story,raw:StorySegment,files:Blob[],issues:{message:string}[]=[]){
  const check=async(model:ZyModel)=>{
    const limits=zyLines[model];
    const values={model,account:'待账号确认',availability:'待确认',estimatedPoints:limits.points,limits,
      targetDuration:raw.targetDurationSeconds??raw.duration,duration:raw.duration,counts:seedCounts(raw)};
    try{
      const input=prepareInputs(story,raw,model);
      if(issues.length)fail('ZY_FILE',issues.map(i=>i.message).join(' '));
      await checkZyFiles({model,assets:input.assets},files,root);
      return {...values,status:'ready' as const,promptHash:input.promptHash};
    }catch(e){return {...values,status:'blocked' as const,issue:publicError(e)};}
  };
  const lines=await Promise.all(ZY.options.map(check));
  return Object.fromEntries(lines.map(row=>[row.model,row])) as Record<ZyModel,typeof lines[number]>;
}

/** Local, model-independent review; no plan, credentials or generation side effects. */
export async function seedChecklist(root:string, episodeId:string,ym=false,ids?:string[]) {
  const story=await loadStory(root);
  const episode=story.episodes.find(e=>e.id===episodeId);
  if(!episode)fail('EPISODE_MISSING','Unknown episode '+episodeId);
  if(ids?.some(id=>!episode.segments.some(s=>s.id===id)))fail('SEGMENT_MISSING','Unknown selected segment.');
  const source=await readEpisodeSource(root,episode);
  const original=ym?(await originalLines(root,story,episodeId,ids??episode.segments.map(s=>s.id))).episodes.find(e=>e.id===episodeId)!:episode;
  const segments=[];
  for(const segment of episode.segments) {
    if(ids&&!ids.includes(segment.id))continue;
    const raw=original.segments.find(s=>s.id===segment.id)!;
    const short=(raw.targetDurationSeconds??raw.duration)<5;
    const counts=seedCounts(segment);
    const perRequestIssue=ym?maxReferenceIssue(counts):undefined;
    const reviewModel=short||perRequestIssue?YM_SECONDS:YM;
    const files:Blob[]=[];let prompt:string|undefined,bytes:number|undefined;
    const issues:{code:string;message:string}[]=[];
    const ordinals=new Map<SeedRole,number>();
    const assets=[];
    for(const {role,assetId,asset,problem} of orderedBindings(story,segment)) {
      const ordinal=(ordinals.get(role)??0)+1;
      ordinals.set(role,ordinal);
      let issue;
      try {
        if(problem)fail('ASSET_ROLE',problem);
        if(!asset)fail('MISSING_ASSET','Missing registered asset '+assetId);
        files.push(await verifiedFile(root,asset));
      }catch(error){issue=publicError(error);issues.push(issue);}
      assets.push({role,ordinal,assetId,path:asset?.path,mime:asset?.mime,sha256:asset?.sha256,
        status:issue?(issue.code==='MISSING_ASSET'?'missing':'invalid'):'ready',issue});
    }
    function eligibility(model:NztModel){
      const values={model,account:'待账号确认',targetDuration:raw.targetDurationSeconds??raw.duration,duration:raw.duration,counts};
      try{
        const input=prepareInputs(story,raw,model);
        if(issues.length)fail('NZT_FILES',issues.map(i=>i.message).join(' '));
        checkFiles(input,files);
        return {...values,status:'ready',prompt:input.prompt,promptHash:input.promptHash};
      }catch(error){return {...values,status:'blocked',issue:publicError(error)};}
    }
    const nztEligibility=ym?eligibility(NZT):undefined,wan3Eligibility=ym?eligibility(NZT_WAN3):undefined;
    const commonIssues=issues.slice();
    const zhiyingEligibility=ym?await zyEligibility(root,story,raw,files,commonIssues):undefined;
    let promptHash:string|undefined;
    try{
      const span=source.slice(segment.start,segment.end);
      if(episode.kind==='script'?!segment.prompt.includes(span):segment.prompt!==span) fail('SOURCE_CHANGED','Imported prompt differs from its source span.');
      if(!issues.length){
        const request=prepareInputs(story,raw,ym?reviewModel:undefined);promptHash=request.promptHash;
        if(ym){prompt=request.prompt;bytes=(await checkedMultipart(root,{model:reviewModel,...request},files)).payload.body.size;}
      }
    }catch(error){issues.push(publicError(error));}
    segments.push({...(ym?{nztEligibility,wan3Eligibility,zhiyingEligibility,commonIssues,
      yingmanEligibility:{model:reviewModel,status:issues.length?'blocked':'ready',issues},sourcePrompt:raw.prompt,prompt,bytes,sourceSegment:segment.seedance?.sourceSegment,
      eligibleModels:reviewModel===YM_SECONDS?[YM_SECONDS]:[YM,YM_SECONDS],perRequestIssue}:{}),episodeId,segmentId:segment.id,targetDuration:segment.targetDurationSeconds??segment.duration,duration:segment.duration,
      ratio:segment.seedance?.ratio??segment.parameters.ratio,counts,assets,sourcePromptHash:raw.promptHash,promptHash,narration:segment.narration,
      status:issues.length?'blocked':'ready',issues});
  }
  return {episodeId,segments};
}
