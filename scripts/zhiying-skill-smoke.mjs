import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {spawn,execFileSync} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdir,mkdtemp,readFile,writeFile,cp} from 'node:fs/promises';
import {dirname,join,resolve} from 'node:path';
import {homedir,tmpdir} from 'node:os';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {parse as yaml} from 'yaml';
import {withSkillService} from './seedance-codex-skills.mjs';
import {syntheticThread,withSyntheticTurns} from './seedance-turn-fixture.mjs';

const project=dirname(dirname(fileURLToPath(import.meta.url)));
const read=path=>readFile(path,'utf8');
const save=(path,data)=>writeFile(path,JSON.stringify(data,null,2)+'\n');
const normalized=p=>resolve(p).toLowerCase();
const digest=s=>createHash('sha256').update(s).digest('hex');
const execute=(program,args,cwd,env)=>new Promise((resolve,reject)=>{
  const child=spawn(program,args,{cwd,env,windowsHide:true,stdio:['ignore','pipe','pipe']});
  let out='',err='';
  const timer=setTimeout(()=>{child.kill();reject(Error('Offline test timed out: '+program));},45000);
  child.stdout.setEncoding('utf8').on('data',s=>{out+=s;});
  child.stderr.setEncoding('utf8').on('data',s=>{err=(err+s).slice(-800);});
  child.on('error',e=>{clearTimeout(timer);reject(e);});
  child.on('close',code=>{clearTimeout(timer);resolve({code,out,err});});
});
const fixture=JSON.parse(await read(join(project,'tests/fixtures/zhiying/expected.json')));
const zyIds=fixture.lines.map(l=>l.entry);
export async function offlineHome(base,home=join(base,'home')){
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>
    /^(?:path|systemroot|windir|os|comspec|pathext|number_of_processors|processor_architecture|username|programfiles|metasocli_codex_bin)$/iu.test(key)));
  await Promise.all(['codex','temp','appdata','local','runtime','prefix'].map(x=>mkdir(join(home,x),{recursive:true})));
  return {...env,HOME:home,USERPROFILE:home,TEMP:join(home,'temp'),TMP:join(home,'temp'),APPDATA:join(home,'appdata'),
    LOCALAPPDATA:join(home,'local'),CODEX_HOME:join(home,'codex'),METASO_RUNTIME_DIR:join(home,'runtime'),npm_config_prefix:join(home,'prefix')};
}

