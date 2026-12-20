// Run only with "zhiying-smoke.mjs <isolated-dir> selection". Real Skill and
// CLI child processes, localhost HTTP for Codex and all three video providers.
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {createServer} from 'node:http';
import {cp,mkdir,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {seedanceEntries} from './seedance-skill.mjs';
import {syntheticThread} from './seedance-turn-fixture.mjs';
import {withSkillService} from './seedance-codex-skills.mjs';
import {offlineHome} from './zhiying-skill-smoke.mjs';

const entries=['ym2','ym2s','nzt2','nzt-wan3','zy26l1','zy26l3','zy25l1','zy25l2'];
const lines=entries.map(entry=>({entry,...seedanceEntries[entry]}));
const hash=text=>createHash('sha256').update(text).digest('hex');
const command='生成第1集第1段视频';
async function native(work,run){
  const cwd=join(work,'offline-host');
  await mkdir(join(cwd,'.git'),{recursive:true});
  const env=await offlineHome(cwd),home=env.CODEX_HOME;
  const requests=[];
  let hold=false,release;
  const server=createServer(async(req,res)=>{
    for await(const _ of req){}
    requests.push([req.method,req.url]);
    res.writeHead(200,{'content-type':'text/event-stream'});
    res.write('data: {"type":"response.created","response":{"id":"fixture"}}\n\n');
    if(hold&&req.url==='/v1/responses')await new Promise(done=>{release=done;});
    res.end('data: {"type":"response.completed","response":{"id":"fixture","status":"completed","output":[]}}\n\n');
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  try{
    await writeFile(join(home,'config.toml'),['model="skill-test"','model_provider="offline"','web_search="disabled"',
      '[model_providers.offline]','name="Local menu test"','wire_api="responses"',
      'base_url="http://127.0.0.1:'+server.address().port+'/v1"','requires_openai_auth=false','request_max_retries=0','stream_max_retries=0',
      '[analytics]','enabled=false','[feedback]','enabled=false',
      '[projects.'+JSON.stringify(cwd)+']','trust_level="trusted"'].join('\n'));
    for(const id of entries)await cp(resolve('skills',id),join(home,'skills',id),{recursive:true});
    await withSkillService(cwd,env,async api=>{
      const [row]=await api.list([cwd]);
      const threadId=await api.startConversation();
      const advance=async(text,entry,during)=>{
        const input=[];
        hold=!!during;
        if(entry){
          const name=seedanceEntries[entry].skillName??entry;
          const path=join(home,'skills',entry,'SKILL.md');
          assert.ok(row.skills.some(s=>s.enabled&&s.name===name&&resolve(s.path)===resolve(path)),name);
          input.push({type:'skill',name,path});
        }
        input.push({type:'text',text});
        const turn=await api.startTurn(threadId,input);
        for(let n=0;n<100;n++){
          const [t,previous]=await api.recentTurns(threadId);
          if(t?.id===turn&&(t.status==='completed'||hold&&release&&t.status==='inProgress')){
            const users=t.items.filter(x=>x.type==='userMessage');
            assert.equal(users.length,1);
            assert.equal(users[0].content.find(x=>x.type==='text').text,text);
            if(entry)assert.equal(users[0].content.find(x=>x.type==='skill').path,input[0].path);
            const result={host:{nativeHost:{...env,CODEX_THREAD_ID:threadId}},proof:{thread:hash(threadId),current:hash(turn),status:t.status,
              previous:previous&&hash(previous.id),nativeSelection:entry}};
            if(t.status==='completed'){
              assert.equal(hold,false);
              return result;
            }
            try{await during(result);}finally{hold=false;release();release=undefined;}
          }
          await wait(100);
        }
        throw Error('Local Codex did not persist the synthetic user turn');
      };
      await run(advance);
    });
    assert.ok(requests.length>0);
  }finally{server.closeAllConnections();await new Promise(done=>server.close(done));}
}

export async function runSelection(kit){
  const {test,say,events,launch,write,work}=kit;
  const checks=[];
  let item;
  const run=(id,fn)=>test('selection',id,async()=>{
    item=id;
    try{await fn();}finally{await write('selection.json',checks);}
  });
  const inspect=async(f,line,action,expected,message,intent='generate',extra={},host={},proof={})=>{
    const start=events().length;
    const reply=await say(f,message,intent,extra,host);
    const calls=events().slice(start),sent=calls.filter(r=>r.kind==='create');
    checks.push({item,entry:line.entry,action,message,status:reply.status,reason:reply.reason,selected:reply.model,
       selection:reply.prior&&hash(reply.prior.selectionId),turnVerified:reply.turnVerified,proof,
       requests:calls.map(x=>x.at),creates:sent.length,accepted:reply.accepted??0,
       observed:sent.map(x=>({platform:x.platform,path:x.path,model:x.fields.model,task:x.id}))});
    if(expected==='create'){
      assert.equal(reply.accepted,1,JSON.stringify(reply).slice(0,480));
      assert.equal(sent.length,1);
      assert.equal(sent[0].fields.model,line.model);
      assert.equal(sent[0].platform,({yingman:'ym',nzt:'nzt',zhiying:'zy'})[line.provider]);
      assert.equal(reply.segments.length,1);assert.equal(reply.segments[0].segmentId,'s01');
      assert.equal(reply.segments[0].taskId,sent[0].id);
    }else{
      assert.equal(calls.length,0,action);
      if(expected==='preview')assert.equal(reply.model,line.model);
      else assert.equal(reply.status,expected,action);
    }
    return reply;
  };
  const deny=(f,line,label,extra={},turn)=>inspect(f,line,label,'no_submission',command,'generate',{entry:'yingman2',...extra},{turn});
  const pick=(f,line,turn)=>inspect(f,line,'select','model_selected',line.trigger,'select',{}, {turn:turn(line.trigger)});
  await run('S1-01',()=>native(work,async advance=>{
    for(const line of lines){
      for(const gap of ['',' ']){
        const f=await launch([{},{}],line.entry+(gap?'space':'tight'));
        await inspect(f,line,'hand','create',line.trigger+gap+command,'generate',{entry:'yingman2'});
      }
      const f=await launch([{},{}],line.entry+'menu');
      const {host,proof}=await advance(command,line.entry);
      await inspect(f,line,'native-click','create',command,'generate',{entry:line.entry,selectedInUI:true},host,proof);
    }
  }));
  await run('S1-02',async()=>{
    const f=await launch([{images:1}]);
    for(const line of lines){
      const t=line.trigger;
      await inspect(f,line,'selection','model_selected',t,'select');
      await inspect(f,line,'preview','preview',t+'预览第1集','prepare');
      const wrong=t.includes('(')?t.replace('(','（'):t.replace(':','：');
      const suffix=t.includes('(')?t.replace(/\(\d+\)$/u,'(999)'):t+':bad';
      for(const text of [wrong,suffix,t+lines[(entries.indexOf(line.entry)+1)%8].trigger,
        '附件引文“'+t+'”','讨论 '+t,t+'不要',t+'估价',t+'查看状态']){
        await inspect(f,line,'negative','no_submission',text+command,'generate',{entry:'yingman2'});
      }
      await deny(f,line,'unverified-click',{entry:line.entry,selectedInUI:true});
    }
  });
  await run('S1-03',async()=>{
    const f=await launch([{}]);
    for(const line of lines.slice(1)){
      const turn=syntheticThread();
      for(const alt of ['missing','wrong']){
        const {prior}=await pick(f,line,turn);
        await deny(f,line,alt,alt==='missing'?{}:{prior:{root:f.root,projectId:prior.projectId,message:lines[0].trigger}},turn(command));
        await deny(f,line,'repeat-without-prior',{},turn(command));
      }
    }
  });
  await run('S1-04',()=>native(work,async advance=>{
    const other=await launch([{}],'other');
    for(const line of lines){
      const f=await launch([{}],line.entry);
      const a=await advance(line.trigger);
      const selection=await inspect(f,line,'native-select','model_selected',line.trigger,'select',{},a.host,a.proof);
      assert.equal(selection.turnVerified,true);
      const b=await advance(command);
      assert.equal(a.proof.current,b.proof.previous);
      const prior={prior:selection.prior,entry:'yingman2'};
      await inspect(f,line,'adjacent','create',command,'generate',prior,b.host,b.proof);
      await inspect(f,line,'replay','no_submission',command,'generate',prior,b.host,b.proof);
      const g=await launch([{}],line.entry+'-negative');
      const turn=syntheticThread();
      const wrong=await pick(g,line,turn);
      await deny(g,line,'wrong-id',{prior:{...wrong.prior,selectionId:randomUUID()}},turn(command));
      const old=await pick(g,line,turn);
      await inspect(g,line,'expired','no_submission',command,'generate',{prior:old.prior},{turn:turn(command),offset:3600000});
      const skipped=await pick(g,line,turn);
      turn('不调用脚本的普通对话');
      await deny(g,line,'skipped',{prior:skipped.prior},turn(command));
      const crossed=await pick(g,line,turn);
      await deny(other,line,'other-story',{prior:crossed.prior},turn(command));
      await deny(g,line,'return-to-original',{prior:crossed.prior},turn(command));
      const stale=await pick(g,line,turn);
      await deny(g,line,'restart-no-context',{prior:stale.prior});
    }
  }));
  await run('S1-05',async()=>{
    for(const [i,line] of lines.entries()){
      const f=await launch([{}],line.entry);
      const a=syntheticThread(),b=syntheticThread(),other=lines[(i+1)%8];
      const x=await pick(f,line,a),y=await pick(f,other,b);
      const foreign=b(command);
      await deny(f,line,'second-session',{prior:x.prior},foreign);
      const opts={turn:a(command)},before=events().length;
      const out=await Promise.all([1,2].map(()=>say(f,command,'generate',{prior:x.prior},opts)));
      assert.deepEqual(out.map(x=>x.accepted??0).sort(),[0,1]);
      assert.equal(out.filter(x=>x.status==='no_submission').length,1);
      const posts=events().slice(before).filter(x=>x.kind==='create');
      assert.deepEqual(posts.map(x=>x.fields.model),[line.model]);
      checks.push({item,entry:line.entry,action:'concurrent',creates:posts.length,accepted:1,
        requests:posts.map(x=>x.at),sessions:[opts.turn,foreign].map(t=>hash(JSON.stringify(t.CODEX_THREAD_ID))),
        selections:[x,y].map(p=>hash(p.prior.selectionId)),statuses:out.map(x=>x.status)});
      const g=await launch([{}],line.entry+'-override');
      const older=await pick(g,other,a);
      await inspect(g,line,'click-conflict','no_submission',line.trigger+command,'generate',
        {entry:other.entry,selectedInUI:true},{turn:a(line.trigger+command,other.entry)});
      await inspect(g,line,'override','create',line.trigger+command,'generate',{entry:'yingman2',prior:older.prior},{turn:a(line.trigger+command)});
    }
  });
  await run('S1-06',async()=>{
    const f=await launch([{}]);
    const a=syntheticThread(),b=syntheticThread();
    await pick(f,lines[1],a);
    await inspect(f,lines[0],'default','create',command,'generate',{entry:'yingman2'},{turn:b(command)});
    await deny(f,lines[1],'still-protected',{},a(command));
  });
  await run('S1-03-extra',async()=>{
    const f=await launch([{}]),turn=syntheticThread();
    const line=lines[5],message='$yingman2.5sd '+command;
    const {prior}=await pick(f,line,turn);
    await inspect(f,line,'preparation-is-not-a-line','no_submission',message,'generate',
      {entry:'yingman2',prior},{turn:turn(message)});
    await deny(f,line,'preparation-does-not-reenable-default',{},turn(command));
  });
  await run('S1-04-extra',()=>native(work,async advance=>{
    const f=await launch([{}]),line=lines[1];
    const a=await advance('只选型号',line.entry);
    const choice=await inspect(f,line,'native-menu-select','model_selected','只选型号','select',
      {entry:line.entry,selectedInUI:true},a.host,a.proof);
    assert.equal(choice.turnVerified,true);
    const b=await advance(command);
    assert.equal(a.proof.current,b.proof.previous);
    await inspect(f,line,'native-menu-adjacent','create',command,'generate',
      {entry:'yingman2',prior:choice.prior},b.host,b.proof);
    const c=await advance(line.trigger);
    const again=await inspect(f,line,'native-select','model_selected',line.trigger,'select',{},c.host,c.proof);
    assert.equal(again.turnVerified,true);
    const interruption=await advance('跳轮，中间没有调用 Skill。');
    const d=await advance(command);
    assert.equal(interruption.proof.current,d.proof.previous);
    await inspect(f,line,'native-skipped','no_submission',command,'generate',
      {entry:'yingman2',prior:again.prior},d.host,d.proof);
  }));
  // Keep both local model responses open while independent Skill processes
  // read the active thread from Codex. Neither call supplies the turn ids.
  await run('S1-04-live',()=>native(work,async advance=>{
    const f=await launch([{}]),line=lines[5];
    let prior;
    const a=await advance('只选型号',line.entry,async({host,proof})=>{
      const result=await inspect(f,line,'in-progress-click','model_selected','只选型号','select',
        {entry:line.entry,selectedInUI:true},host,proof);
      assert.equal(result.turnVerified,true);prior=result.prior;
    });
    await advance(command,undefined,async({host,proof})=>{
      assert.equal(a.proof.current,proof.previous);
      await inspect(f,line,'in-progress-adjacent','create',command,'generate',{entry:'yingman2',prior},host,proof);
    });
  }));
}
