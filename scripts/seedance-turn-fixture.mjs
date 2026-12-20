// Offline host contract only. Never part of the distributed Skill or CLI.
import {registerHooks} from 'node:module';
import {randomUUID} from 'node:crypto';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

export function syntheticThread(registry=fileURLToPath(new URL('../.agents/skills/',import.meta.url))){
  const id=randomUUID();
  let latest;
  return function turn(text,entry){
    const skill=entry&&{type:'skill',name:entry==='nzt-wan3'?'nzt-wan3-720p9:16':entry==='zy26l1'?'zhiying2':entry,
      path:resolve(registry,entry,'SKILL.md')};
    const previous=latest;
    latest={id:randomUUID(),items:[{type:'userMessage',content:[...(skill?[skill]:[]),{type:'text',text}]}]};
    return {CODEX_THREAD_ID:id,TEST_TURN_PAIR:JSON.stringify([latest,...(previous?[previous]:[])])};
  };
}
export function withSyntheticTurns(env,turn){
  if(!turn)return env;
  return {...env,...turn,NODE_OPTIONS:env.NODE_OPTIONS+' --import='+import.meta.url};
}
if(process.env.TEST_TURN_PAIR){
  registerHooks({load(url,context,next){
    if(!url.endsWith('/scripts/seedance-codex-skills.mjs'))return next(url,context);
    const source='export async function recentTurns(){return JSON.parse(process.env.TEST_TURN_PAIR)}';
    return {format:'module',source,shortCircuit:true};
  }});
}
