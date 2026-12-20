import { ZY, isZyModel, zyLines, zyIssue, type ZyModel } from '../zhiying/models.js';
import { z } from 'zod';
import { openAsBlob } from 'node:fs';
import { createHash } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { SeedAsset, parse, seedCounts, seedLimits, seedRoles, type SeedRole, type Story, type StorySegment } from '../contracts/story.js';
import { projectPath } from '../storage/paths.js';
import { requireFileIdentity } from '../storage/file-identity.js';
import { sha256Hex } from '../storage/canonical.js';
import { fail, isCode } from '../core/errors.js';
import { publicHttps } from '../metaso/transport.js';

export const NZT='m-1b16a005c2';
// Preserve model IDs in frozen plans and receipts for collection only.
export const NZT_XIAOYUE_LEGACY='m-b7b1964a8a';
export const NZT_TT_LEGACY='sd-2.5-fullblood';
export const NZT_WAN3='m-4ba856d394';
export const NztModel=z.enum([NZT,NZT_WAN3,NZT_TT_LEGACY,NZT_XIAOYUE_LEGACY]);
export type NztModel=z.infer<typeof NztModel>;
export const isLegacyNzt=(model:unknown)=>model===NZT_TT_LEGACY||model===NZT_XIAOYUE_LEGACY;
export const isNztModel=(model:unknown):model is NztModel=>model===NZT||model===NZT_WAN3||isLegacyNzt(model);
const sd25Limits={seconds:30,reference_image:30,reference_audio:10,reference_video:10} as const;
export const nztLimits={
  [NZT]:{label:'狗子 2.5',...sd25Limits},
  [NZT_XIAOYUE_LEGACY]:{label:'小月 2.5',...sd25Limits},
  [NZT_TT_LEGACY]:{label:'TT',...sd25Limits},
  [NZT_WAN3]:{label:'Wan 3',seconds:15,reference_image:10,reference_audio:5,reference_video:5}
} as const;
export const YM = 'seedance-2.5-max';
export const YM_LEGACY = 'seedance-2.5-special1';
export const YM_SECONDS = 'guan-seedance-2.5';
export type YingmanModel = typeof YM | typeof YM_SECONDS | typeof YM_LEGACY;
export const isYingman = (model:unknown):model is YingmanModel => model===YM || model===YM_SECONDS || model===YM_LEGACY;
export const yingmanBilling = (model:Model) => model===YM_SECONDS?'per_second':'per_request';
export const isStoryVideo=(model:unknown):model is YingmanModel|NztModel|ZyModel=>isZyModel(model)||isNztModel(model)||isYingman(model);
export const videoBilling=(model:Model)=>isZyModel(model)||isNztModel(model)?'per_task':yingmanBilling(model);
export const minimumSeconds = (model:Model) => isZyModel(model)?zyLines[model].minSeconds:model===YM_SECONDS||model===NZT_XIAOYUE_LEGACY?4:5;
export const Model = z.enum([
  YM, YM_SECONDS, YM_LEGACY, ...NztModel.options, ...ZY.options,
  'seedance-2.5-i30-a10-v10-noface-v2-480p',
  'seedance-2.5-i30-a10-v10-noface-v2-720p',
  // Frozen plans and receipts keep the provider model used for their original submission.
  'seedance-2.5-face-full-5s-480p',
  'seedance-2.5-face-full-5s-720p',
]);
export type Model = z.infer<typeof Model>;
export const resolution = (model: Model) => model.endsWith('-480p') ? '480p' : '720p';
const PreparedInputs = z.object({
  sourcePrompt: z.string(), sourceHash: z.string(), prompt: z.string().min(1), promptHash: z.string(),
  duration: z.number().int().min(4).max(30), targetDuration: z.number().positive(),
  ratio: z.enum(['16:9','9:16','4:3','3:4','1:1']), requireAudio: z.boolean(), assets:z.array(SeedAsset),
}).strict();
export function nztIssue(model:NztModel,target:number,duration:number,counts:ReturnType<typeof seedCounts>){
  const limits=nztLimits[model],minimum=minimumSeconds(model);
  if(!Number.isFinite(target)||target<minimum||target>limits.seconds||!Number.isInteger(duration)||Math.ceil(target)!==duration)
    return {code:'NZT_DURATION',message:limits.label+' 原目标 '+target+' 秒，登记 '+duration+' 秒。原目标须为 '+minimum+'–'+limits.seconds+' 秒，登记秒数须等于向上取整值。'};
  const excess=[];
  for(const [role,label] of [['reference_image','参考图'],['reference_audio','参考音频'],['reference_video','参考视频']] as const)
    if(counts[role]>limits[role])excess.push(label+' '+counts[role]+'，上限 '+limits[role]);
  if(excess.length)return {code:'SEED_ASSETS',message:limits.label+' '+excess.join('。')+'。请核对本段绑定，未删减或切换型号。'};
  if(counts.first_frame||counts.last_frame)return {code:'NZT_FRAMES',message:limits.label+' 仅支持普通参考，不能替代强制首尾帧。'};
}
export const assetCounts=(assets:z.infer<typeof SeedAsset>[])=>seedCounts({references:[],seedance:{assets,ratio:'9:16'}});
export const Request = PreparedInputs.extend({model:Model}).refine(r=>r.duration>=minimumSeconds(r.model)&&
  (!isZyModel(r.model)||r.ratio==='9:16'&&!zyIssue(r.model,r.targetDuration,r.duration,assetCounts(r.assets),r.prompt)&&
    sha256Hex(r.sourcePrompt)===r.sourceHash&&sha256Hex(r.prompt)===r.promptHash&&!r.assets.some(a=>a.url))&&
  (r.model!==NZT_WAN3||r.ratio==='9:16'&&!nztIssue(r.model,r.targetDuration,r.duration,assetCounts(r.assets)))&&
  (!isStoryVideo(r.model)||r.targetDuration>=minimumSeconds(r.model)&&Math.ceil(r.targetDuration)===r.duration));
