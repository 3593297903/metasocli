import { realpath } from 'node:fs/promises';
import { z } from 'zod';
import type { Story } from '../contracts/story.js';
import { exists, projectPath, safePath, samePath } from '../storage/paths.js';
import { readJson, writeJson } from '../storage/io.js';

const Binding=z.object({entry:z.literal('yingman2'),projectId:z.uuid(),root:z.string()}).strict();
export async function storySelection(root:string,story:Story,select=false){
  const actual=await realpath(await safePath(root)),file=await projectPath(actual,'.metasocli/yingman-selection.json');
  if(select){await writeJson(file,{entry:'yingman2',projectId:story.projectId,root:actual});return true;}
  if(!await exists(file))return false;
  const b=Binding.safeParse(await readJson(file));
  return b.success&&b.data.projectId===story.projectId&&samePath(b.data.root,actual);
}

const numerals='[0-9一二两三四五六七八九十百千零〇]+';
const digit='零一二三四五六七八九';
function number(s:string){
  if(/^\d+$/u.test(s)){const n=Number(s);return n>=1&&n<=10000?n:NaN;}
  s=s.replaceAll('两','二').replaceAll('〇','零');
  if(!s||!/^([一二三四五六七八九]千零?)?([一二三四五六七八九]百零?)?([一二三四五六七八九]?十)?[一二三四五六七八九]?$/u.test(s)||s.endsWith('零'))return NaN;
  let value=0,pending=0;
  for(const c of s){const unit=({十:10,百:100,千:1000} as Record<string,number>)[c];
    if(unit){value+=(pending||1)*unit;pending=0;}else pending=digit.indexOf(c);}
  return value+pending;
}
function sequence(text:string){
  const values:number[]=[];
  for(const term of text.split(/[、,，]/u)){
    const pair=term.split(/[-至到]/u);
    if(pair.length>2)return;
    const a=number(pair[0]!),b=number(pair[1]??pair[0]!);
    if(!a||!b||b<a)return;
    for(let n=a;n<=b;n++)values.push(n);
  }
  return values;
}
const list=numerals+'(?:(?:[、,，至到-]第?)'+numerals+')*';
const clause=new RegExp('^第?('+list+')集(?:[至到-]第?('+numerals+')集)?(?:第?('+list+')段)?$','u');
const episodeNumber=/^(?:ep|e|episode)[_-]?(\d+)$/iu,segmentNumber=/^(?:s|seg|segment)[_-]?(\d+)$/iu;
function findId(items:{id:string}[],re:RegExp,n:number){
  const found=items.filter(x=>Number(re.exec(x.id)?.[1])===n);
  return found.length===1?found[0]:undefined;
}
// Both verbs consume this exact grammar. Separate episode clauses are never multiplied together.
export function parseYingmanScope(story:{episodes:{id:string;segments:{id:string;seedance?:{sourceSegment?:{ordinal:number}}}[]}[]},raw:string){
  const groups=new Map<string,Set<string>>();
  function select(ep:string,id:string){
    const ids=groups.get(ep)??new Set<string>();ids.add(id);groups.set(ep,ids);
  }
  const text=raw.trim();
  const parts=/^[a-z]/u.test(text)?text.split(/[、，,]|和|以及/u):text.split(/和|以及|(?<=[段集])[、，,]/u);
  for(const group of parts){
    if(/^[a-z0-9][a-z0-9_/-]*$/u.test(group)){
      const [ep,id,...extra]=group.split('/'),found=story.episodes.find(e=>e.id===ep);
      if(!found||extra.length||id!==undefined&&!found.segments.some(s=>s.id===id))return;
      for(const s of found.segments)if(!id||s.id===id)select(found.id,s.id);
      continue;
    }
    const m=clause.exec(group.trim());if(!m)return;
    const eps=sequence((m[2]?m[1]+'至'+m[2]:m[1]!).replaceAll('第',''));
    const segs=m[3]?sequence(m[3].replaceAll('第','')):undefined;
    if(!eps||m[3]&&!segs)return;
    for(const n of eps){
      const match=findId(story.episodes,episodeNumber,n),ep=story.episodes.find(e=>e.id===match?.id);
      if(!ep||!ep.segments.length)return;
      if(!segs){for(const s of ep.segments)select(ep.id,s.id);continue;}
      for(const sn of segs){
        const matches=ep.segments.filter(s=>(s.seedance?.sourceSegment?.ordinal??Number(segmentNumber.exec(s.id)?.[1]))===sn);
        if(matches.length!==1)return;
        select(ep.id,matches[0]!.id);
      }
    }
  }
  if(!groups.size)return;
  return {schemaVersion:1 as const,episodes:[...groups].map(([episodeId,ids])=>({episodeId,
    segmentIds:story.episodes.find(e=>e.id===episodeId)!.segments.filter(s=>ids.has(s.id)).map(s=>s.id)}))};
}

export function yingmanCommand(raw:string){
  const text=raw.trim().replace(/^(?:请帮我|帮我|请)(?:只|仅)?|^(?:只|仅)/u,'').replace(/[。！!]$/u,'').trim();
  if(/^(?:生成|补齐)(?:这部故事(?:需要的)?|本故事(?:所需的)?)?(?:的)?(?:全部|所有)资产图$/u.test(text))return {action:'assets' as const};
  const resume=/^继续提交(?:上次|原)?批次(?:中)?(?:剩余的段)?(?:\s+([a-f0-9-]{36}))?$/u.exec(text);
  if(resume)return {action:'continue' as const,batch:resume[1]};
  const generate=/^(生成|预览)\s*(.+?)(?:的视频|视频)?$/u.exec(text);
  if(generate)return {action:generate[1]==='生成'?'generate' as const:'preview' as const,scope:generate[2]!};
  const wait=/^等(.+?)(?:生成完(?:成)?|完成)(?:后)?再取(?:回)?$/u.exec(text);
  const get=/^(?:取回|都取回|继续收)\s*(.+?)(?:，?等(?:生成)?完(?:成)?再取(?:回)?)?$/u.exec(text);
  if(!wait&&!get)return;
  const scope=(wait?.[1]??get![1]!).replace(/(?:的)?视频$/u,'').replace(/(?:的)?(?:都取回|全部版本)$/u,'');
  const version=new RegExp('(?:的)?第('+numerals+')版$','u').exec(scope);
  if(version&&!number(version[1]!))return;
  return {action:'collect' as const,scope:(version?scope.slice(0,version.index):scope).replace(/(?:的)?视频$/u,''),version:version?number(version[1]!):undefined,
    wait:!!wait||text.includes('再取'),allVersions:/都取回|全部版本/u.test(text)};
}
