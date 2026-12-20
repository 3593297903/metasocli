import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { spawn } from 'node:child_process';
import { readFile, realpath } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { z } from 'zod';
import { existsSync } from 'node:fs';

// A legacy installation can register its existing group without a new build.
const registry=new URL('../dist/zhiying/models.js',import.meta.url);
const lines=existsSync(registry)?Object.values((await import(registry.href)).zyLines):[];
export const zhiyingEntries=Object.fromEntries(lines.map(({entry,trigger,model,points})=>[
  entry,{trigger,model,points,purpose:'video',provider:'zhiying',...(entry==='zy26l1'?{skillName:'zhiying2'}:{})}
]));

export const seedanceEntries = {
  ...zhiyingEntries,
  ycy480sd2: { trigger: '$ycy480sd2.5', purpose: 'video', model: 'seedance-2.5-i30-a10-v10-noface-v2-480p' },
  ycy720sd2: { trigger: '$ycy720sd2.5', purpose: 'video', model: 'seedance-2.5-i30-a10-v10-noface-v2-720p' },
  yiciyuang2: { trigger: '$yiciyuang2.5cli', purpose: 'story' },
  yingman2: { trigger:'$yingman2.5sd', purpose:'story', provider:'yingman' },
  ym2: { trigger:'$ym2.5sd720p9:16', purpose:'video', provider:'yingman', model:'seedance-2.5-max' },
  'nzt-wan3': { skillName:'nzt-wan3-720p9:16', trigger:'$nzt-wan3-720p9:16(68)', purpose:'video', provider:'nzt', model:'m-4ba856d394' },
  nzt2: { trigger:'$nzt2.5gouzi720pi9:16(398)', purpose:'video', provider:'nzt', model:'m-1b16a005c2' },
  ym2s: { trigger:'$ym2.5sd720p9:16:s', purpose:'video', provider:'yingman', model:'guan-seedance-2.5' },
};
const absolutePath = z.string().refine(isAbsolute, 'Expected an absolute path');
const requestSchema = z.object({
  entry: z.enum(Object.keys(seedanceEntries)),
  message: z.string(),
  intent: z.enum(['select', 'discuss', 'status', 'prepare', 'generate','assets','collect','continue']),
  deliveryRoot:absolutePath.optional(),preparation:z.uuid().optional(),
  selectedInUI: z.boolean().optional(),authorizationId:z.uuid().optional(),
  root: absolutePath.optional(),
  prior: z.object({ root: absolutePath, projectId:z.uuid().optional(), selectionId:z.uuid().optional(), message: z.string(), selectedInUI: z.boolean().optional() }).strict().optional(),
  selection: absolutePath.optional(),
  episodes: z.array(z.string().min(1).regex(/^[^,]+$/)).nonempty().optional(),
}).strict().refine(x=>x.message.length>0||x.selectedInUI&&seedanceEntries[x.entry].purpose==='video');

