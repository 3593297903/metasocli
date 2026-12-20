import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parse as yaml } from 'yaml';
import { seedanceEntries, skillDecision } from './seedance-skill.mjs';
import { withSkillService } from './seedance-codex-skills.mjs';
import { syntheticThread,withSyntheticTurns } from './seedance-turn-fixture.mjs';

process.env.METASO_RUNTIME_DIR=await mkdtemp(join(tmpdir(),'metasocli-entry-runtime-'));
delete process.env.CODEX_THREAD_ID;
if(process.argv[2]==='--zhiying'){
  const {testZhiyingSkills}=await import('./zhiying-skill-smoke.mjs');
  await testZhiyingSkills(process.argv[3]);
  process.exit(0);
}
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const codex = process.env.METASOCLI_CODEX_BIN ?? 'codex';
const wanId='nzt-wan3',discoveryName=id=>seedanceEntries[id].skillName??id;
const ids = ['ycy480sd2','ycy720sd2','yiciyuang2',...(process.argv.includes('--yingman')?['yingman2','ym2','ym2s','nzt2',wanId]:[])];
const scratch = await mkdtemp(join(tmpdir(), 'metasocli-ycy-skill-'));
const story = join(scratch, 'story');
const dispatchStory=join(scratch,'dispatch');
if(ids.includes(wanId)){
  // Keep the full utterance under test. Resolve its real scope offline without
  // executing the resulting command or altering the later submission fixture.
  const {initializeStory,importStory}=await import('../dist/core/project.js');
  await initializeStory(dispatchStory,'Temporary menu scope');
  for(const [episode,ordinals] of [[1,[1,2]],[16,[1]],[17,[5]]]){
    const source=join(dispatchStory,'ep-'+episode+'.txt');
    let text='';
    const segments=ordinals.map(ordinal=>{
      const start=text.length;
      text+='离线演示，窗外树叶轻轻摇晃。';
      return {id:'s0'+ordinal,start,end:text.length,duration:5,seedance:{assets:[]}};
    });
    await writeFile(source,text);
    await importStory(dispatchStory,{episodeId:'ep-'+episode,kind:'video-prompts',source,segments});
  }
}
const dispatch=(entry,message)=>skillDecision({entry,message,intent:'generate',root:dispatchStory});
const profile = join(scratch, 'codex-profile');
await mkdir(profile);
execFileSync(process.execPath, [join(root,'dist/cli/main.js'), 'init', '--root', story, '--name', 'skill discovery fixture'], {windowsHide:true});
const helper = join(root, 'scripts', 'seedance-skill.mjs');
const report = {codex: execFileSync(codex, ['--version'], {encoding:'utf8', windowsHide:true}).trim(), discovery:[], prompts:[], guard:[]};
let responses = [];
let creates = 0, sample;
const videoCalls=[],originals=new Map(),models=new Map();
const server = createServer(async (req,res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if(req.url==='/v1/models'||req.url.startsWith('/v1/generations')){
    assert.equal(req.headers.authorization,'Bearer nzt-installed-fixture');
    const allow=[seedanceEntries.nzt2.model,seedanceEntries[wanId].model];
    if(req.url==='/v1/models')return res.end(JSON.stringify({data:allow.map(id=>({id,type:'video',resolutions:['720p'],aspect_ratios:['9:16'],durations:[5],price:{unit:'per_task'}}))}));
    const sent=req.method==='POST',id=sent?'installed_nzt_'+(++creates):req.url.split('/')[3];
    const model=sent?JSON.parse(Buffer.concat(chunks)).model:models.get(id);
    assert.ok(allow.includes(model));if(sent)models.set(id,model);
    videoCalls.push({method:req.method,path:req.url,model,id});
    if(sent){
      assert.equal(JSON.parse(Buffer.concat(chunks)).model,model);
      originals.set(id,sample);
    }
    assert.ok(originals.has(id));
    if(req.url.endsWith('/content')){res.setHeader('content-type','video/mp4');return res.end(originals.get(id));}
    return res.end(JSON.stringify({id,model,type:'video',status:sent?'queued':'succeeded',cost:412}));
  }
  if(req.url.startsWith('/v1/videos')){
    videoCalls.push({method:req.method,path:req.url});
    if(req.method==='POST')creates++;
    if(sample){
      assert.equal(req.headers.authorization,'Bearer fixture-skill-only');
      const id=req.method==='POST'?'installed_story_'+creates:req.url.split('/')[3];
      if(req.method==='POST'){
        const form=await new Response(Buffer.concat(chunks),{headers:{'content-type':req.headers['content-type']}}).formData();
        models.set(id,form.get('model'));
        originals.set(id,Buffer.concat([sample,Buffer.from([0,0,0,9,102,114,101,101,creates])]));
      }
      videoCalls.at(-1).model=models.get(id);
      assert.ok(originals.has(id));
      if(req.url.endsWith('/content')){res.setHeader('content-type','video/mp4');res.end(originals.get(id));return;}
      res.setHeader('content-type','application/json');
      res.end(JSON.stringify({id,model:models.get(id),status:req.method==='POST'?'queued':'completed'}));return;
    }
  }
  if (req.method === 'POST' && req.url === '/v1/responses') {
    const body = JSON.parse(Buffer.concat(chunks));
    const inputText=[];
    JSON.stringify(body.input,(_k,v)=>{if(typeof v==='string') inputText.push(v);return v;});
    responses.push(inputText.join('\n'));
  }
  res.writeHead(400, {'content-type':'application/json'});
  res.end('{"error":{"message":"Offline request captured; no model or video was called.","type":"invalid_request_error"}}');
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
const origin = 'http://127.0.0.1:'+server.address().port;
const env = {...process.env, CODEX_HOME:profile};
const config = [
  'model="skill-test"', 'model_provider="offline"', 'web_search="disabled"',
  '[model_providers.offline]', 'name="Local skill probe"', 'wire_api="responses"',
  'base_url="'+origin+'/v1"', 'requires_openai_auth=false', 'request_max_retries=0', 'stream_max_retries=0',
  '[analytics]', 'enabled=false', '[feedback]', 'enabled=false',
  ...[root,story].flatMap(cwd => ['[projects.'+JSON.stringify(cwd)+']', 'trust_level="trusted"']),
];
// Replay only the path-based settings into the mock-model profile.
// First verify what the actual installed Codex configuration resolves to.
const installed=await withSkillService(root,process.env,api=>api.list([root,story]));
for(const row of installed){
  for(const id of ids){
    const eligible=row.skills.filter(s=>s.name===discoveryName(id) && s.enabled);
    const file=join(homedir(),'.agents','skills',id,'SKILL.md');
    assert.equal(eligible.length,1,'Unexpected active entry count for '+id+' in '+row.cwd);
    assert.equal(resolve(eligible[0].path).toLowerCase(),file.toLowerCase());
    if(row.cwd===root){
      const repo=row.skills.find(s=>s.name===discoveryName(id) && s.scope==='repo');
      assert.ok(repo && !repo.enabled,'Expected duplicate repository registration disabled: '+id);
      config.push('[[skills.config]]','path = '+JSON.stringify(repo.path),'enabled = false');
    }
  }
}
await writeFile(join(profile, 'config.toml'), config.join('\n')+'\n');
function processOutput(cmd, args, cwd, customEnv=env) {
  return new Promise((done, reject) => {
    const p = spawn(cmd, args, {cwd, env:customEnv, windowsHide:true, stdio:['ignore','pipe','pipe']});
    let out='', err='';
    p.stdout.on('data', b => { out+=b.toString(); });
    p.stderr.on('data', b => { err=(err+b.toString()).slice(-3000); });
    const timer = setTimeout(() => { p.kill(); reject(Error('Timed out: '+cmd)); }, 30000);
    p.once('error', err => {clearTimeout(timer); reject(err);});
    p.once('exit', code => {
      clearTimeout(timer);
      p.stdout.destroy(); p.stderr.destroy();
      done({code, out, err});
    });
  });
}
try {
  const rows=await withSkillService(root,env,api=>api.list([root,story]));
  for(const cwd of [root,story]){
    const row=rows.find(r=>resolve(r.cwd)===resolve(cwd));
    assert.ok(row,'Missing discovery result for '+cwd);
    const bodies=[];
    for(const id of ids) {
      const entry=row.skills.find(s=>s.enabled && s.name===discoveryName(id));
      assert.ok(entry,'Missing '+id+' in '+cwd);
      const path=entry.path ?? entry.skillPath;
      const dir=dirname(path);
      const expected=join(homedir(),'.agents','skills',id,'SKILL.md');
      assert.equal(resolve(path).toLowerCase(),resolve(expected).toLowerCase());
      const ui=yaml(await readFile(join(dir,'agents','openai.yaml'),'utf8'));
      const display=seedanceEntries[id].trigger.slice(1);
      assert.equal(ui.policy.allow_implicit_invocation,id==='ym2');assert.equal(ui.interface.display_name,display);
      if(['ym2','ym2s','nzt2',wanId].includes(id))assert.equal(ui.interface.default_prompt,seedanceEntries[id].trigger);
      const wrapper=await readFile(path,'utf8');
      const link=wrapper.match(/\]\(<(.+?)>\)/u);
      const canonical=resolve(dir,link[1]);
      assert.equal(canonical,join(root,'skills',id,'SKILL.md'));
      const body=await readFile(canonical,'utf8');
      assert.match(body,new RegExp('^name: '+discoveryName(id)+'$','m'));
      if(id==='yiciyuang2'||id==='yingman2'){
        const flatten=text=>text.trim().replace(/\]\(<?[^)]+?>?\)/gu,'](link)');
        for(const registered of [path,join(root,'.agents','skills',id,'SKILL.md')]){
          const full=await readFile(registered,'utf8');
          const heading=id==='yingman2'?'# 萤漫 Seedance 2.5 剧本准备':'# 创艺坊 Seedance 2.5 剧本准备';
          const start=full.indexOf(heading);
          assert.ok(start>=0);
          assert.equal(flatten(full.slice(start)),flatten(body.slice(body.indexOf(heading))));
          for(const match of full.matchAll(/\]\(<([^>]+)>\)/gu)) await access(resolve(dirname(registered),match[1]));
        }
      }
      bodies.push(wrapper.replace(/^---[\s\S]*?\r?\n---\r?\n/u,'').trim());
      report.discovery.push({cwd:cwd===root?'repo':'independent-story',id,name:discoveryName(id),display,scope:entry.scope,path,canonical,bodySha256:createHash('sha256').update(body).digest('hex')});
    }
    for(const [message,index] of [
      ['$ycy480sd2.5 生成第2集第3、5段',0], ['$ycy720sd2.5 生成第3集',1],
      ['$ycy480sd2.50 生成第2集',0], ['生成第2集',-1],
      ['$yiciyuang2.5cli 按这份剧本准备第1到3集',2], ['$yiciyuang2.5cl 生成第2集',2],
      ['$yiciyuang2.5cli',2],
      ['$nzt-wan3-720p9:16(68) 生成第17集第5段',7],['$nzt-wan3-720p9:16(68)生成第17集第5段',7],
      ['$nzt-wan3-720p9:16(69)生成第17集第5段',7],
      ['$nzt2.5gouzi720pi9:16(398) 生成第1集第1段',6], ['$nzt2.5gouzi720pi9:16(398)生成第1集第2段',6],
      ['$yingman2.5sd 准备第16集',3], ['$ym2.5sd720p9:16 生成第16集第1段',4],
      ['$ym2.5sd720p9:160 生成第16集第1段',4], ['$ym2.5sd720p9:16:s 生成第17集第5段',5],
    ]) {
      if(index>=ids.length)continue;
      responses=[];
      const call=await processOutput(codex,['exec','--ephemeral','--skip-git-repo-check','--color','never','--sandbox','read-only',message],cwd);
      assert.ok(responses.length,'Local Codex request not observed. '+call.err);
      const got=bodies.map((s,i)=>responses.some(payload=>payload.includes(s))?ids[i]:null).filter(Boolean);
      const matchedPaths=responses.flatMap(payload=>payload.match(/<path>[^<]*ycy[^<]*<\/path>|\[[^\]]+\]\(<[^>]*ycy[^>]*>\)/gu)??[]);
      const snippets=responses.flatMap(s=>s.split('\n').filter(t=>/ycy/i.test(t)).map(t=>t.slice(0,170)).slice(-12));
      const sources=row.skills.filter(s=>ids.map(discoveryName).includes(s.name)).map(s=>[s.name,s.scope]);
      let selectedModel;
      if(ids[index]===wanId){
        assert.deepEqual(got,[wanId]);
        const choice=await dispatch(wanId,message);
        if(message.includes('(69)'))assert.equal(choice.status,'no_submission');
        else {selectedModel=choice.model;assert.equal(selectedModel,seedanceEntries[wanId].model);}
      }else if(ids[index]==='nzt2'){
        assert.deepEqual(got,['nzt2']);
        selectedModel=(await dispatch(got[0],message)).model;
        assert.equal(selectedModel,seedanceEntries.nzt2.model);
      }else if(index===5||message.startsWith('$ym2.5sd720p9:16 ')){
        assert.equal(got.length,1);assert.ok(['ym2','ym2s'].includes(got[0]));
        selectedModel=(await dispatch(got[0],message)).model;
        assert.equal(selectedModel,seedanceEntries[ids[index]].model);
      }else assert.deepEqual(got,index===-1?[]:[ids[index]],'Wrong loaded Skill for '+message+' at '+cwd+'; links='+JSON.stringify(matchedPaths)+' snippets='+JSON.stringify(snippets)+' sources='+JSON.stringify(sources));
      report.prompts.push({cwd:cwd===root?'repo':'independent-story',message,loaded:got,selectedModel,...(index===2?{fullBodyInModelInput:true}:{})});
    }
    responses=[];
    for(const id of ['ym2','ym2s','nzt2',wanId].filter(id=>ids.includes(id))){
      responses=[];
      const message='只选型号',entry=row.skills.find(s=>s.enabled&&s.name===discoveryName(id));
      await withSkillService(cwd,env,async api=>{
        await api.startSelectedSkillTurn(discoveryName(id),entry.path,message);
        for(let i=0;i<150&&!responses.length;i++)await delay(100);
        const loaded=ids.filter((_,i)=>responses.some(payload=>payload.includes(bodies[i])));
        assert.deepEqual(loaded,[id]);
        const result=await skillDecision({entry:id,message,intent:'select',selectedInUI:true});
        assert.equal(result.model,seedanceEntries[id].model);
        report.prompts.push({cwd:cwd===root?'repo':'independent-story',inputType:'skill',message,loaded,selectedModel:result.model});
      });
    }
    responses=[];
    const id='yiciyuang2';
    const message='请准备这份独立剧本第一集';
    const entry=row.skills.find(s=>s.enabled && s.name===discoveryName(id));
    await withSkillService(cwd,env,async api=>{
      await api.startSelectedSkillTurn(discoveryName(id),entry.path,message);
      const sawBody=()=>responses.some(text=>text.includes('seedance checklist --root <story> --episode <id>'));
      for(let i=0;i<150 && !responses.length;i++) await delay(100);
      assert.ok(responses.length,'No request for native selected Skill event');
      assert.ok(sawBody(),'Native selection did not inject the full story Skill');
      const loaded=ids.filter((_,i)=>responses.some(payload=>payload.includes(bodies[i])));
      assert.deepEqual(loaded,[id]);
      report.prompts.push({cwd:cwd===root?'repo':'independent-story',inputType:'skill',message,loaded,fullBodyInModelInput:true});
    });
  }

  // Trace a real child CLI launch, if any. The only fetch destination for a
  // video create is our in-process HTTP collector (including accidental calls).
  const preload=join(scratch,'guard.mjs'), launches=join(scratch,'launches.jsonl');
  await writeFile(launches,'');
  await writeFile(preload,`
    import {appendFileSync} from 'node:fs';
    import {resolve} from 'node:path';
    if(process.argv[1] && resolve(process.argv[1])===${JSON.stringify(join(root,'dist','cli','main.js'))})
      appendFileSync(${JSON.stringify(launches)},JSON.stringify(process.argv.slice(2))+'\\n');
    const fetchLocal=globalThis.fetch;
    globalThis.fetch=(input,init)=>fetchLocal(${JSON.stringify(origin)}+new URL(input instanceof Request ? input.url : input).pathname,init);
  `);
  const testEnv={...env,NODE_OPTIONS:'--import='+pathToFileURL(preload).href,METASOCLI_IMAGE_API_KEY:'offline-skill-test'};
  const base={entry:ids[0],root:story,episodes:['ep-2']};
  for(const [message,intent,status,entry=ids[0],selectedInUI=false] of [
    ['$ycy480sd2.5','select','model_selected'], ['$ycy480sd2.5','generate','model_selected'],
    ['$ycy480sd2.50 生成第2集','generate','no_submission'],
    ['讨论示例 “$ycy480sd2.5 生成第2集”','generate','no_submission'],
    ['可以用 $ycy480sd2.5 生成第2集吗？','generate','no_submission'],
    ['用法里写的 $ycy480sd2.5 生成第2集是什么意思？','generate','no_submission'],
    ['$ycy480sd2.5 不要生成第2集','generate','no_submission'],
    ['如果用 $ycy480sd2.5 生成第2集要多少钱？','generate','no_submission'],
    ['$ycy480sd2.5 只看状态','status','no_submission'], ['$ycy720sd2.5 生成第2集','generate','no_submission'],
    ['$nzt-wan3-720p9:16(68)','select','model_selected',wanId],
    ['$nzt-wan3-720p9:16(69)生成第1集','generate','no_submission',wanId],
    ['$nzt-wan3-720p9:16生成第1集','generate','no_submission',wanId],
    ['$nzt2.5gouzi720pi9:16(398)','select','model_selected','nzt2'],
    ['$nzt2.5gouzi720pi9:16(398)X生成第1集','generate','no_submission','nzt2'],
    ['$nzt2.5tt720p9:16(350) 生成第1集','generate','no_submission','nzt2'],
    ['$yingman2.5sd','select','prepare_story','yingman2'],
    ['$ym2.5sd720p9:16','generate','model_selected','ym2'],
    ['$ym2.5sd720p9:16:s','select','model_selected','ym2s'],
    ['$ym2.5sd720p9:16:s','select','model_selected','ym2'],
    ['$ym2.5sd720p9:16:s 生成第2集','generate','no_submission','ym2',true],
    ['$ym2.5sd720p9:16:S 生成第2集','generate','no_submission','ym2'],
    ['$ym2.5sd720p9:16:s2 生成第2集','generate','no_submission','ym2s'],
    ['$ym2.5sd720p9:160 生成第2集','generate','no_submission','ym2',true],
    ['$ym2.5sd720p9：16 生成第2集','generate','no_submission','ym2',true],
    ['$ym2.5sd720p9:16 不生成第2集','generate','no_submission','ym2',true],
    ['$yiciyuang2.5cli','select','prepare_story','yiciyuang2'],
    ['$yiciyuang2.5cli 请按24秒和12张图准备第2集','prepare','prepare_story','yiciyuang2'],
    ['按原镜段准备第2集','prepare','prepare_story','yiciyuang2',true],
    ['$yiciyuang2.5 生成第2集','generate','no_submission','yiciyuang2'],
    ['$yiciyuang2.5cli0 生成第2集','generate','no_submission','yiciyuang2',true],
    ['$yiciyuang2.5cl 生成第2集','generate','no_submission','yiciyuang2'],
    ['解释“$yiciyuang2.5cli 生成第2集”','generate','no_submission','yiciyuang2'],
    ['$yiciyuang2.5cli 怎么用？','discuss','no_submission','yiciyuang2'],
    ['$yiciyuang2.5cli 生成第2集','generate','video_entry_required','yiciyuang2'],
    ['$yiciyuang2.5cli 生成第2集','generate','no_submission','ycy720sd2'],
  ]){
    const packet=join(scratch,'request.json');
    await writeFile(packet,JSON.stringify({...base,message,intent,entry,selectedInUI}));
    const out=await processOutput(process.execPath,[helper,packet],story,testEnv);
    assert.equal(out.code,0,out.err);assert.equal(JSON.parse(out.out).status,status);
    assert.equal(await readFile(launches,'utf8'),'');assert.equal(creates,0);
    report.guard.push({message,entry,selectedInUI,status,cliLaunches:0,videoCreates:creates});
  }
  const pending={...base,prior:{root:story,message:'$ycy480sd2.5'},message:'麻烦把第二集做成视频',intent:'generate'};
  assert.deepEqual((await skillDecision(pending)).args,
    ['video','run','--root',story,'--model','seedance-2.5-i30-a10-v10-noface-v2-480p','--episodes','ep-2','--confirm']);
  assert.equal((await skillDecision({...pending,root})).status,'no_submission');
  assert.equal((await skillDecision({...pending,message:'请生成第二集，不要生成第三集'})).status,'run');
  if(ids.includes('ym2')){
    const registered=report.discovery.find(r=>r.cwd==='independent-story'&&r.id==='ym2');
    const installedHelper=resolve(dirname(registered.canonical),'../../scripts/seedance-skill.mjs');
    const cli=join(root,'dist/cli/main.js'),source=join(story,'actual-prompts.txt'),draft=join(story,'actual-draft.json');
    const prompt='甲：“请打开参考图1。”';
    await writeFile(source,prompt);
    await writeFile(draft,JSON.stringify({episodeId:'ep-1',source,kind:'video-prompts',segments:[
      {id:'s01',start:0,end:prompt.length,duration:5,seedance:{assets:[]}}]}));
    const env={...testEnv,METASO_RUNTIME_DIR:join(scratch,'ym-runtime'),METASOCLI_YINGMAN_VIDEO_API_KEY:'fixture-skill-only',METASOCLI_NZT_VIDEO_API_KEY:'nzt-installed-fixture'};
    const turn=syntheticThread();
    const checked=async(args,current)=>{
      const p=await processOutput(process.execPath,args,story,withSyntheticTurns(env,current));assert.equal(p.code,0,p.out+p.err);return JSON.parse(p.out);
    };
    await checked([cli,'import','--root',story,'--draft',draft]);
    const ff=process.env.METASOCLI_FFMPEG??'ffmpeg',file=join(scratch,'installed-sample.mp4');
    execFileSync(ff,['-nostdin','-v','error','-f','lavfi','-i','color=s=720x1280:r=2:d=5','-c:v','libx264','-threads','2',file],{windowsHide:true});
    sample=await readFile(file);
    const send=async(entry,message,intent,extra={})=>{
      const path=join(scratch,'current-turn.json');await writeFile(path,JSON.stringify({root:story,entry,message,intent,...extra}));
      return checked([installedHelper,path],turn(message,extra.selectedInUI?entry:undefined));
    };
    const selected=await send('yingman2','$yingman2.5sd 按这些原文准备故事','prepare');
    assert.equal(selected.status,'prepare_story');
    const submitted=await send('ym2','生成第一集第一段视频','generate');assert.equal(submitted.accepted,1);assert.equal(videoCalls.length,1);
    const out=await send('ym2','取回第一集第一段','collect');
    const digest=id=>createHash('sha256').update(originals.get(id)).digest('hex');
    assert.equal(out.segments[0].output.sha256,digest(out.segments[0].taskId));
    await send('ym2','取回第一集第一段','collect');
    assert.deepEqual(videoCalls.map(r=>r.method),['POST','GET','GET']);
    const tasks=[out.segments[0].taskId];
    for(const name of ['B','C']){
      const text=prompt+' '+name;await writeFile(source,text);
      await writeFile(draft,JSON.stringify({episodeId:'ep-1',source,kind:'video-prompts',segments:[
        {id:'s01',start:0,end:text.length,duration:5,seedance:{assets:[]}}]}));
      await checked([cli,'import','--root',story,'--draft',draft,'--replace']);
      const pick=await send('ym2s','$ym2.5sd720p9:16:s','select');
      assert.equal(pick.message,'已选 720p 竖屏按秒');
      const batch=name==='B'?await send('ym2','生成第一集第一段视频','generate',{prior:pick.prior}):
        await send('ym2','$ym2.5sd720p9:16:s 生成第一集第一段视频','generate');
      tasks.push(batch.segments[0].taskId);
    }
    assert.deepEqual([...models.values()],['seedance-2.5-max','guan-seedance-2.5','guan-seedance-2.5']);
    const before=creates;
    const latest=await send('ym2','取回第一集第一段视频','collect');
    assert.equal(latest.segments[0].taskId,tasks[2]);assert.equal(latest.reminders[0].taskId,tasks[1]);
    const named=await send('ym2','取回第一集第一段的第二版','collect');
    assert.equal(named.segments[0].taskId,tasks[1]);assert.equal(creates,before);
    for(const result of [latest,named])assert.equal(result.segments[0].output.sha256,digest(result.segments[0].taskId));
    const count=videoCalls.length;await send('ym2','取回第一集第一段','collect');assert.equal(videoCalls.length,count);
    const tt=[];
    for(const id of ['nzt2',wanId])for(const ui of [false,true]){
      const text=prompt+' '+id+' '+Number(ui);await writeFile(source,text);
      await writeFile(draft,JSON.stringify({episodeId:'ep-1',source,kind:'video-prompts',segments:[
        {id:'s01',start:0,end:text.length,duration:5,seedance:{assets:[]}}]}));
      await checked([cli,'import','--root',story,'--draft',draft,'--replace']);
      const sent=await send(id,(ui?'':seedanceEntries[id].trigger)+'生成第一集第一段','generate',ui?{selectedInUI:true}:{});
      assert.equal(sent.accepted,1);assert.equal(sent.provider,'nzt');
      const at=creates,got=await send('ym2','取回第一集第一段','collect');
      assert.equal(got.segments[0].taskId,sent.segments[0].taskId);assert.equal(got.segments[0].output.sha256,digest(got.segments[0].taskId));assert.equal(creates,at);
      assert.equal(models.get(sent.segments[0].taskId),seedanceEntries[id].model);
      tt.push({id,model:sent.model,ui,taskId:got.segments[0].taskId,hash:got.segments[0].output.sha256});
    }
    report.gouzi=tt.filter(r=>r.id==='nzt2');report.wan3=tt.filter(r=>r.id===wanId);
    report.independentConversation={story,selected,submitted:submitted.segments[0].operationId,tasks,
      copies:[out,latest,named].map(r=>r.segments[0]),videoCalls,repeatRequests:0,collectionPosts:0};
  }
  const fixtureHome=join(scratch,'isolated-owner');
  const fixtureEnv={...env,USERPROFILE:fixtureHome,HOME:fixtureHome};
  const homedirProbe=await processOutput(process.execPath,['-p','require("node:os").homedir()'],scratch,fixtureEnv);
  assert.equal(resolve(homedirProbe.out.trim()),fixtureHome);
  const foreign=join(fixtureHome,'.agents','skills','yiciyuang2');
  await mkdir(join(foreign,'agents'),{recursive:true});
  const ownerText='local owner contents\n';
  await writeFile(join(foreign,'SKILL.md'),ownerText);
  const conflict=await processOutput(process.execPath,[join(root,'scripts','install-seedance-skills.mjs'),'--user'],root,fixtureEnv);
  assert.notEqual(conflict.code,0);
  assert.match(conflict.err,/Existing entry differs/u);
  assert.equal(await readFile(join(foreign,'SKILL.md'),'utf8'),ownerText);
  report.ownership={foreignEntryPreserved:true};
  const destination=process.argv.slice(2).find(x=>!x.startsWith('--'));
  const file=destination?resolve(destination):join(scratch,'report.json');
  await writeFile(file,JSON.stringify({...report,videoCreates:creates},null,2)+'\n');
  console.log(JSON.stringify({file,discovery:report.discovery.length,prompts:report.prompts.length,guard:report.guard.length,videoCreates:creates}));
} finally {
  server.closeAllConnections();
  await new Promise(done=>server.close(done));
}
