import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { batchAttempt, batchAuthorized, initial, prepare, receipt, save, savedAcceptance, seedOperation,
  seedPath, taskIndex, type State } from '../src/seedance/store.js';
import { recoverYingmanHistory } from '../src/seedance/run.js';
import { importStory, initializeStory } from '../src/core/project.js';
import { readJson, writeJson } from '../src/storage/io.js';
import { type Request } from '../src/seedance/request.js';
import { sha256Hex } from '../src/storage/canonical.js';
import { ZhiyingClient, verifyZyTask, zyBalance, zyCapability } from '../src/zhiying/client.js';
import { zyDispatchKey, type ZyModel } from '../src/zhiying/models.js';
import { zyFileLimit, checkZyDurations, checkZyFiles, uploadZyFile } from '../src/zhiying/media.js';
import { api } from '../src/zhiying/transport.js';
import { loadZhiyingApiKey, saveZhiyingApiKey, zhiyingCredentialStatus } from '../src/zhiying/credentials.js';

const full26='seedance-2.6-line1',special26='seedance-2.6-line3',full25='sd-2.5-fullblood-line1',special25='sd-2.5-fullblood-line2';
const key='mock-credential-'+randomUUID(),id='video_sd26l3_'+('a'.repeat(24)),endpoint='https://zhiyingai.org/v1/seedance26-line3/generations';
const originalFetch=globalThis.fetch;
const dirs:string[]=[];
async function temp(){
  const root=await mkdtemp(join(tmpdir(),'metasocli-zy-api-'));dirs.push(root);return root;
}
afterEach(async()=>{
  vi.stubGlobal('fetch',originalFetch);
  for(const path of dirs.splice(0))await rm(path,{recursive:true,force:true});
});
function reply(data:unknown,status=200,headers?:HeadersInit){return new Response(JSON.stringify(data),{status,headers});}
function order(model:ZyModel=special26){
  const client=new ZhiyingClient(key),operationId=randomUUID();
  const body=JSON.stringify({model,prompt:'首行\n第二行😺',resolution:'720p',duration:6,aspect_ratio:'9:16'});
  const job={operationId,model,provider:'zhiying',status:'submitting',credentialRef:client.credentialRef,
    dispatch:{key:zyDispatchKey(operationId),body,bodyHash:sha256Hex(body)}} as State;
  const create=()=>client.create(model,{body,type:'application/json'},job);
  return {client,job,create};
}

describe('智赢凭据与诊断',()=>{
  it('reads only the designated credential and respects environment precedence',async()=>{
    const file=join(await temp(),'zy.json'),env={METASOCLI_NZT_VIDEO_API_KEY:'nzt-local',METASOCLI_YINGMAN_VIDEO_API_KEY:'local'};
    expect((await zhiyingCredentialStatus({file,env})).configured).toBe(false);
    await expect(loadZhiyingApiKey({file,env})).rejects.toMatchObject({code:'API_KEY_MISSING'});
    await writeFile(file,'{}');
    await expect(loadZhiyingApiKey({file,env})).rejects.toMatchObject({code:'CREDENTIAL_INVALID'});
    expect(await loadZhiyingApiKey({file,env:{METASOCLI_ZHIYING_VIDEO_API_KEY:key}})).toBe(key);
    await expect(zhiyingCredentialStatus({file,env:{METASOCLI_ZHIYING_VIDEO_API_KEY:'bad key'}})).rejects.toMatchObject({code:'API_KEY_INVALID'});
    await expect(saveZhiyingApiKey(key,file)).rejects.toMatchObject({code:'CREDENTIAL_EXISTS'});
    expect(await readFile(file,'utf8')).toBe('{}');
  });
  it.runIf(process.platform==='win32')('DPAPI current-user round trip never writes the test key in plaintext',async()=>{
    const file=join(await temp(),'isolated','zy.json');
    await saveZhiyingApiKey(key,file);
    expect((await readFile(file,'utf8')).includes(key)).toBe(false);
    expect(await loadZhiyingApiKey({env:{},file})).toBe(key);
  },60000);
  it.each([{}, {usage:50},{balance:'N/A'},{balance:500,balance_points:499},{balance:500,disabled:true},{balance:-1}])('stops on unverified usage %#',row=>expect(()=>zyBalance(row)).toThrow());
  it('honours explicit zero and numeric-string balances',()=>{
    expect(zyBalance({balance_points:0})).toBe(0);
    expect(zyBalance({balance:'500'})).toBe(500);
  });
  const record={id:special26,status:'available',media_type:'video',available:true,minimum_balance_points:258,billing_mode:'per_generation',
    resolutions:{'720p':{durations:[4,5,6],points_per_generation:258}},aspect_ratios:['9:16'],
    reference_limits:{images:10,audios:5,videos:0,total:15}};
  it('requires exact account price, balance and line evidence',()=>{
    expect(zyCapability({data:[record]},special26).price).toBe(258);
    expect(()=>zyCapability({data:[record],unavailable:[special26]},special26)).toThrow();
    expect(()=>zyCapability({data:[record,record]},special26)).toThrow();
  });
  it.each([{id:'sd-2.5-fullblood'}, {status:'maintenance'},{available:false},{billing_mode:'per_second'},{aspect_ratios:['16:9']},
    {cost_points:259},{minimum_balance_points:undefined},{resolutions:{'720p':{durations:[5],fixed_points:259}}},
    {status_endpoint:'/v1/generations/{task_id}'},{create_endpoint:'https://not-the-provider.example.com'}])
    ('rejects missing or contradictory catalog entries %#',patch=>expect(()=>zyCapability({data:[{...record,...patch}]},special26)).toThrow());
});

