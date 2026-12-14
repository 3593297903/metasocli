import { spawn } from 'node:child_process';
import { readFile, realpath } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { z } from 'zod';

export const seedanceEntries = {
  ycy480sd2: { trigger: '$ycy480sd2.5', purpose: 'video', model: 'seedance-2.5-i30-a10-v10-noface-v2-480p' },
  ycy720sd2: { trigger: '$ycy720sd2.5', purpose: 'video', model: 'seedance-2.5-i30-a10-v10-noface-v2-720p' },
  yiciyuang2: { trigger: '$yiciyuang2.5cli', purpose: 'story' },
  yingman2: { trigger:'$yingman2.5sd', purpose:'story', provider:'yingman' },
  ym2: { trigger:'$ym2.5sd720p9:16', purpose:'video', provider:'yingman', model:'seedance-2.5-max' },
  nzt2: { trigger:'$nzt2.5tt720p9:16(350)', purpose:'video', provider:'nzt', model:'sd-2.5-fullblood' },
  ym2s: { trigger:'$ym2.5sd720p9:16:s', purpose:'video', provider:'yingman', model:'guan-seedance-2.5' },
};
const absolutePath = z.string().refine(isAbsolute, 'Expected an absolute path');
const requestSchema = z.object({
  entry: z.enum(Object.keys(seedanceEntries)),
  message: z.string().min(1),
  intent: z.enum(['select', 'discuss', 'status', 'prepare', 'generate','assets','collect','continue']),
  deliveryRoot:absolutePath.optional(),preparation:z.uuid().optional(),
  selectedInUI: z.boolean().optional(),
  root: absolutePath.optional(),
  prior: z.object({ root: absolutePath, projectId:z.uuid().optional(), message: z.string(), selectedInUI: z.boolean().optional() }).strict().optional(),
  selection: absolutePath.optional(),
  episodes: z.array(z.string().min(1).regex(/^[^,]+$/)).nonempty().optional(),
}).strict();

// The Skill supplies intent after reading the user's own message. These checks
// also reject frequent ambiguous matches made by Codex's dotted-name parser.
const tokens = /\$(?:nzt[a-zA-Z0-9_.:：()（）-]*|(?:ym|yingman)[a-zA-Z0-9_.:：-]*|(?:ycy|yiciyuang)[a-zA-Z0-9_.-]*)/giu;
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

async function yingmanDecision(input,entry){
  const no={status:'no_submission'};
  const videos=[seedanceEntries.ym2,seedanceEntries.ym2s,seedanceEntries.nzt2];
  // Codex may attach the shorter dotted-name wrapper even for the complete :s token.
  const typed=videos.find(v=>input.message.trim().match(tokens)?.[0]===v.trigger);
  if(typed&&(entry.purpose==='video'||typed===seedanceEntries.nzt2&&input.message.trim().startsWith(typed.trigger))){
    if(input.selectedInUI&&entry!==typed)return no;
    entry=typed;
  }
  const text=input.message.trim(),prefix=text.startsWith(entry.trigger)&&!/^[\p{N}a-zA-Z_.:：/-]/u.test(text.slice(entry.trigger.length));
  const command=(prefix?text.slice(entry.trigger.length):text).trim();
  const explicit=prefix||input.selectedInUI===true;
  const choosing=entry.purpose==='story'&&explicit&&['prepare','select'].includes(input.intent);
  // A separately pasted script may contain examples or dialogue on subsequent lines.
  const instruction=choosing?command.split(/\r?\n/u,1)[0]:command;
  if(instruction.includes('$')||input.intent==='discuss'||isDiscussion(instruction))return no;
  const {storySelection,parseYingmanScope,yingmanCommand}=await import('../dist/yingman/instructions.js');
  const {loadStory}=await import('../dist/core/project.js');
  const {exists,samePath,safePath}=await import('../dist/storage/paths.js');
  const {seedPath,prepare}=await import('../dist/seedance/store.js');
  const {writeJson}=await import('../dist/storage/io.js');
  const {canonicalSha256}=await import('../dist/storage/canonical.js');
  const root=input.root?await realpath(await safePath(input.root)):undefined;
  const story=root&&await exists(resolve(root,'metasocli.yaml'))?await loadStory(root):undefined;
  const existingOrder=['collect','status','continue'].includes(input.intent);
  if(!explicit&&!existingOrder&&input.prior){
    const previous=videos.find(v=>v.trigger===input.prior.message.trim());
    if(!previous||!story||!samePath(await realpath(input.prior.root),root)||
       (previous===seedanceEntries.nzt2||previous===seedanceEntries.ym2s||input.prior.projectId)&&input.prior.projectId!==story.projectId||
       input.selectedInUI&&entry!==previous)return no;
    entry=previous;
  }
  if(choosing){
    if(story)await storySelection(root,story,true);
    return {status:'prepare_story',root,projectId:story?.projectId};
  }
  if(!explicit&&(!input.prior||existingOrder)&&(!story||!await storySelection(root,story)))return no;
  if(!explicit&&!existingOrder&&!input.prior&&(entry===seedanceEntries.ym2s||entry===seedanceEntries.nzt2))return no;
  let model=entry.model??seedanceEntries.ym2.model;
  if(entry.purpose==='video'&&(!command||input.intent==='select')){
    const prior=story?{root,projectId:story.projectId,message:entry.trigger}:undefined;
    return {status:'model_selected',model,prior,message:entry===seedanceEntries.nzt2?'已选 TT 720p 竖屏按条':entry===seedanceEntries.ym2s?'已选 720p 竖屏按秒':'已选 720p 竖屏按次'};
  }
  const another=explicit&&entry.purpose==='video'&&/^再生成.+一版$/u.test(command);
  const parsed=yingmanCommand(another?command.slice(1,-2):command);
  if(entry.provider==='nzt'&&parsed?.action==='assets')return no;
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
  args.splice(4,0,'--provider',model===seedanceEntries.nzt2.model?'nzt':'yingman');
  if(another)args.push('--new-version');
  if(input.deliveryRoot&&args.includes('--submit-only')&&!samePath(input.deliveryRoot,root))args.push('--delivery-root',input.deliveryRoot);
  return {status:'run',model,args,otherHeld};
}

export async function skillDecision(value) {
  const input = requestSchema.parse(value);
  const entry = seedanceEntries[input.entry];
  const expected = entry.trigger;
  if(entry.provider==='yingman'||entry.provider==='nzt')return yingmanDecision(input,entry);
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
