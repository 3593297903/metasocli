import { z } from 'zod';
import { fail } from '../core/errors.js';
import { TaskId } from '../contracts/task.js';
import type { seedCounts } from '../contracts/story.js';

const MiB=1024*1024;
// The common direct-upload ceiling applies unless a line has a stricter cap.
// The two full editions also adopt the smaller decimal limits from the link documentation.
const directBytes={image:30*MiB,audio:50*MiB,video:100*MiB};
const fullBytes={image:30_000_000-1,audio:15_000_000,video:32*MiB};
export const zyLines = {
  'seedance-2.6-line1': {
    entry:'zy26l1', trigger:'$zhiying2.6专线1（满血）-720p9:16(348)', model:'seedance-2.6-line1',
    path:'/v1/seedance26-line1/generations', taskPrefix:'video_sd26l1_', taskUrls:false, content:true,
    maxBytes:fullBytes, audioSeconds:[2,45], audioTotal:null, videoTotal:45, requiresVisual:false,
    points:348, minBalance:348, minSeconds:4, minChars:10, maxChars:20000, images:30, audios:10, videos:10, total:50,
  },
  'seedance-2.6-line3': {
    entry:'zy26l3', trigger:'$zhiying2.6专线3（特价）-720p9:16(258)', model:'seedance-2.6-line3',
    path:'/v1/seedance26-line3/generations', taskPrefix:'video_sd26l3_', taskUrls:false, content:true,
    maxBytes:{...directBytes,audio:32*MiB,video:32*MiB}, audioSeconds:null, audioTotal:null, videoTotal:0, requiresVisual:false,
    points:258, minBalance:258, minSeconds:4, minChars:1, maxChars:15000, images:10, audios:5, videos:0, total:15,
  },
  'sd-2.5-fullblood-line1': {
    entry:'zy25l1', trigger:'$zhiying2.5专线1（满血）-720p9:16(348)', model:'sd-2.5-fullblood-line1',
    path:'/v1/sd25-line1/generations', taskPrefix:'video_sd25jw1_', taskUrls:true, content:true,
    maxBytes:fullBytes, audioSeconds:null, audioTotal:30, videoTotal:30, requiresVisual:false,
    points:348, minBalance:348, minSeconds:5, minChars:1, maxChars:20000, images:30, audios:10, videos:10, total:30,
  },
  'sd-2.5-fullblood-line2': {
    entry:'zy25l2', trigger:'$zhiying2.5专线2（特价）-720p9:16(268)', model:'sd-2.5-fullblood-line2',
    path:'/v1/generations', taskPrefix:'video_sd25fb2_', taskUrls:true, content:false,
    maxBytes:directBytes, audioSeconds:null, audioTotal:30, videoTotal:30, requiresVisual:true,
    points:268, minBalance:500, minSeconds:5, minChars:1, maxChars:15000, images:10, audios:5, videos:5, total:20,
  },
} as const;
export type ZyModel=keyof typeof zyLines;
export const ZY=z.enum(Object.keys(zyLines) as ZyModel[]);
export const isZyModel=(value:unknown):value is ZyModel=>typeof value==='string'&&Object.hasOwn(zyLines,value);
export const zyDispatchKey=(operation:string)=>'zy-'+operation.replaceAll('-','');

export function verifyZyTask(model:ZyModel,id:string){
  const {path,taskPrefix}=zyLines[model];
  if(!TaskId.safeParse(id).success||!id.startsWith(taskPrefix)||id.length!==taskPrefix.length+24)
    fail('SEED_CONTRACT','智赢任务号与专线格式不符。');
  return path+'/'+id;
}

export function zyIssue(model:ZyModel,target:number,duration:number,counts:ReturnType<typeof seedCounts>,prompt?:string){
  const line=zyLines[model];
  if(!Number.isFinite(target)||target<line.minSeconds||target>30||Math.ceil(target)!==duration)
    return {code:'ZY_DURATION',message:model+' 原目标 '+target+' 秒，登记 '+duration+' 秒。要求 '+line.minSeconds+'–30 秒并向上取整。'};
  if(counts.first_frame||counts.last_frame)return {code:'ZY_FRAMES',message:'智赢仅支持普通参考，不能替代强制首尾帧。'};
  const {reference_image:i,reference_audio:a,reference_video:v}=counts;
  const problems=[];
  for(const [label,count,limit] of [['参考图',i,line.images],['参考音频',a,line.audios],['参考视频',v,line.videos],['素材合计',i+a+v,line.total]] as const)
    if(count>limit)problems.push(label+' '+count+'，上限 '+limit);
  if(line.requiresVisual&&a>0&&!i&&!v)problems.push('有参考音频时须另有参考图或视频。');
  if(problems.length)return {code:'ZY_REFERENCES',message:model+' '+problems.join('。')};
  if(prompt!==undefined){
    const length=Array.from(prompt).length;
    if(!prompt.trim()||/[\uD800-\uDFFF]/u.test(prompt)||length<line.minChars||length>line.maxChars)
      return {code:'ZY_PROMPT',message:model+' 实发提示词 '+length+' 字符，要求 '+line.minChars+'–'+line.maxChars+' 个有效字符。'};
  }
}