describe('智赢参考素材',()=>{
  const MiB=1024*1024;
  it.each([
    [full26,29999999,15000000,32*MiB],[special26,30*MiB,32*MiB,32*MiB],
    [full25,29999999,15000000,32*MiB],[special25,30*MiB,50*MiB,100*MiB]
  ] as const)('enforces decimal and binary byte boundaries for %s',(model,image,audio,video)=>{
    expect((['image','audio','video'] as const).map(k=>zyFileLimit(model,k))).toEqual([image,audio,video]);
    for(const [kind,bytes] of [['image',image],['audio',audio],['video',video]] as const){
      if(model===special26&&kind==='video')continue;
      const item={path:'reference',bytes,kind,seconds:3};
      expect(()=>checkZyDurations(model,[item])).not.toThrow();
      expect(()=>checkZyDurations(model,[{...item,bytes:bytes+1}])).toThrow();
    }
  });
  function asset(kind:'audio'|'video',seconds:number){return {kind,seconds,bytes:60000,path:'clip-'+seconds};}
  it.each([full25,special25] as const)('separate audio/video total budgets for %s',model=>{
    const ok=[asset('audio',20),asset('video',30),asset('audio',10)];
    expect(()=>checkZyDurations(model,ok)).not.toThrow();
    for(const kind of ['audio','video'] as const)
      expect(()=>checkZyDurations(model,[...ok,asset(kind,0.001)])).toThrow(/clip-0\.001/u);
  });
  it('separates full 2.6 audio bounds and video aggregate from special pricing',()=>{
    for(const value of [1.9,45.01])expect(()=>checkZyDurations(full26,[asset('audio',value)])).toThrow();
    expect(()=>checkZyDurations(full26,[asset('audio',2),asset('audio',45),asset('video',45)])).not.toThrow();
    expect(()=>checkZyDurations(full26,[asset('video',20),asset('video',25.001)])).toThrow();
    expect(()=>checkZyDurations(special26,[asset('audio',1.9)])).not.toThrow();
    expect(()=>checkZyDurations(special26,[asset('video',0.01)])).toThrow();
  });
  it('rejects malformed audio and names the file',async()=>{
    const bytes=Buffer.from('RIFF1234WAVEtruncated'),file=new Blob([bytes],{type:'audio/wav'});
    const assets=[{mime:'audio/wav',role:'reference_audio',path:'bad.wav',sha256:sha256Hex(bytes)}] as Request['assets'];
    await expect(checkZyFiles({model:full26,assets},[file],await temp())).rejects.toThrow('bad.wav');
  });
  const blob=new Blob(['synthetic-contents'],{type:'image/png'}),md5='a'.repeat(32);
  const prepared={ticket:'test-ticket',upload:{content_length:blob.size,method:'PUT',url:'https://example.r2.cloudflarestorage.com/file?sig=test',
    headers:{'Content-Type':'image/png'}}};
  it.each([{url:'https://127.0.0.1/file?sig=x'},{url:'https://test.r2.cloudflarestorage.com.evil.example/file?sig=x'},
    {url:'http://example.r2.cloudflarestorage.com/file?sig=x'},{method:'POST'},{content_length:blob.size+1},
    {headers:{'Content-Type':'image/png',Cookie:'test'}},{headers:{Authorization:'do not send'}}])
    ('stops before unsafe R2 PUT %#',async patch=>{
      const mock=vi.fn(async()=>reply({...prepared,upload:{...prepared.upload,...patch}}));vi.stubGlobal('fetch',mock);
      await expect(uploadZyFile(key,blob,'ref.png',md5)).rejects.toThrow();
      expect(mock).toHaveBeenCalledTimes(1);
    });
  it('does not include a ticket from failed completion in diagnostics',async()=>{
    const mock=vi.fn().mockResolvedValueOnce(reply(prepared)).mockResolvedValueOnce(reply({}))
      .mockResolvedValueOnce(reply({error:{message:'ticket test-ticket'}},400));vi.stubGlobal('fetch',mock);
    await expect(uploadZyFile(key,blob,'ref.png',md5)).rejects.not.toThrow('test-ticket');
    expect(mock).toHaveBeenCalledTimes(3);
  });
});