// The Skill supplies intent after reading the user's own message. These checks
// also reject frequent ambiguous matches made by Codex's dotted-name parser.
const tokens = /\$(?:zhiying|nzt[a-zA-Z0-9_.:：()（）-]*|(?:ym|yingman)[a-zA-Z0-9_.:：-]*|(?:ycy|yiciyuang)[a-zA-Z0-9_.-]*)/giu;
function plainInstruction(text) {
  return text.replace(/```[\s\S]*?(?:```|$)|`[^`\n]*`|“[^”]*”|「[^」]*」|『[^』]*』|"[^"\n]*"/gu, ' ').trim();
}
function mentioned(text, expected, ui) {
  const all = text.match(tokens) ?? [];
  if (all.some(token => token !== expected)) return false;
  return (plainInstruction(text).match(tokens) ?? []).includes(expected) || (ui === true && all.length === 0);
}
function isDiscussion(text) {
  const explanatory = /什么意思|怎么用|怎么写|是否支持|(?:用法|示例)(?:是|中|里)|(?:举个?|给个?|讨论|解释|这个|这是)(?:例子|示例|用法)|假设我|假如我|如果我/u;
  const informational = /(?:只|仅)(?:看|查)(?:看)?(?:状态|用法|示例)|(?:可以用|能用).+(?:吗|么|[?？])\s*[?？]?$/u;
  const estimate = /多少钱|多少[元块钱]|(?:费用|价格|造价|报价)(?:大约|大概|是|为)?多少|怎么(?:扣费|计费|收费)|(?:只|先)(?:估算|估价|报价)/u;
  const hold = /(?:先别|先不|不要|禁止|别)(?:真的?|实际|直接)?(?:执行|提交|下单)|(?:先别|先不|不要|别)生成(?:了|[。！!，,]|$)/u;
  if (explanatory.test(text) || informational.test(text) || estimate.test(text) || hold.test(text)) return true;
  // An excluded episode can coexist with a clear instruction for a different
  // episode. Keep the supplied selection tied to that affirmative instruction.
  const negated = /(?:先别|先不|不要|禁止|不用|不必|暂不|别)(?:再|继续|马上|立即|开始)?(?:生成|制作|做成视频|出片)/u;
  return negated.test(text) && !text.split(/[，,。；;！!\n]/u).some(clause =>
    !negated.test(clause) && /生成|制作|做成视频|出片/u.test(clause));
}

const videos=Object.values(seedanceEntries).filter(e=>e.provider&&e.purpose==='video');
const reselect={status:'no_submission',reason:'无法核实紧接上一轮的选型或本轮菜单。请在同一条消息中发送完整视频口令和集段，或重新点选并指定范围。'};

// A host summary is evidence of adjacency. A caller-supplied prior, elapsed
// time, PID or a sequence of script invocations alone never proves it.
function userTurn(turn){
  const users=turn?.items?.filter(i=>i.type==='userMessage');
  if(!turn?.id||users?.length!==1)return;
  const content=users[0].content;
  const texts=content.filter(x=>x.type==='text'),clicks=content.filter(x=>x.type==='skill');
  if(texts.length>1||clicks.length>1||texts.length+clicks.length!==content.length)return;
  return {id:turn.id,message:texts[0]?.text.trim()??'',click:clicks[0]};
}
function confirmedClick(click,entry,samePath){
  if(!click||!isAbsolute(click.path))return false;
  const id=Object.keys(seedanceEntries).find(k=>seedanceEntries[k]===entry);
  const name=entry.skillName??id;
  const roots=[fileURLToPath(new URL('../.agents/skills/',import.meta.url)),resolve(homedir(),'.agents/skills'),
    resolve(process.env.CODEX_HOME||resolve(homedir(),'.codex'),'skills')];
  return click.name===name&&roots.some(dir=>samePath(click.path,resolve(dir,id,'SKILL.md')));
}
async function videoChoice(input,root,story,issue,entry,explicit){
  const {runtimeDirectory}=await import('../dist/jobs/coordinator.js');
  const {canonicalSha256:hash}=await import('../dist/storage/canonical.js');
  const {exists,safePath,pathIdentity,samePath}=await import('../dist/storage/paths.js');
  const {waitLease}=await import('../dist/storage/locking.js');
  const {writeJson,readJson}=await import('../dist/storage/io.js');
  const session=hash(process.env.CODEX_THREAD_ID||process.env.CODEX_SESSION_ID||'unidentified');
  const id=story&&hash(pathIdentity(root));
  const prior=issue&&story?{root,projectId:story.projectId,message:entry.trigger,selectionId:randomUUID()}:undefined;
  const proposed=!explicit&&input.prior;
  const needHost=story&&(prior||proposed||input.selectedInUI&&input.intent==='generate'&&entry.purpose==='video');
  const turns=needHost&&process.env.CODEX_THREAD_ID?(await import('./seedance-codex-skills.mjs')).recentTurns():[];
  const [latest,previous]=(await turns).map(userTurn);
  const current=latest&&latest.message===input.message.trim()&&
    (input.selectedInUI?confirmedClick(latest.click,entry,samePath):!latest.click);
  const choice={prior,verified:!!current};
  const path=await safePath(resolve(runtimeDirectory(),'video-choices',session+'.json'));
  if(!story&&!await exists(path))return choice;
  // The session owns one unconsumed turn. Per-story tombstones stop a dropped
  // prior from silently falling back to the prepared story's default provider.
  const lock=await waitLease(path+'.lock');
  try{
    const saved=await exists(path)?await readJson(path):undefined;
    const record=saved===undefined?{session,stories:{}}:saved?.data;
    if(record?.session!==session||!record.stories||saved&&saved.hash!==hash(record))
      throw Error('视频选型记录损坏，已暂停本轮选型。');
    const pending=record.pending&&record.stories[record.pending];
    let dirty=false;
    if(pending){
      const previousEntry=videos.find(v=>v.trigger===proposed?.message);
      const match=proposed&&current&&record.pending===id&&pending.projectId===story.projectId&&
        previousEntry&&pending.model===previousEntry.model&&pending.provider===previousEntry.provider&&
        pending.priorHash===hash(proposed)&&pending.turn&&pending.turn===previous?.id&&previous.id!==latest.id&&
        pending.messageHash===hash(previous.message)&&
        (pending.clicked?confirmedClick(previous.click,previousEntry,samePath):!previous.click)&&
        Date.now()>=pending.issued&&Date.now()<pending.expires;
      if(match)choice.previous=previousEntry;
      pending.status=match?'consumed':'invalidated';
      delete record.pending;dirty=true;
    }
    if(prior){
      const issued=Date.now();
      record.pending=id;
      record.stories[id]={root,projectId:story.projectId,entry:Object.keys(seedanceEntries).find(k=>seedanceEntries[k]===entry),
        provider:entry.provider,model:entry.model,priorHash:hash(prior),selectionId:prior.selectionId,
        ...(current?{turn:latest.id}:{}),messageHash:hash(input.message.trim()),clicked:!!input.selectedInUI,
        status:'pending',issued,expires:issued+40*60*1000};
      dirty=true;
    }
    if(story&&proposed&&!record.stories[id]&&input.intent==='generate'){
      record.stories[id]={root,projectId:story.projectId,status:'mismatched'};
      dirty=true;
    }
    if(dirty)await writeJson(path,{data:record,hash:hash(record)});
    choice.blockDefault=!!record.stories[id];
    if(story&&!explicit&&input.intent==='generate'&&!choice.blockDefault){
      for(const old of ['zhiying/selection.json','nzt/wan3-selection.json']){
        const file=await safePath(resolve(root,'.metasocli/seedance',old));
        if(await exists(file)&&await readJson(file)!==null)choice.blockDefault=true;
      }
    }
    return choice;
  }finally{await lock.release();}
}

async function yingmanDecision(input,entry){
  const no={status:'no_submission'};
  const wan=seedanceEntries['nzt-wan3'];
  // Exact typed names take precedence over an auto-loaded dotted prefix.
  const text=input.message.trim();
  const typed=videos.find(v=>text.startsWith(v.trigger)&&!/^[\p{N}a-zA-Z_.:：/-]/u.test(text.slice(v.trigger.length)));
  const conflict=input.selectedInUI&&typed&&entry!==typed;
  if(typed)entry=typed;
  const prefix=text.startsWith(entry.trigger)&&!/^[\p{N}a-zA-Z_.:：/-]/u.test(text.slice(entry.trigger.length));
  const command=(prefix?text.slice(entry.trigger.length):text).trim();
  const explicit=prefix||input.selectedInUI===true;
  const choosing=entry.purpose==='story'&&explicit&&['prepare','select'].includes(input.intent);
  const instruction=choosing?command.split(/\r?\n/u,1)[0]:command;
  const denied=conflict||instruction.includes('$')||input.intent==='discuss'||isDiscussion(instruction);
  const issue=!denied&&explicit&&entry.purpose==='video'&&(!command||input.intent==='select'&&/^(?:只选型号|选择型号|只选型)$/u.test(command));
  const {storySelection,parseYingmanScope,yingmanCommand}=await import('../dist/yingman/instructions.js');
  const {loadStory}=await import('../dist/core/project.js');
  const {exists,samePath,safePath}=await import('../dist/storage/paths.js');
  const {seedPath,prepare}=await import('../dist/seedance/store.js');
  const {writeJson,readJson}=await import('../dist/storage/io.js');
  const {canonicalSha256}=await import('../dist/storage/canonical.js');
  const root=input.root?await realpath(await safePath(input.root)):undefined;
  const story=root&&await exists(resolve(root,'metasocli.yaml'))?await loadStory(root):undefined;
  const existingOrder=['collect','status','continue'].includes(input.intent);
  const choice=await videoChoice(input,root,story,issue,entry,explicit);
  if(denied)return no;
  // The preparation wrapper never counts as a new explicit video choice.
  if(explicit&&entry.purpose==='story'&&yingmanCommand(command)?.action==='generate')return reselect;
  if(!explicit&&!existingOrder&&input.prior){
    if(!choice.previous)return reselect;
    entry=choice.previous;
  }
  if(!explicit&&!input.prior&&choice.blockDefault&&input.intent==='generate'&&yingmanCommand(command)?.action==='generate')return reselect;
  if(story&&input.selectedInUI&&entry.purpose==='video'&&input.intent==='generate'&&!choice.verified)return reselect;
  if(choosing){
    if(story)await storySelection(root,story,true);
    return {status:'prepare_story',root,projectId:story?.projectId};
  }
  if(!explicit&&(!input.prior||existingOrder)&&(!story||!await storySelection(root,story)))return no;
  if(!explicit&&!existingOrder&&!input.prior&&(entry===seedanceEntries.ym2s||entry.provider==='nzt'||entry.provider==='zhiying'))return no;
  let model=entry.model??seedanceEntries.ym2.model;
  if(issue){
    const {prior,verified}=choice;
    return {status:'model_selected',provider:entry.provider,model,prior,points:entry.points,turnVerified:verified,
      ...(!verified?{next:reselect.reason}:{}),
      message:entry.provider==='zhiying'?'已选智赢 '+model+'，720p、9:16，标价 '+entry.points+' 积分/条，账号与可用状态待核实。':
        entry===wan?'已选 Wan 3 720p 竖屏按条':entry===seedanceEntries.nzt2?'已选狗子 2.5 720p 竖屏按条':entry===seedanceEntries.ym2s?'已选 720p 竖屏按秒':'已选 720p 竖屏按次'};
  }
  const another=explicit&&entry.purpose==='video'&&/^再生成.+一版$/u.test(command);
  const parsed=yingmanCommand(another?command.slice(1,-2):command);
  if(entry.provider==='zhiying'&&another&&!input.authorizationId)return no;
  if(input.authorizationId&&(!another||entry.provider!=='zhiying'))return no;
  if((entry.provider==='nzt'||entry.provider==='zhiying')&&parsed?.action==='assets')return no;
  if(!parsed||!root||!story)return no;
  if(parsed.action==='assets'&&['assets','generate'].includes(input.intent)){
    let plan;
    if(input.preparation){
      const {readPreparation,preparedPlan}=await import('../dist/images/preparation.js');
      plan=await preparedPlan(root,await readPreparation(root,input.preparation));
    }else{
      const {createImagePlan,loadImageProfile}=await import('../dist/images/planning.js');
      if(!story.assets.some(a=>a.recipe.kind!=='narration'))return {status:'no_image_recipes',root,projectId:story.projectId};
      ({plan}=await createImagePlan(root,{allEpisodes:true,profile:await loadImageProfile(),submissionMode:'all-ready'}));
    }
    return {status:'run',args:['images','run','--root',root,'--plan',plan.planId,'--confirm','--summary']};
  }
  const args=['video','run','--root',root];
  let otherHeld;
  if(parsed.action==='continue'&&['continue','generate'].includes(input.intent)){
    const {unfinishedSubmissions}=await import('../dist/yingman/collection.js');
    const {pending:candidates,held}=await unfinishedSubmissions(root);
    const choices=parsed.batch?candidates.filter(p=>p.batchId===parsed.batch):candidates;
    if(choices.length!==1){
      const records=held.filter(r=>!parsed.batch||r.batchId===parsed.batch);
      const status=choices.length?'batch_required':records.some(r=>r.reason.includes('待核对'))?'submission_review_required':
        records.some(r=>r.issue?.code==='LOCK_BUSY')?'submission_in_progress':'no_pending_submission';
      return {status,batches:choices,held:records};
    }
    if(!parsed.batch)otherHeld=held.filter(r=>r.batchId!==choices[0].batchId);
    model=choices[0].model;
    // A continuation is bound to the original authorization, even under a different wrapper.
    args.push('--model',model,'--batch',choices[0].batchId,'--expect-scope',choices[0].scopeHash,'--confirm','--submit-only','--continue-submission');
  }else{
    if(!parsed.scope||!({generate:['generate'],preview:['prepare'],collect:['collect','status']}[parsed.action]??[]).includes(input.intent))return no;
    const catalog=parsed.action==='collect'?await (await import('../dist/yingman/collection.js')).collectionCatalog(root,story):story;
    const selection=parseYingmanScope(catalog,parsed.scope);
    if(!selection||input.episodes&&input.selection)return no;
    // Optional caller hints must agree exactly with what the user said.
    if(input.selection){
      const hint=JSON.parse((await readFile(input.selection,'utf8')).replace(/^\uFEFF/u,''));
      if(canonicalSha256(hint)!==canonicalSha256(selection))return no;
    }
    if(input.episodes){
      if(parsed.scope.includes('段')||parsed.scope.includes('/')||
        JSON.stringify(input.episodes)!==JSON.stringify(selection.episodes.map(e=>e.episodeId)))return no;
    }
    args.push('--model',model);
    if(parsed.action==='generate'){
      const plan=await prepare(root,model,1,{selection});
      args.push('--batch',plan.batchId,'--expect-scope',plan.scopeHash,'--confirm','--submit-only');
    }else{
      const file=await seedPath(root,'selections/'+canonicalSha256(selection)+'.json');
      await writeJson(file,selection);
      if(parsed.action==='collect')return {status:'run',args:['seedance','collect','--root',root,'--selection',file,
        ...(parsed.wait?['--wait']:[]),...(parsed.version?['--version',String(parsed.version)]:[]),...(parsed.allVersions?['--all-versions']:[])]};
      args.push('--selection',file);
    }
  }
  const route=videos.find(v=>v.model===model);
  if(!route)return no;
  args.splice(4,0,'--provider',route.provider);
  if(another)args.push('--new-version');
  if(another&&input.authorizationId)args.push('--authorization-id',input.authorizationId);
  if(input.deliveryRoot&&args.includes('--submit-only')&&!samePath(input.deliveryRoot,root))args.push('--delivery-root',input.deliveryRoot);
  return {status:'run',model,args,otherHeld};
}

export async function skillDecision(value) {
  const input = requestSchema.parse(value);
  const entry = seedanceEntries[input.entry];
  const expected = entry.trigger;
  if(['yingman','nzt','zhiying'].includes(entry.provider))return yingmanDecision(input,entry);
  await videoChoice(input);
  if(['assets','collect','continue'].includes(input.intent))return {status:'no_submission'};
  const requestTokens = input.message.match(tokens) ?? [];
  let selected = mentioned(input.message, expected, input.selectedInUI);
  if (!selected && requestTokens.length === 0 && input.prior && input.root) {
    selected = mentioned(input.prior.message, expected, input.prior.selectedInUI)
      && !isDiscussion(plainInstruction(input.prior.message))
      && await realpath(input.prior.root) === await realpath(input.root);
  }
  if (!selected || ['discuss', 'status'].includes(input.intent)) return { status: 'no_submission' };
  if (entry.purpose === 'story') {
    if (input.intent === 'generate') return { status: 'video_entry_required' };
    return { status: 'prepare_story' };
  }
  const model = entry.model;
  const instruction = plainInstruction(input.message);
  if (isDiscussion(instruction)) return { status: 'no_submission' };
  if (input.intent === 'select' || !instruction.replace(tokens, '').replace(/[\s\p{P}]/gu, '')) {
    return { status: 'model_selected', model };
  }
  if (!input.root || Number(!!input.episodes) + Number(!!input.selection) !== 1) {
    return { status: 'scope_required', model };
  }
  const args = ['video', 'run', '--root', await realpath(input.root), '--model', model];
  if (input.episodes) args.push('--episodes', input.episodes.join(','));
  else args.push('--selection', input.selection);
  if (input.intent === 'generate') args.push('--confirm');
  return { status: 'run', model, args };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    if (process.argv.length !== 3) throw Error('Expected a UTF-8 JSON request file');
    const packet = JSON.parse((await readFile(process.argv[2], 'utf8')).replace(/^\uFEFF/u, ''));
    const decision = await skillDecision(packet);
    if (decision.status === 'run') {
      const cli = fileURLToPath(new URL('../dist/cli/main.js', import.meta.url));
      const merge=!!decision.otherHeld?.length;
      const child = spawn(process.execPath, [cli, ...decision.args], { stdio: merge?['ignore','pipe','inherit']:'inherit', windowsHide: true });
      let stdout='';
      if(merge)child.stdout.setEncoding('utf8').on('data',chunk=>{stdout+=chunk;});
      process.exitCode = await new Promise((done, reject) => {
        child.once('error', reject);
        child.once('close', code => done(code ?? 1));
      });
      if(merge){
        const result=JSON.parse(stdout);
        result.held=[...(result.held??[]),...decision.otherHeld];
        console.log(JSON.stringify(result));
      }
    } else {
      console.log(JSON.stringify(decision));
    }
  } catch (error) {
    console.error(error instanceof z.ZodError ? 'Invalid Seedance skill request fields.' : error.message);
    process.exitCode = 1;
  }
}