export type Request = z.infer<typeof Request>;
// The story and historical receipts keep the wider reference limits.
const maxReferences = [
  ['reference_image',20,'参考图'],['reference_audio',5,'参考音频'],['reference_video',5,'参考视频']
] as const;
export function maxReferenceIssue(counts:ReturnType<typeof seedCounts>) {
  const over=maxReferences.filter(([role,limit])=>counts[role]>limit)
    .map(([role,limit,label])=>label+' ('+role+') '+counts[role]+'，上限 '+limit);
  return over.length ? YM+' '+over.join('。')+'。未删减素材，未自动切换按秒。' : undefined;
}
type Asset = z.infer<typeof SeedAsset>;
type Binding = {role:SeedRole; assetId?:string; asset?:Asset; problem?:string};
export const field = {reference_image:'referenceImages',reference_audio:'referenceAudios',reference_video:'referenceVideos',first_frame:'first_frame_image',last_frame:'last_frame_image'};
export const extension = {'image/png':'png','image/jpeg':'jpg','audio/wav':'wav','audio/mpeg':'mp3','video/mp4':'mp4'};

export function orderedBindings(story:Story, segment:StorySegment):Binding[] {
  const bindings:Binding[] = [];
  function managed(assetId:string,role:SeedRole) {
    const registered=story.assets.find(a=>a.recipe.assetId===assetId);
    const media=registered?.media;
    const parsed=media && SeedAsset.safeParse({role,path:media.path,mime:media.mime,sha256:media.sha256,url:media.url});
    if (!media) bindings.push({role,assetId});
    else if(media.mime==='image/webp')bindings.push({role,assetId,problem:'WEBP 暂不支持，请为 '+assetId+' 登记 JPEG 或 PNG。'});
    else if (!parsed?.success || (registered?.recipe.kind==='first_frame')!==(role==='first_frame'))
      bindings.push({role,assetId,problem:'Unsupported format or mismatched role for '+assetId});
    else bindings.push({role,assetId,asset:parsed.data});
  }
  for(const ref of segment.references) managed(ref.assetId,ref.role);
  if(segment.narration) managed(segment.narration.assetId,'reference_audio');
  for(const asset of segment.seedance?.assets??[]) {
    const duplicate=bindings.some(b=>b.role===asset.role && b.asset && (b.asset.path===asset.path || b.asset.sha256===asset.sha256));
    bindings.push({role:asset.role,asset,...(duplicate?{problem:'Repeated binding for '+asset.path}:{})});
  }
  return bindings;
}