describe('智赢回执与取回',()=>{
  async function boundOrder(){
    const root=await temp(),prompt='镜头缓慢推进，晨光下的树影随风摆动。';
    await initializeStory(root,'智赢模拟回执');
    const source=join(root,'story.txt');
    await writeFile(source,prompt.repeat(2));
    await importStory(root,{episodeId:'ep1',source,kind:'video-prompts',
      segments:[0,1].map(i=>({id:'s'+(i+1),start:i*prompt.length,end:(i+1)*prompt.length,duration:6,seedance:{}}))});
    const plan=await prepare(root,special26,1,{episodes:['ep1']});
    const {credentialRef}=new ZhiyingClient(key);
    const account=await seedPath(root,'accounts/'+plan.batchId+'.json');
    await writeJson(account,{credentialRef,scopeHash:plan.scopeHash,provider:plan.provider});
    await batchAuthorized(root,plan,true);
    async function attempt(index:number){
      const item=plan.items[index]!,job=initial(plan,item);
      const body=JSON.stringify({model:plan.model,prompt:item.request!.prompt,resolution:'720p',duration:6,aspect_ratio:'9:16'});
      job.status='submitting';job.credentialRef=credentialRef;
      job.dispatch={key:zyDispatchKey(job.operationId),bodyHash:sha256Hex(body),body};
      await save(root,job);
      await batchAttempt(root,plan,item,job);
      return job;
    }
    const first=await attempt(0),link=await taskIndex(root,first,id);
    await receipt(root,first,id,{status:'queued',rawStatus:'created'},'create');
    return {root,first,attempt,account,link};
  }
  it('preserves conflicting IDs as candidates and keeps the first owner',async()=>{
    const {root,first,attempt,link}=await boundOrder(),other=await attempt(1);
    await expect(receipt(root,other,id,undefined,'create')).rejects.toMatchObject({code:'SEED_CONTRACT'});
    expect(other.candidateTaskId).toBe(id);expect(other.taskId).toBeUndefined();
    expect(await savedAcceptance(root,other)).toBeUndefined();
    expect(await readJson(link)).toBe(first.operationId);
  },60000);
  it('rebuilds only the missing task index without replaying the original queued state',async()=>{
    const {root,first,link}=await boundOrder();
    first.status='downloaded';first.rawStatus='succeeded';
    first.output={path:'outputs/ep1/example.mp4',width:720,height:1280,bytes:3000,duration:6,sha256:sha256Hex('test')};
    await save(root,first);
    await rm(link);
    expect(await recoverYingmanHistory(root,first)).toEqual(first);
    expect(await readJson(link)).toBe(first.operationId);
    expect(await seedOperation(root,first.operationId)).toEqual(first);
  },60000);
  it('neither overwrites a conflicting task index nor restores it with a changed account',async()=>{
    const {root,first,account,link}=await boundOrder(),other=randomUUID();
    await writeJson(link,other);
    await expect(recoverYingmanHistory(root,first)).rejects.toMatchObject({code:'SEED_STATE'});
    expect(await readJson(link)).toBe(other);
    await rm(link);
    await writeJson(account,{provider:first.provider,scopeHash:first.planHash,credentialRef:sha256Hex('wrong')});
    await expect(recoverYingmanHistory(root,first)).rejects.toMatchObject({code:'CREDENTIAL_CHANGED'});
    await expect(readFile(link)).rejects.toMatchObject({code:'ENOENT'});
  },60000);
  it('requires documented task prefix and length on all four routes',()=>{
    for(const [model,prefix] of [[full26,'video_sd26l1_'],[special26,'video_sd26l3_'],[full25,'video_sd25jw1_'],[special25,'video_sd25fb2_']] as const){
      expect(()=>verifyZyTask(model,prefix+'1'.repeat(24))).not.toThrow();
      expect(()=>verifyZyTask(model,prefix+'1'.repeat(23))).toThrow();
      expect(()=>verifyZyTask(model,'video_other_'+'1'.repeat(24))).toThrow();
    }
    for(const prefix of ['video_discount_','video_muse_','video_unknown_'])
      expect(()=>verifyZyTask(special25,prefix+'a'.repeat(24))).toThrow();
    expect(()=>verifyZyTask(special25,id)).toThrow();
    expect(()=>verifyZyTask(special25,'image_foreign')).toThrow();
  });
  it.each([{task_id:id},{id},{id,task_id:id,status:'review'},{id,status:'created',cost_points:258}])('accepts optional fields %#',async data=>{
    vi.stubGlobal('fetch',async()=>reply(data,202,{Location:endpoint+'/'+id}));
    expect(await order().create()).toBe(id);
  });
  it.each([{id,task_id:'different'},{id,model:full26},{id,status_url:endpoint+'/bad'},{id,prompt:'wrong'},
    {id,type:'image'},{id,result_url:endpoint+'/different/content?sig=fake'},
    {id,duration:5},{id,accepted:false},{id,status:'another'},{id,reference_images:['foreign']}])
    ('quarantines conflicting identities %#',async data=>{
      vi.stubGlobal('fetch',async()=>reply(data,202));
      const {job,create}=order();
      await expect(create()).rejects.toMatchObject({code:'SEED_CONTRACT'});
      expect(job.taskId).toBeUndefined();expect(job.candidateTaskId).toEqual(id);
    });
  it.each([[400,true,false],[401,true,true],[402,true,true],[403,true,true],[409,false,false],[429,false,true],[503,false,false]] as const)
    ('classifies HTTP %d independently of account pause',async(code,rejected,pause)=>{
      vi.stubGlobal('fetch',async()=>reply({error:{message:'请求异常'}},code));
      await expect(order().create()).rejects.toMatchObject({status:code,createRejected:false,accountCooldown:pause});
      vi.stubGlobal('fetch',async()=>reply({accepted:false,error:{message:'本单未受理'}},code));
      await expect(order().create()).rejects.toMatchObject({status:code,createRejected:rejected||code===429,accountCooldown:pause});
    });
  it('retains the review task but never treats a conflicting error as a valid review',async()=>{
    const {client,create,job}=order(),pending={id,status:'review',error:{message:'pending'}};
    vi.stubGlobal('fetch',async()=>reply(pending,202));
    expect(await create()).toEqual(id);expect(job).toMatchObject({rawStatus:'review',acceptedCost:null});
    vi.stubGlobal('fetch',async()=>reply(pending,200));
    expect((await client.query(id,special26)).status).toEqual('review');
    for(const patch of [{error:{message:'invalid'}},{error:{message:'pending',code:'denied'}},{success:false},{video_id:'other'}]){
      const attempt=order();
      vi.stubGlobal('fetch',async()=>reply({...pending,...patch},202));
      await expect(attempt.create()).rejects.toMatchObject({code:'SEED_CONTRACT'});
      expect(attempt.job.candidateTaskId).toEqual(id);
      expect(attempt.job.taskId).toBeUndefined();
    }
  });
  it('never treats conflicting acceptance evidence as an explicit refusal',async()=>{
    vi.stubGlobal('fetch',async()=>reply({id,error:{message:'拒收'}},400));
    await expect(order().create()).rejects.toMatchObject({createRejected:false});
    vi.stubGlobal('fetch',async()=>reply({error:{message:'Already accepted, wait for the result'}},400));
    await expect(order().create()).rejects.toMatchObject({createRejected:false});
  });
  it('stops only the affected route on explicit maintenance',async()=>{
    vi.stubGlobal('fetch',async()=>reply({error:{message:'线路维护中，未受理'}},503));
    await expect(order().create()).rejects.toMatchObject({createRejected:true,linePaused:true,accountCooldown:false});
  });
  it('isolates secrets on download, including a redirect to another authenticated route',async()=>{
    const client=new ZhiyingClient(key),hasAuth:boolean[]=[];
    vi.stubGlobal('fetch',async(_url:string,init:RequestInit)=>{
      const headers=new Headers(init.headers);
      hasAuth.push(headers.has('authorization'));expect(headers.has('cookie')).toBe(false);
      return reply({});
    });
    const content=client.content(id,special26);
    await client.download(content);
    await client.download(content,{headers:{Cookie:'invalid',Authorization:'invalid'}});
    await client.download('https://media.example.com/file');
    await expect(client.download('https://192.168.1.1/test')).rejects.toThrow();
    expect(hasAuth).toEqual([true,false,false]);
  });
  it('keeps failure diagnostics free of signatures and credentials',async()=>{
    vi.stubGlobal('fetch',async()=>reply({error:{message:key+' https://example.org/v?sig=private'}},400));
    await expect(api(key,'/v1/models')).rejects.not.toThrow(/private|mock-credential/u);
  });
});
