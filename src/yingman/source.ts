import type { Story } from '../contracts/story.js';
import { readEpisodeSource } from '../core/planning.js';
import { fail } from '../core/errors.js';
import { readStable } from '../storage/io.js';
import { projectPath } from '../storage/paths.js';
import { sha256Hex } from '../storage/canonical.js';

// Keep story offsets and hashes in their historical normalized form. Render a
// transient copy for Yingman using line endings from the verified raw span.
export async function originalLines(root:string,story:Story,episodeId:string,ids:string[]){
  const ep=story.episodes.find(e=>e.id===episodeId)!;
  const normalized=await readEpisodeSource(root,ep);
  const bytes=await readStable(await projectPath(root,ep.source.rawPath));
  if(sha256Hex(bytes)!==ep.source.rawHash)fail('SOURCE_CHANGED','Source snapshot changed.');
  const raw=bytes.toString('utf8').replace(/^\uFEFF/u,'');
  let cursor=0;
  const segments=ep.segments.map(s=>{
    const start=cursor;
    for(let i=s.start;i<s.end;i++){
      if(raw[cursor]==='\r'&&raw[cursor+1]==='\n')cursor++;
      cursor++;
    }
    if(!ids.includes(s.id))return s;
    const span=normalized.slice(s.start,s.end);
    if(sha256Hex(s.prompt)!==s.promptHash || (ep.kind==='script'?!s.prompt.includes(span):s.prompt!==span))
      fail('SOURCE_CHANGED','Prompt lost original text: '+s.id);
    const prompt=s.prompt.replace(span,()=>raw.slice(start,cursor));
    return {...s,prompt,promptHash:sha256Hex(prompt)};
  });
  return {...story,episodes:story.episodes.map(e=>e===ep?{...ep,segments}:e)};
}