export function prepareInputs(story:Story, s:StorySegment, ym?:YingmanModel|NztModel|ZyModel) {
  const target=s.targetDurationSeconds??s.duration;
  const counts=seedCounts(s);
  if(isZyModel(ym)){
    const issue=zyIssue(ym,target,s.duration,counts);
    if(issue)fail(issue.code,s.id+' '+issue.message);
  }
  if(ym===NZT_WAN3){
    const issue=nztIssue(ym,target,s.duration,counts);
    if(issue)fail(issue.code,s.id+' '+issue.message);
  }
  const minimum=ym?minimumSeconds(ym):5;
  if(ym&&(target<minimum||target>30||Math.ceil(target)!==s.duration))
    fail('YINGMAN_SECONDS',s.id+' 原目标 '+target+' 秒，必须为 '+minimum+'–30 秒并向上取整。');
  if(!ym&&(s.duration<5||(s.seedance?.yingmanSeconds||s.seedance?.shortDuration)&&target<5))
    fail('SEED_SECONDS',s.id+' 原目标 '+target+' 秒，创艺坊要求 5–30 秒。');
  const assets:Asset[] = [];
  const labels = new Map<string,string>();
  let imageOrdinal=0;
  for(const binding of orderedBindings(story,s)) {
    if(binding.problem)fail('ASSET_ROLE',binding.problem);
    if(!binding.asset)fail('MISSING_ASSET','Missing registered asset '+binding.assetId+' for '+s.id);
    const {url,...local}=binding.asset;
    if((isNztModel(ym)||isZyModel(ym))&&assets.some(a=>a.role===local.role&&a.sha256===local.sha256))fail('ASSET_ROLE','重复绑定 '+local.path);
    assets.push(ym?local:binding.asset);
    if(binding.role==='reference_image')imageOrdinal++;
    if(binding.assetId) labels.set(binding.assetId,binding.role==='first_frame'?'首帧图片':binding.role==='reference_audio'?(ym?'@音频1':'参考音频1'):'@图'+imageOrdinal);
  }
  const issue=ym===YM?maxReferenceIssue(counts):undefined;
  if(issue)fail('SEED_ASSETS',s.id+': '+issue);
  for(const role of seedRoles) {
    if(counts[role]>seedLimits[role])fail('SEED_ASSETS',s.id+': '+role+' '+counts[role]+', maximum '+seedLimits[role]);
  }
  const pictures=counts.reference_image;
  if((counts.last_frame&&!counts.first_frame) || (pictures&&counts.first_frame))fail('SEED_FRAMES','Invalid first/last frame combination in '+s.id);
  for(const asset of assets) {
    const family=asset.role==='reference_video'?'video':asset.role==='reference_audio'?'audio':'image';
    if(!asset.mime.startsWith(family+'/'))fail('ASSET_ROLE','Incorrect media type for '+asset.path);
    if(asset.url)publicHttps(asset.url);
  }
  if(sha256Hex(s.prompt)!==s.promptHash)fail('CONTENT_CHANGED','Changed source prompt in '+s.id);
  // Render legacy binding headers only. Free text and dialogue may literally discuss a reference image.
  // Quoted dialogue and examples are data, even if they spell a reference marker.
  const literals:string[]=[];
  let marker='\uE000';
  while(s.prompt.includes(marker))marker+='\uE000';
  const template=ym?s.prompt.replace(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"\n]*"/gu,
    text=>marker+(literals.push(text)-1)+'\uE001'):s.prompt;
  if(isZyModel(ym)){
    if((s.seedance?.ratio??s.parameters.ratio)!=='9:16')fail('ZY_RATIO',s.id+' 智赢仅支持 9:16。');
    // Only render structured bindings. Mentions in quoted dialogue and the order of mentions are not upload instructions.
    const rendered=template.replace(/\{\{ref:([^{}]+)\}\}/gu,(_,id:string)=>
      labels.get(id)?.replace(/^@图/u,'@图片')??fail('UNKNOWN_REFERENCE',s.id+' 存在未绑定素材。'));
    if(/\{\{(?:ref:|\s*Node\b)|(?:严格|强制|必须).{0,6}(?:首帧|尾帧)/iu.test(rendered))
      fail('ZY_FRAMES',s.id+' 智赢无法无损表达该素材指令。');
    if(/@(?:图(?:片)?|音频|视频)(?:\s+\d|[０-９])|@(?:参考(?:图|音频|视频)|video)\d/iu.test(rendered))
      fail('SEED_REFERENCE',s.id+' 素材编号格式有误。');
    for(const [kind,count] of [['图(?:片)?',pictures],['音频',counts.reference_audio],['视频',counts.reference_video]] as const){
      const tagged=[...rendered.matchAll(new RegExp('@'+kind+'(\\d+)','gu'))].map(m=>m[1]!);
      for(const match of rendered.matchAll(/^[ \t]*(?:素材绑定|图片绑定|参考图序|图序|音频绑定|音序|视频绑定|视频序)[：:]([^\r\n]*)/gmu))
        for(const ref of match[1]!.matchAll(new RegExp('参考'+kind+'(\\d+)','gu')))tagged.push(ref[1]!);
      if(tagged.length&&(tagged.some(n=>!/^[1-9]\d*$/u.test(n)||Number(n)>count)||new Set(tagged).size!==count))
        fail('SEED_REFERENCE',s.id+' '+(kind.startsWith('图')?'图片':kind)+'序号缺失或越界，实际绑定 '+count+' 份。');
    }
    const prompt=rendered.replace(new RegExp(marker+'(\\d+)\uE001','gu'),(_,n:string)=>literals[Number(n)]!);
    const problem=zyIssue(ym,target,s.duration,counts,prompt);
    if(problem)fail(problem.code,s.id+' '+problem.message);
    return parse(PreparedInputs,{sourcePrompt:s.prompt,sourceHash:s.promptHash,prompt,promptHash:sha256Hex(prompt),
      duration:s.duration,targetDuration:target,ratio:'9:16',requireAudio:s.seedance?.requireAudio??assets.some(a=>a.role==='reference_audio'),assets});
  }
  let prompt=template.replace(/\{\{ref:([^{}]+)\}\}/gu,(_m,id:string)=>labels.get(id)??fail('UNKNOWN_REFERENCE','Unbound asset in '+s.id))
    .replace(/^(\s*(?:素材绑定|图片绑定|参考图序|图序)[：:][ \t]*)((?:参考图[1-9]\d*[ \t、,，]*)+)$/gmu,
      (_line,header:string,list:string)=>header+list.replace(/参考图(\d+)/gu,'@图$1'));
  if(isNztModel(ym)){
    if((s.seedance?.ratio??s.parameters.ratio)!=='9:16')fail('NZT_RATIO',s.id+' '+nztLimits[ym].label+' 仅支持 9:16。');
    if(counts.first_frame||counts.last_frame||/(?:严格|强制|必须).{0,6}(?:首帧|尾帧)/u.test(prompt))
      fail('NZT_FRAMES',s.id+' '+nztLimits[ym].label+' 仅支持普通参考，不能替代强制首尾帧。');
    if(/@(?:图(?:片)?|音频|视频)(?:\s+\d+|[０-９]+)|@(?:参考(?:图|音频|视频)|video)\d+/iu.test(prompt))
      fail('SEED_REFERENCE',s.id+' 请使用连续编号的 @图片N、@音频N 或 @视频N。');
    prompt=prompt.replace(/@图片(?=\d)/gu,'@图')
      .replace(/^([ \t]*(?:音频绑定|视频绑定|音序|视频序)[：:][ \t]*)((?:参考(?:音频|视频)\d+[ \t、,，]*)+)$/gmu,
        (_,header:string,list:string)=>header+list.replace(/参考(音频|视频)(\d+)/gu,'@$1$2'));
    for(const [kind,count] of [['图',pictures],['音频',counts.reference_audio],['视频',counts.reference_video]] as const){
      const tags=[...prompt.matchAll(new RegExp('@'+kind+'(\\d+)','gu'))].map(m=>m[1]);
      const required=Array.from({length:count},(_,i)=>String(i+1));
      if(!tags.length&&count)prompt+='\n'+kind+'序：'+required.map(n=>'@'+kind+n).join('、');
      else if(tags.some(n=>!required.includes(n!))||required.some(n=>!tags.includes(n)))
        fail('SEED_REFERENCE',s.id+' '+kind+'序号与绑定不符。');
    }
  }else if(ym) {
    if((s.seedance?.ratio??s.parameters.ratio)!=='9:16')fail('YINGMAN_RATIO',s.id+' 仅支持 9:16，未修改原构图。');
    if(counts.first_frame||counts.last_frame||/@(?:参考)?(?:视频|video)\s*\d+|(?:严格|强制|必须).{0,6}(?:首帧|尾帧)/iu.test(prompt))
      fail('YINGMAN_SEMANTICS','平台未确认视频编号或强制首尾帧语义。');
    prompt=prompt.replace(/@图片(\d+)/gu,'@图$1')
      .replace(/^([ \t]*(?:音频绑定|音序)[：:][ \t]*)((?:参考音频\d+[ \t、,，]*)+)$/gmu,
        (_line,header:string,list:string)=>header+list.replace(/参考音频(\d+)/gu,'@音频$1'));
    for(const [,n] of prompt.matchAll(/@音频(\d+)/gu))
      if(!/^[1-9]\d*$/u.test(n!)||Number(n)>counts.reference_audio)fail('SEED_REFERENCE','音频序号与绑定不符。');
    if(pictures===1 && story.assets.some(a=>a.recipe.kind==='character'&&a.recipe.assetId===s.references[0]?.assetId)
      && !/造型|外观|外貌|服饰|服装|人物设定|五视图|形象|人设/u.test(prompt))
      prompt+='\n素材说明：@图1 仅供人物外观和服装参考，镜头按原分镜构图。';
    if(pictures&&!/@图\d/u.test(prompt))
      prompt+='\n图序：'+Array.from({length:pictures},(_,i)=>'@图'+(i+1)).join('、');
  }
  const refs=new Set([...prompt.matchAll(/@图(\d+)/gu)].map(m=>m[1]));
  if(/\{\{(?:ref:|\s*Node\b)/iu.test(prompt) || Array.from({length:pictures},(_,i)=>String(i+1)).some(n=>!refs.has(n)) || refs.size!==pictures)
    fail('SEED_REFERENCE','Prompt image ordinals must match the bound files in '+s.id);
  if(ym)prompt=prompt.replace(/@图(\d+)/gu,'@图片$1')
    .replace(new RegExp(marker+'(\\d+)\uE001','gu'),(_m,n:string)=>literals[Number(n)]!);
  return parse(PreparedInputs,{sourcePrompt:s.prompt,sourceHash:s.promptHash,prompt,promptHash:sha256Hex(prompt),
    duration:s.duration,targetDuration:s.targetDurationSeconds??s.duration,ratio:s.seedance?.ratio??s.parameters.ratio,
    requireAudio:s.seedance?.requireAudio??assets.some(a=>a.role==='reference_audio'),assets});
}
export function planRequest(story:Story, s:StorySegment, model:Model):Request {
  return {model,...prepareInputs(story,s,isStoryVideo(model)?model:undefined)};
}

/** File-backed blobs check changes again while fetch streams them. Hash the same snapshot before creating an order. */
export async function verifiedFile(root:string, a:Asset) {
    const path=await projectPath(root,a.path);
    try {
      requireFileIdentity(await lstat(path,{bigint:true}),path);
      const blob=await openAsBlob(path,{type:a.mime});
      const head=Buffer.from(await blob.slice(0,16).arrayBuffer());
      const signature=a.mime==='image/png'?head.subarray(0,8).toString('hex')==='89504e470d0a1a0a':
        a.mime==='image/jpeg'?head.subarray(0,3).toString('hex')==='ffd8ff':
        a.mime==='video/mp4'?head.toString('ascii',4,8)==='ftyp':
        a.mime==='audio/wav'?head.toString('ascii',0,4)==='RIFF'&&head.toString('ascii',8,12)==='WAVE':
        head.toString('ascii',0,3)==='ID3'||(head[0]===255&&((head[1]??0)&224)===224);
      if(!signature)fail('ASSET_TYPE','Unexpected file format for '+a.path);
      const hash=createHash('sha256');
      for await(const chunk of blob.stream())hash.update(chunk);
      if(hash.digest('hex')!==a.sha256)fail('ASSET_CHANGED','Changed asset '+a.path);
      return blob;
    } catch(e){if(isCode(e,'ENOENT'))fail('MISSING_ASSET','Missing file '+a.path);throw e;}
}
export async function verifiedFiles(root:string, request:Pick<Request,'assets'>) {
  return Promise.all(request.assets.map(a=>verifiedFile(root,a)));
}