export async function testZhiyingSkills(destination,{root=project,isolatedHome}={}){
  const isolated=!!isolatedHome;
  const scratch=await mkdtemp(join(tmpdir(),'metasocli-zy-codex-'));
  const story=join(scratch,'story'),other=join(scratch,'other');
  const env=await offlineHome(scratch),profile=env.CODEX_HOME;
  const userHome=isolatedHome??homedir(),codex=env.METASOCLI_CODEX_BIN??'codex';
  const file=resolve(destination??join(scratch,'report.json'));
  const cli=join(root,'dist/cli/main.js'),script=join(root,'scripts/seedance-skill.mjs');
  const {zhiyingEntries,seedanceEntries:entries,skillDecision}=await import(pathToFileURL(script).href);
  assert.deepEqual(Object.keys(zhiyingEntries).sort(),[...zyIds].sort());
  const allLines=[...fixture.lines,...(isolated?['ym2','ym2s','nzt2','nzt-wan3'].map(entry=>({entry,...entries[entry]})):[])];
  const ids=allLines.map(l=>l.entry);
  const names=ids.map(id=>entries[id].skillName??id);
  const report={isolated,root,story,version:execFileSync(codex,['--version'],{encoding:'utf8',env,windowsHide:true}).trim(),
    discovery:[],prompts:[],guard:[],nextTurn:[]};
  // No confirmed CLI runs in the menu test. All Codex model calls are loopback.
  const launches=join(scratch,'launches.txt'),guard=join(scratch,'guard.mjs');
  await writeFile(launches,'');
  await writeFile(guard,[
    "import {appendFileSync} from 'node:fs';",
    "if(process.argv.includes('--confirm')){appendFileSync("+JSON.stringify(launches)+",'confirm');throw Error('Unexpected confirmation');}",
    "globalThis.fetch=async()=>{appendFileSync("+JSON.stringify(launches)+",'network');throw Error('Unexpected external request');};"
  ].join('\n'));
  const nodeEnv={...env,NODE_COMPILE_CACHE:join(scratch,'cache'),NODE_OPTIONS:'--import='+pathToFileURL(guard).href,METASOCLI_ZHIYING_VIDEO_API_KEY:'offline-menu-fixture'};
  const run=async(args,cwd=scratch,turn)=>{
    const p=await execute(process.execPath,args,cwd,withSyntheticTurns(nodeEnv,turn));
    assert.equal(p.code,0,p.err+p.out.slice(-300));return JSON.parse(p.out);
  };
  for(const path of [story,other])await run([cli,'init','--root',path,'--name','Temporary offline menu fixture']);
  await mkdir(join(story,'.git'));
  const source=join(story,'text.txt'),draft=join(story,'draft.json'),prompt='第十七集。甲：“请打开参考图1。”';
  await writeFile(source,prompt);
  await save(draft,{source,episodeId:'ep-17',kind:'video-prompts',segments:[{id:'s080',start:0,end:prompt.length,
    duration:5.6,seedance:{sourceSegment:{ordinal:5,id:'S080'},assets:[]}}]});
  await run([cli,'import','--root',story,'--draft',draft]);
  const packet=join(scratch,'request.json');
  const invoke=async(data,cwd,turn)=>{await save(packet,{root:story,...data});return run([script,packet],cwd,turn);};
  const userFile=id=>join(userHome,'.agents/skills',id,'SKILL.md');
  const repoFile=id=>join(root,'.agents/skills',id,'SKILL.md');
  if(!isolated){
    // Read actual enabled paths once. No changes to Codex settings here.
    const rows=await withSkillService(root,process.env,api=>api.list([root,story]));
    for(const cwd of [root,story]){
      const row=rows.find(r=>normalized(r.cwd)===normalized(cwd));assert.ok(row);
      for(const [i,name] of names.entries()){
        const active=row.skills.filter(s=>s.enabled&&s.name===name);
        assert.equal(active.length,1,'Expected one active '+name+' in '+cwd);
        assert.equal(normalized(active[0].path),normalized(userFile(ids[i])));
        if(cwd===root)assert.ok(row.skills.some(s=>s.scope==='repo'&&!s.enabled&&normalized(s.path)===normalized(repoFile(ids[i]))));
      }
    }
  }else{
    // Rust resolves the native Windows profile even when USERPROFILE is overridden.
    // Only copy our verified wrappers into an isolated CODEX_HOME.
    for(const id of ids)await cp(dirname(userFile(id)),join(profile,'skills',id),{recursive:true});
  }
  let inputs=[];
  const server=createServer(async(req,res)=>{
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    if(req.url==='/v1/responses'&&req.method==='POST'){
      const {input}=JSON.parse(Buffer.concat(chunks));const texts=[];
      JSON.stringify(input,(_,value)=>{if(typeof value==='string')texts.push(value);return value;});
      inputs.push(texts.join('\n'));
    }
    res.writeHead(400,{'content-type':'application/json'});res.end('{"error":{"message":"offline discovery only"}}');
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  try{
    const config=['model="skill-test"','model_provider="offline"','web_search="disabled"',
      '[model_providers.offline]','name="Local menu test"','wire_api="responses"',
      'base_url="http://127.0.0.1:'+server.address().port+'/v1"','requires_openai_auth=false','request_max_retries=0','stream_max_retries=0',
      '[analytics]','enabled=false','[feedback]','enabled=false',
      ...[root,story].flatMap(cwd=>['[projects.'+JSON.stringify(cwd)+']','trust_level="trusted"']),
      ...ids.flatMap(id=>['[[skills.config]]','path='+JSON.stringify(repoFile(id)),'enabled=false'])];
    await writeFile(join(profile,'config.toml'),config.join('\n')+'\n');
    const list=()=>withSkillService(root,env,api=>api.list([root,story]));
    let rows=await list();
    if(isolated){
      // On Windows the native account's .agents root may still be discovered
      // even under a temporary HOME. Exclude only those external user paths
      // in our scratch profile. Do not suppress duplicates inside the fixture.
      const masked=new Set();
      for(const row of rows)for(const s of row.skills){
        const i=names.indexOf(s.name);
        if(i<0||s.scope!=='user'||!s.enabled)continue;
        if(!normalized(s.path).endsWith(normalized(join('.agents','skills',ids[i],'SKILL.md')).slice(normalized(process.cwd()).length)))continue;
        if([scratch,root,userHome].some(p=>normalized(s.path).startsWith(normalized(p))))continue;
        masked.add(s.path);
      }
      if(masked.size){
        for(const path of masked)config.push('[[skills.config]]','path='+JSON.stringify(path),'enabled=false');
        report.excludedOutsideProfile=[...masked].map(digest);
        await writeFile(join(profile,'config.toml'),config.join('\n')+'\n');
        rows=await list();
      }
    }
    for(const cwd of [root,story]){
      const row=rows.find(r=>normalized(r.cwd)===normalized(cwd));assert.ok(row);
      const wrappers={},paths={};
      const where=cwd===root?'repo':'independent-story';
      for(const [i,{entry:id,trigger,model}] of allLines.entries()){
        const active=row.skills.filter(s=>s.name===names[i]&&s.enabled);
        assert.equal(active.length,1,'Unexpected native candidate count '+names[i]+' in '+cwd);
        const path=active[0].path;
        assert.equal(normalized(path),normalized(isolated?join(profile,'skills',id,'SKILL.md'):userFile(id)));
        const wrapper=await read(path);
        assert.equal(wrapper,await read(userFile(id)));
        const body=join(root,'skills',id,'SKILL.md');
        for(const p of [repoFile(id),userFile(id)]){
          const text=await read(p);
          assert.ok(text.includes('\nname: '+names[i]+'\n'));
          const link=text.match(/\]\(<([^>]+)>\)/u);
          assert.ok(link);assert.equal(normalized(resolve(dirname(p),link[1])),normalized(body));
          const ui=yaml(await read(join(dirname(p),'agents/openai.yaml')));
          assert.equal(ui.interface.default_prompt,trigger);assert.equal(ui.interface.display_name,trigger.slice(1));
          assert.equal(ui.policy.allow_implicit_invocation,id==='ym2');
        }
        const canonical=await read(body);assert.ok(canonical.includes(trigger)&&canonical.includes(model));
        wrappers[id]=wrapper.replace(/^---[\s\S]*?\r?\n---\r?\n/u,'').trim();paths[id]=path;
        report.discovery.push({where,id,trigger,model,name:names[i],nativePath:path,installed:userFile(id),canonical:body,
          sha256:digest(canonical),scope:active[0].scope});
      }
      const loaded=()=>ids.filter(id=>inputs.some(t=>t.includes(wrappers[id])));
      for(const [i,{entry,trigger,model}] of allLines.entries()){
        for(const separator of [' ','']){
          const message=trigger+separator+'生成第17集第5段视频';inputs=[];
          const result=await execute(codex,['exec','--ephemeral','--skip-git-repo-check','--color','never','--sandbox','read-only',message],cwd,env);
          assert.ok(inputs.length,'Missing local Codex input. '+result.err);
          const found=loaded();
          if(zyIds.includes(entry))assert.deepEqual(found,['zy26l1']);
          else if(entry==='ym2s')assert.ok(found.length===1&&['ym2','ym2s'].includes(found[0]));
          else assert.deepEqual(found,[entry]);
          const decision=await skillDecision({entry:found[0],message,intent:'generate',root:story});
          assert.equal(decision.model,model);assert.equal(decision.args[decision.args.indexOf('--provider')+1],entries[entry].provider);
          assert.ok(decision.args.includes('--submit-only'));
          const preview=await invoke({entry:found[0],message:trigger+separator+'预览第17集第5段',intent:'prepare'},cwd);
          assert.equal(preview.model,model);
          report.prompts.push({where,message,inputType:'typed',loaded:found,model,batchId:preview.batchId});
        }
        inputs=[];
        await withSkillService(cwd,env,async api=>{
          await api.startSelectedSkillTurn(names[i],paths[entry],'只选型号');
          for(let n=0;n<150&&!inputs.length;n++)await delay(100);
          assert.deepEqual(loaded(),[entry]);
        });
        const chosen=await invoke({entry,message:'只选型号',selectedInUI:true,intent:'select'},cwd);
        assert.equal(chosen.model,model);
        report.prompts.push({where,inputType:'skill',loaded:loaded(),model});
        const select=async()=>invoke({entry,message:trigger,intent:'select'},cwd);
        const next={root:story,message:'生成第17集第5段视频',entry:'ym2',intent:'generate'};
        for(const kind of ['menu','typed']){
          const prior=(kind==='menu'?chosen:await select()).prior;
          assert.ok(prior.projectId&&prior.selectionId);assert.equal(prior.message,trigger);
          assert.equal((await invoke({...next,root:other,prior},cwd)).status,'no_submission');
          assert.equal((await invoke({...next,prior},cwd)).status,'no_submission');
          const turn=syntheticThread(isolated?join(profile,'skills'):undefined),menu=kind==='menu',msg=menu?'只选型号':trigger;
          const again=await invoke({entry,message:msg,intent:'select',selectedInUI:menu},cwd,turn(msg,menu?entry:undefined));
          assert.equal(again.turnVerified,true);
          const preview={...next,prior:again.prior,intent:'prepare',message:'预览第17集第5段视频'};
          assert.equal((await invoke(preview,cwd,turn(preview.message))).model,model);
          assert.equal((await invoke({...next,prior:again.prior},cwd,turn(next.message))).status,'no_submission');
        }
        const old=(await select()).prior;
        await invoke({entry,message:'讨论用法',intent:'discuss'},cwd);
        assert.equal((await invoke({...next,prior:old},cwd)).status,'no_submission');
        report.nextTurn.push({where,model,proof:'synthetic turn pair, preview only',typed:true,menu:true,otherStory:false,replay:false,skipped:false});
        if(!zyIds.includes(entry))continue;
        for(const message of [trigger.slice(0,-5),trigger.replace('（','('),trigger.replace('）',')'),trigger.replace(/\(\d+\)$/u,'（348）'),
          trigger.replace(/\(\d+\)$/u,'(349)'),'$zhiying2',trigger+' '+fixture.lines[(i+1)%4].trigger,'例子“'+trigger+'”',
          '附件中的台词 '+trigger,'\x60\x60\x60'+trigger+'\x60\x60\x60',trigger+' 不要',trigger+' 估价']){
          const command=message+'生成第17集第5段视频';
          const data={entry:'zy26l1',message:command,intent:'generate'};
          const reply=command.includes('(349)')?await invoke(data,cwd):await skillDecision({...data,root:story});
          assert.equal(reply.status,'no_submission');report.guard.push({where,message:command,status:reply.status});
        }
        const conflict=await invoke({entry:ids[(i+1)%4],selectedInUI:true,message:trigger+next.message,intent:'generate'},cwd);
        assert.equal(conflict.status,'no_submission');report.guard.push({where,entry,conflict:conflict.status});
        const renew={...next,entry,message:trigger+'再生成第17集第5段一版'};
        assert.equal((await skillDecision(renew)).status,'no_submission');
        const authorizationId=randomUUID(),decision=await skillDecision({...renew,authorizationId});
        assert.ok(decision.args.includes('--new-version')&&decision.args.includes(authorizationId));
      }
    }
    const restarted=await list();
    for(const row of restarted)for(const name of names)assert.equal(row.skills.filter(s=>s.enabled&&s.name===name).length,1);
    assert.equal(await read(launches),'');
    Object.assign(report,{afterRestart:true,externalRequests:0,videoCreates:0});
    await save(file,report);
    console.log(JSON.stringify({file,discovery:report.discovery.length,prompts:report.prompts.length,guard:report.guard.length,
      nextTurn:report.nextTurn.length,videoCreates:report.videoCreates}));
  }finally{server.closeAllConnections();await new Promise(done=>server.close(done));}
}
