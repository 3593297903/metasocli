#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { basename, dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { initializeStory, importStory, loadStory } from '../core/project.js';
import { replaceSegmentPrompt } from '../core/prompt-replacement.js';
import { createPlan, createPlanFromContextIr, loadPlan } from '../core/planning.js';
import { inspectAssets, registerAsset } from '../assets/registry.js';
import { fail, publicError } from '../core/errors.js';
import { readJson, readStable } from '../storage/io.js';
import { normalizeText } from '../story/text.js';
import { MetasoClient, redact, type ContextIrClient } from '../metaso/client.js';
import { credentialStatus, loadApiKey } from '../metaso/credentials.js';
import { listJobs, readJob } from '../jobs/store.js';
import { submit, type JobDependencies } from '../jobs/submit.js';
import { resume, attachTask } from '../jobs/resume.js';
import type { Job } from '../contracts/job.js';
import { normalizeTargetDurationSeconds } from '../story/duration.js';
import { submitContextIr, resumeContextIr, attachContextIrTask, type IrDependencies } from '../jobs/context-ir.js';
import { readIrOperation, listIrOperations, type IrPersistence } from '../jobs/context-ir-store.js';
import { operationKind } from '../jobs/submission-guard.js';
import { parse } from '../contracts/story.js';
import { z } from 'zod';
import { createBatchPlan, batchStatus, loadBatch, loadBatchRun } from '../jobs/batch-store.js';
import { runBatch, authorizeBatchRetry } from '../jobs/batch.js';
import { executeVideo, type VideoWorkflowDependencies } from '../jobs/video-workflow.js';
import { runVideo } from '../jobs/video-run.js';
import { ZhiyingClient } from '../zhiying/client.js';
import { zhiyingCredentialStatus } from '../zhiying/credentials.js';
import { ZY, isZyModel } from '../zhiying/models.js';
import { YingmanClient } from '../yingman/client.js';
import { yingmanCredentialStatus } from '../yingman/credentials.js';
import { collectYingman } from '../yingman/collection.js';
import { NztClient } from '../niuzhatian/client.js';
import { nztCredentialStatus } from '../niuzhatian/credentials.js';
import { NZT, isNztModel, YM, isYingman, yingmanBilling } from '../seedance/request.js';
import { localYingmanStatus, attachSeedTask, runSeedance } from '../seedance/run.js';
import { seedChecklist } from '../seedance/checklist.js';
import { readPlan, hasSeedPlan, seedOperation } from '../seedance/store.js';
import { listVideoRetries, retryProgress } from '../jobs/video-retry.js';
import { reconcileRuntime, occupied, inspectRuntime, capacitySnapshot } from '../jobs/coordinator.js';
import { createImagePlan, loadImageProfile } from '../images/planning.js';
import { runImages, imageStatus, recoverImage, attachImageResult, resolveImage, type ImageDependencies } from '../images/run.js';
import { imageCredentialStatus, loadImageApiKey } from '../images/credentials.js';
import { YicImageClient } from '../images/client.js';
import { readImageJob } from '../images/store.js';
import { prepareImages } from '../images/preparation.js';
import { collectImages, imageSummary, imageBlockerCategory } from '../images/reporting.js';

const VERSION = '0.2.7';

export const HELP = `metasocli ${VERSION} — independent Metaso MiniMax-H3 and Seedance 2.5 CLI
All story commands require --root <dedicated-story-directory>.

auth status
images auth-status                 Local image credential status only; no remote authentication probe.
images prepare --root <path> (--batch <json>|--preparation <id>) [--python <executable>]
images collect --root <path> --preparation <id> [--python <executable>]
  prepare/collect are local only: no credential loading, network, generation, recovery or registration.
  images run/status/resume/retry accept --summary; compact status requires --plan.
images plan --root <path> (--episodes <ordered,ids>|--selection <json>|--assets <ordered,ids>|--all-episodes)
            [--profile <json>] --submission-mode all-ready [--restart-of <previousImagePlanId>]
images run --root <path> --plan <imagePlanId> --confirm [--accept-unknown-result]
           [--accept-existing-unknown <operationId,...>]  This plan only; retains older project records.
images status --root <path> [--plan <imagePlanId>]
images resume --root <path> --plan <imagePlanId>
  images run/resume/retry: [--capacity-wait-ms <0..300000>] [--capacity-poll-ms <10..60000>] (30000 / 250 defaults)
images recover --root <path> --operation <id>
images attach-result --root <path> --operation <id> --file <image> --expected-sha256 <hash> --confirm-result-link
images resolve --root <path> --operation <id> --outcome not-created|failed --evidence <json> --confirm-resolution
images retry --root <path> --operation <id> --confirm
init       --root <path> [--name <name>]
import     --root <path> --draft <json> [--replace]
import     --root <path> --file <utf8.txt> --kind script|video-prompts --episode <id> --duration <target-seconds: >0..15>
prompts replace --root <path> --episode <existing-id> --segment <existing-id> --file <utf8.txt>
                [--expected-sha256 <raw-file-hash>] [--expected-prompt-hash <old-normalized-hash>] [--narration-cues <json>]
  One local text replacement; no generation, credential loading, media scan or shared ledger access.
assets list     --root <path>
zhiying auth-status [--remote]
video run --root <path> --provider zhiying --model <${ZY.options.join('|')}> (--episodes <ids> | --batch <id> --expect-scope <hash> --submit-only --confirm [--continue-submission [--review-cost <hash> --authorization-id <uuid>] | --new-version --authorization-id <uuid> | --retry-of <operation> [--accept-unknown-result]])
nzt auth-status [--remote]
video run --root <path> --provider nzt [--model m-1b16a005c2|m-4ba856d394] (--episodes <ids> | --batch <id> --expect-scope <hash> --submit-only --confirm)
seedance collect --root <path> (--episodes <ids>|--selection <json>|--operation <id>|--task <taskId>) [--version N|--all-versions] [--wait]
yingman auth-status [--remote] [--model <Yingman model ID>]    Optional read-only account check, platform auto-routing and billing. No price or balance precheck during generation.
yingman checklist --root <path> --episode <id> [--segments <ordered,ids>]
yingman collect --root <path> (--episodes <ids>|--selection <json>|--operation <id>|--task <taskId>) [--version N|--all-versions] [--batch <id>] [--wait]
  Original receipts only. One status round by default. Verified playable MP4s go to outputs/<episode>/<segment>-<operation>.mp4 with notes.
seedance checklist --root <path> --episode <id>   Check ordered assets and duration locally before choosing a resolution.
assets register --root <path> --id <asset-id> (--file <image-or-narration-audio>|--url <public-https-url>) [--provenance user|imagegen]
                [--expected-sha256 <selected-reference-hash>]
plan       --root <path> --episode <id> [--workflow h3-inline-ir|h3-context-ir]
plan       --root <path> --from-context-ir <operation-id> --review <review.json>
context-ir --root <path> --plan <prepare-id> --segment <id> --confirm [--submit-only] [--retry-of <operation-id>]
           [--max-polls <1..720>] [--poll-ms <0..60000>]
generate   --root <path> --plan <id> --confirm [--segment <id>] [--submit-only] [--retry-of <local-operation-id>]
           [--accept-unknown-result]  One new attempt for a no-taskId unknown; requires --retry-of and --segment.
batch plan --root <path> (--episodes <ordered,ids>|--selection <json>|--all-episodes) [--concurrency <1..4>]
batch run  --root <path> --batch <id> --confirm [--max-polls <1..720>] [--poll-ms <0..60000>]
           [--accept-existing-unknown <operationId,...>]  Exact old identities; retains their occupied slots.
batch resume --root <path> --batch <id> [--max-polls <1..720>] [--poll-ms <0..60000>]
batch retry --root <path> --batch <id> --operation <local-operation-id> --confirm [--accept-unknown-result]
            [--max-polls <1..720>] [--poll-ms <0..60000>]
            Failed/cancelled: original full batch authorization; no-ID unknown: --accept-unknown-result required.
batch status --root <path> --batch <id>
  batch run/resume/retry: [--capacity-wait-ms <0..300000>] [--capacity-poll-ms <10..60000>] (30000 / 250 defaults)
batch register --root <path>  Register known existing tasks in the shared installation capacity ledger.
video run --root <path> (--batch <id>|--selection <json>|--episodes <ordered,ids>) [--provider yingman --model <seedance-2.5-max|guan-seedance-2.5> | --model <Seedance model ID>] [--confirm] [--verify-av]
  Yingman submission: --provider yingman --batch <id> --expect-scope <hash> --confirm --submit-only [--continue-submission] [--delivery-root <path>]. Returns after the last receipt.
  Seedance: seedance-2.5-i30-a10-v10-noface-v2-480p or seedance-2.5-i30-a10-v10-noface-v2-720p. Resume one receipt with resume --operation.
  Both Seedance models share one generation slot by default. New plans accept --concurrency 1 or 2.
  Set METASOCLI_YICIYUANG_VIDEO_API_KEY or use the configured Yiciyuang image credential.
  --batch --confirm continues an authorized scope. To authorize a preview, supply its --expect-scope hash and --confirm.
  One invocation: local prepare, checked scope handoff, existing execution and delivery. Without confirm: local only.
video execute --root <path> (--batch <id>|--selection <json>|--episodes <ordered,ids>) [--verify-av]
  Without --confirm: local preparation/status/delivery only. Prefer --batch <id> --confirm to execute.
  Selector confirmation requires --expect-scope <scopeHash>. Optional selector --concurrency <1..4>.
  Polling, capacity and scheduler wait options match batch run. --verify-av checks video and audio locally.
status     --root <path> [--operation <id>] [--remote]
resume     --root <path> --operation <id> [--max-polls <1..720>] [--poll-ms <0..60000>]
download   --root <path> --operation <id> [--redownload-missing]
attach-task --root <path> --operation <id> --task <provider-id> --confirm-task-link
doctor     --root <path>

New H3 plans default to h3-inline-ir. H3 video requests send context_ir_enabled=true.
generate requires authorization for video generation including inline IR; planning is offline.
Legacy independent IR commands remain available for text tasks and recovery. IR never automatically creates video.
generate refuses false-IR plans: replan the original episode with h3-inline-ir. Use resume for existing tasks.
resume/status/download never create a task or change its original parameters.
batch resume may create the remaining items of its saved, authorized scope. Receipt of task_id does not free a slot.
images resume may POST unstarted items ONLY within its saved image authorization. images recover never creates.
Image all-ready starts every ready request independently (n=1); no generation-slot pool or automatic POST retries.
Images use METASOCLI_IMAGE_API_KEY / independent encrypted credentials. Real provider capacity remains unverified.
H3 video slots are shared (max 4). Downloads run separately (max 2). Each story has its own batch/image scheduler.
R3 releases ended unknowns, actual query failures and unavailable sources locally, preserving original tasks.
Fresh active evidence restores capacity; remote work may exceed four after an uncertain release. Cold-switch old writers.
An explicit unknown retry can incur duplicate billing: the original unknown and its capacity audit remain preserved.
Repeated retry of the same local operation reuses one stable new attempt; no old remote task ID is required.
waiting_capacity means authorization saved, not sent. Batch retry prioritizes it as known tasks finish.
Use --runtime-dir <isolated-directory> or METASO_RUNTIME_DIR for development/tests; production defaults to ~/.metasocli-runtime.
init/import/plan/status/doctor work without an API key. Remote H3 operations use METASO_API_KEY or this installation's encrypted credential.
JSON output is the default. --json is accepted. No global setup or old installation is touched.
`;
type Value = string | boolean | undefined;
function required(values: Record<string, Value>, name: string): string {
  const value = values[name]; if (typeof value !== 'string' || !value) fail('CLI_ARGUMENT', `--${name} is required.`); return value;
}
function number(values: Record<string, Value>, name: string): number | undefined {
  const value = values[name]; if (value === undefined) return undefined;
  if (typeof value !== 'string' || !/^\d+$/u.test(value)) fail('CLI_ARGUMENT', `--${name} must be a nonnegative integer.`);
  return Number(value);
}
function durationNumber(values: Record<string, Value>): number {
  const value = required(values, 'duration');
  if (!/^(?:0|[1-9]\d*)(?:\.\d+)?$/u.test(value)) fail('CLI_ARGUMENT', '--duration must be a plain positive decimal number of seconds.');
  const target = Number(value);
  // Reuse the import rule so the CLI never accepts a value the manifest cannot persist.
  normalizeTargetDurationSeconds(target, '--duration');
  return target;
}
const flags: Record<string, { strings?: string[]; booleans?: string[] }> = {
  'yingman auth-status':{strings:['model'],booleans:['remote']}, 'yingman checklist':{strings:['episode','segments']}, 'auth status': {}, 'seedance checklist': {strings:['episode']},
  'zhiying auth-status':{booleans:['remote']},
  'nzt auth-status':{booleans:['remote']},
  'seedance collect':{strings:['episodes','selection','operation','task','batch','version'],booleans:['wait','all-versions']},
  'yingman collect':{strings:['episodes','selection','operation','task','batch','version'],booleans:['wait','all-versions']},
  init: { strings: ['name'] }, import: { strings: ['draft', 'file', 'kind', 'episode', 'duration'], booleans: ['replace'] },
  'assets list': {}, 'assets register': { strings: ['id', 'file', 'url', 'provenance', 'expected-sha256'] },
  'prompts replace': { strings: ['episode', 'segment', 'file', 'expected-sha256', 'expected-prompt-hash', 'narration-cues'] },
  plan: { strings: ['episode', 'workflow', 'from-context-ir', 'review'] }, generate: { strings: ['plan', 'segment', 'retry-of', 'max-polls', 'poll-ms'], booleans: ['confirm', 'submit-only', 'accept-unknown-result'] },
  'context-ir': { strings: ['plan', 'segment', 'retry-of', 'max-polls', 'poll-ms'], booleans: ['confirm', 'submit-only'] },
  status: { strings: ['operation'], booleans: ['remote'] },
  resume: { strings: ['operation', 'max-polls', 'poll-ms'] }, download: { strings: ['operation'], booleans: ['redownload-missing'] },
  'attach-task': { strings: ['operation', 'task'], booleans: ['confirm-task-link'] }, doctor: {},
  'batch plan': { strings: ['episodes', 'selection', 'concurrency'], booleans: ['all-episodes'] },
  'batch run': { strings: ['batch', 'max-polls', 'poll-ms', 'scheduler-wait-ms', 'accept-existing-unknown', 'capacity-wait-ms', 'capacity-poll-ms'], booleans: ['confirm'] },
  'batch resume': { strings: ['batch', 'max-polls', 'poll-ms', 'scheduler-wait-ms', 'accept-existing-unknown', 'capacity-wait-ms', 'capacity-poll-ms'] },
  'batch retry': { strings: ['batch', 'operation', 'max-polls', 'poll-ms', 'scheduler-wait-ms', 'capacity-wait-ms', 'capacity-poll-ms'], booleans: ['confirm', 'accept-unknown-result'] },
  'batch status': { strings: ['batch'] }, 'batch register': {},
  'video execute': { strings:['batch','selection','episodes','concurrency','expect-scope','max-polls','poll-ms','scheduler-wait-ms','capacity-wait-ms','capacity-poll-ms'], booleans:['confirm','verify-av'] },
  'video run': { strings:['provider','model','batch','selection','episodes','concurrency','expect-scope','max-polls','poll-ms','scheduler-wait-ms','capacity-wait-ms','capacity-poll-ms','retry-of','delivery-root','authorization-id','review-cost'], booleans:['confirm','verify-av','accept-unknown-result','submit-only','continue-submission','new-version'] },
  'images auth-status': {},
  'images prepare': { strings:['batch','preparation','python'] },
  'images collect': { strings:['preparation','python'] },
  'images plan': { strings:['episodes','selection','assets','profile','submission-mode','restart-of'],booleans:['all-episodes'] },
  'images run': { strings:['plan','accept-existing-unknown','capacity-wait-ms','capacity-poll-ms'],booleans:['confirm','accept-unknown-result','summary'] }, 'images resume': { strings:['plan','capacity-wait-ms','capacity-poll-ms'],booleans:['summary'] },
  'images status': { strings:['plan'],booleans:['summary'] }, 'images recover': { strings:['operation'] },
  'images attach-result': { strings:['operation','file','expected-sha256'],booleans:['confirm-result-link'] },
  'images resolve': { strings:['operation','outcome','evidence'],booleans:['confirm-resolution'] },
  'images retry': { strings:['operation','capacity-wait-ms','capacity-poll-ms'],booleans:['confirm','summary'] },
};
function capacityOptions(v:Record<string,Value>){
  const capacityWaitMs=number(v,'capacity-wait-ms'),capacityPollMs=number(v,'capacity-poll-ms');
  if(capacityWaitMs!==undefined&&capacityWaitMs>300000)fail('CLI_ARGUMENT','--capacity-wait-ms must be 0–300000.');
  if(capacityPollMs!==undefined&&(capacityPollMs<10||capacityPollMs>60000))fail('CLI_ARGUMENT','--capacity-poll-ms must be 10–60000.');
  return {...(capacityWaitMs===undefined?{}:{capacityWaitMs}),...(capacityPollMs===undefined?{}:{capacityPollMs})};
}
function pollOptions(v: Record<string, Value>) {
  const maxPolls = number(v, 'max-polls'), pollIntervalMs = number(v, 'poll-ms');
  if (maxPolls !== undefined && (maxPolls < 1 || maxPolls > 720)) fail('CLI_ARGUMENT', '--max-polls must be 1–720.');
  if (pollIntervalMs !== undefined && pollIntervalMs > 60000) fail('CLI_ARGUMENT', '--poll-ms must be 0–60000.');
  return { ...(maxPolls !== undefined ? { maxPolls } : {}), ...(pollIntervalMs !== undefined ? { pollIntervalMs } : {}) };
}
function jobExit(job: { status: string; lastError?: unknown }) { return ['prepared', 'failed', 'cancelled', 'submit_unknown', 'query_unknown'].includes(job.status) || job.lastError ? 2 : 0; }
export interface CliResult { exitCode: number; data: unknown }
export async function runCli(args: string[], injected?: VideoWorkflowDependencies & { irClient?: ContextIrClient; irPersistence?: IrPersistence }, imageInjected?: ImageDependencies): Promise<CliResult> {
  try {
    if (!args.length || args.includes('--help') || args[0] === 'help') return { exitCode: 0, data: HELP };
    if (args[0] === '--version') return { exitCode: 0, data: VERSION };
    const count = ['assets', 'auth', 'batch', 'images', 'video', 'prompts','seedance','yingman','nzt','zhiying'].includes(args[0] ?? '') ? 2 : 1, command = args.slice(0, count).join(' '), spec = flags[command];
    if (!spec) fail('CLI_ARGUMENT', 'Unknown command. Run --help.');
    const options: Record<string, { type: 'string' | 'boolean' }> = { root: { type: 'string' }, json: { type: 'boolean' } };
    if (command !== 'prompts replace') options['runtime-dir'] = { type: 'string' };
    for (const name of spec.strings ?? []) options[name] = { type: 'string' };
    for (const name of spec.booleans ?? []) options[name] = { type: 'boolean' };
    let v: Record<string, Value>;
    try {
      const parsed = parseArgs({ args: args.slice(count), options, strict: true, allowPositionals: false, tokens: true });
      if (['video execute','video run','prompts replace','yingman collect','seedance collect'].includes(command)) {
        const names = parsed.tokens.filter(token => token.kind === 'option').map(token => token.name);
        if (new Set(names).size !== names.length) fail('CLI_ARGUMENT', 'Specify each option once.');
      }
      v = parsed.values as Record<string, Value>;
    }
    catch { return fail('CLI_ARGUMENT', 'Invalid command options. Run --help; values and secrets are not echoed.'); }
    if(command==='zhiying auth-status'){
      const config=await zhiyingCredentialStatus();
      const diagnostics=v.remote&&config.configured?await (await ZhiyingClient.configured()).diagnostics():undefined;
      return {exitCode:v.remote&&!config.configured?2:0,data:{...config,models:ZY.options,diagnostics,liveGenerationVerified:false}};
    }
    if(command==='nzt auth-status'){
      const config=await nztCredentialStatus();
      const diagnostics=v.remote&&config.configured?await (await NztClient.configured()).diagnostics():undefined;
      return {exitCode:v.remote&&!config.configured?2:0,data:{...config,model:NZT,diagnostics,liveGenerationVerified:false}};
    }
    if (command === 'yingman auth-status') {
      const model=v.model??YM;
      if(!isYingman(model))fail('CLI_ARGUMENT','请选择已支持的萤漫型号。');
      const config=await yingmanCredentialStatus();
      const account=v.remote?await (await YingmanClient.configured()).account(model):undefined;
      return {exitCode:0,data:{...config,model,billing:yingmanBilling(model),authenticated:account?true:null,balance:account?.funds,route:'auto',routeLabel:'平台自动选线',liveGenerationVerified:false}};
    }
    if (command === 'auth status') return { exitCode: 0, data: { ...(await credentialStatus()), provider: 'Metaso', model: 'MiniMax-H3', liveCheckPerformed: false } };
    if (command === 'images auth-status') {
      const {provider, model} = await loadImageProfile();
      return {exitCode:0,data:{...await imageCredentialStatus(),provider,requestedModel:model,liveCheckPerformed:false}};
    }
    const root = resolve(required(v, 'root'));
    if(command==='yingman collect'||command==='seedance collect')return await collectYingman(root,{
      episodes:(v.episodes as string|undefined)?.split(','),selection:v.selection?await readJson(resolve(required(v,'selection'))):undefined,
      operation:v.operation as string|undefined,task:v.task as string|undefined,batch:v.batch as string|undefined,
      version:number(v,'version'),allVersions:v['all-versions']===true,wait:v.wait===true,runtime:v['runtime-dir'] as string|undefined
    },command==='seedance collect');
    if(command==='seedance checklist'||command==='yingman checklist') {
      const data=await seedChecklist(root,required(v,'episode'),command==='yingman checklist',(v.segments as string|undefined)?.split(','));
      return {exitCode:data.segments.some(s=>s.issues.length)?2:0,data};
    }
    // Local workflow branches precede even construction of the lazy network/credential adapter.
    if (command === 'prompts replace') return { exitCode: 0, data: await replaceSegmentPrompt(root, {
      episodeId: required(v, 'episode'), segmentId: required(v, 'segment'), file: required(v, 'file'),
      expectedSha256: v['expected-sha256'] as string | undefined, expectedPromptHash: v['expected-prompt-hash'] as string | undefined,
      narrationCues: v['narration-cues'] as string | undefined,
    }) };
    if(command==='images prepare')return {exitCode:0,data:await prepareImages(root,{batch:v.batch as string|undefined,preparation:v.preparation as string|undefined,python:v.python as string|undefined})};
    if(command==='images collect'){
      const data=await collectImages(root,{preparation:required(v,'preparation'),python:v.python as string|undefined});return {exitCode:data.complete?0:2,data};
    }
    if (command.startsWith('images ')) {
      const secrets=[process.env.METASOCLI_IMAGE_API_KEY??''];
      let imageClient:Promise<YicImageClient>|undefined;
      const readyImageClient=()=>imageClient??=(async()=>{const key=await loadImageApiKey();secrets.push(key);return new YicImageClient(key);})();
      const imageDeps:ImageDependencies={...imageInjected,...(v['runtime-dir']?{runtimeRoot:resolve(required(v,'runtime-dir'))}:{}),
        client:imageInjected?.client??{async prepare(){await readyImageClient();},async create(root,input,profile){return (await readyImageClient()).create(root,input,profile);}}};
      let data:unknown,exitCode=0;
      if(command==='images plan')data=await createImagePlan(root,{...(v.episodes?{episodes:required(v,'episodes').split(',').map(s=>s.trim())}:{}),
        ...(v.assets?{assets:required(v,'assets').split(',').map(s=>s.trim())}:{}),...(v.selection?{selection:await readJson(resolve(required(v,'selection')))}:{}),
        allEpisodes:v['all-episodes']===true,profile:await loadImageProfile(v.profile as string|undefined),submissionMode:required(v,'submission-mode'),...(v['restart-of']?{restartOf:required(v,'restart-of')}:{})});
      else if(command==='images status')data=v.summary?await imageSummary(root,required(v,'plan')):await imageStatus(root,v.plan as string|undefined);
      else if(command==='images run'||command==='images resume'||command==='images retry') {
        Object.assign(imageDeps,capacityOptions(v));
        if(command!=='images resume'&&v.confirm!==true)fail('IMAGE_NOT_AUTHORIZED','Authorize this image provider and frozen scope/new attempt before --confirm.');
        if(v['accept-existing-unknown']!==undefined)imageDeps.acceptExistingUnknown=required(v,'accept-existing-unknown').split(',').map(s=>s.trim());
        const retryOf=command==='images retry'?required(v,'operation'):undefined;
        const id=retryOf?(await readImageJob(root,retryOf)).planId:required(v,'plan');
        const result=await runImages(root,id,command!=='images resume',imageDeps,retryOf,v['accept-unknown-result']===true);data=v.summary?await imageSummary(root,id,result):result;exitCode=result.run?.status==='complete'?0:2;
      }else if(command==='images recover'){const job=await recoverImage(root,required(v,'operation'),imageDeps);data=job;exitCode=job.status==='registered'?0:2;}
      else if(command==='images attach-result')data=await attachImageResult(root,required(v,'operation'),resolve(required(v,'file')),required(v,'expected-sha256'),v['confirm-result-link']===true,imageDeps);
      else if(command==='images resolve')data=await resolveImage(root,required(v,'operation'),required(v,'outcome'),await readJson(resolve(required(v,'evidence'))),v['confirm-resolution']===true,imageDeps);
      return {exitCode,data:redact(data,secrets)};
    }
    let lazyClient: Promise<MetasoClient> | undefined;
    const readyClient = () => lazyClient ??= loadApiKey().then(key => new MetasoClient(key));
    // Local contracts/authorization are checked before any credential access or transport.
    const deps = async (): Promise<JobDependencies> => ({ ...(injected ?? { client: {
      async prepare() { await readyClient(); },
      async create(request) { return (await readyClient()).create(request); }, async query(taskId) { return (await readyClient()).query(taskId); },
    } }), ...(v['runtime-dir'] ? { runtimeRoot: resolve(required(v, 'runtime-dir')) } : {}) });
    const irDeps = async (): Promise<IrDependencies> => {
      if (!injected) return { client: new MetasoClient(await loadApiKey()) };
      if (!injected.irClient) fail('IR_CLIENT_MISSING', 'Injected dependencies require a separate IR client.');
      return { client: injected.irClient, fetcher: injected.fetcher, persistence: injected.irPersistence, sleep: injected.sleep };
    };
    if (command === 'init') return { exitCode: 0, data: await initializeStory(root, typeof v.name === 'string' ? v.name : basename(root)) };
    if (command === 'video execute' || command === 'video run') {
      const input={
        ...(v.batch===undefined?{}:{batch:required(v,'batch')}),
        ...(v.selection===undefined?{}:{selection:await readJson(resolve(required(v,'selection')))}),
        ...(v.episodes===undefined?{}:{episodes:required(v,'episodes').split(',').map(s=>s.trim())}),
        concurrency:number(v,'concurrency'),expectScope:v['expect-scope'] as string|undefined,
        confirm:v.confirm===true,verifyAv:v['verify-av']===true,
        options:{...pollOptions(v),...capacityOptions(v),schedulerWaitMs:number(v,'scheduler-wait-ms')}
      };
      if(v['review-cost']!==undefined&&(v.provider!=='zhiying'||!v['continue-submission']||!v['authorization-id']||v['new-version']||v['retry-of']))
        fail('CLI_ARGUMENT','复核费用需要原智赢批次、明确续发和独立授权 ID。');
      if(v['authorization-id']!==undefined&&(v.provider!=='zhiying'||!v['new-version']&&!v['review-cost']))
        fail('CLI_ARGUMENT','授权 ID 只能用于智赢明确另做一版或复核超价后续发。');
      if(v.provider==='zhiying'||isZyModel(v.model)){
        const model=v.model??(input.batch?(await readPlan(root,input.batch)).model:undefined);
        if(command!=='video run'||v.provider!=='zhiying'||!isZyModel(model))
          fail('CLI_ARGUMENT','智赢需指定 --provider zhiying 和准确专线型号。');
        v.model=model;
      }else if(v.provider==='nzt'||isNztModel(v.model)){
        const model=v.model??(input.batch?(await readPlan(root,input.batch)).model:NZT);
        if(command!=='video run'||v.provider!=='nzt'||!isNztModel(model))
          fail('CLI_ARGUMENT','牛炸天请使用 --provider nzt 和对应的狗子 2.5 或 Wan 3 型号。');
        v.model=model;
      }else if(v.provider!==undefined && (v.provider!=='yingman'||(v.model!==undefined&&!isYingman(v.model))) ||
         isYingman(v.model)&&v.provider!=='yingman')fail('CLI_ARGUMENT','Use --provider yingman with seedance-2.5-max or guan-seedance-2.5.');
      if(v['new-version']&&!v['submit-only']||v['submit-only']&&(v.provider!=='yingman'&&v.provider!=='nzt'&&v.provider!=='zhiying'||!v.batch||!v['expect-scope']||!v.confirm)||
        (v['continue-submission']||v['delivery-root'])&&!v['submit-only'])fail('CLI_ARGUMENT','提交即返回需要原平台批次、范围哈希和确认。');
      if(v.provider==='yingman'&&v.model===undefined){
        const model=input.batch?(await readPlan(root,input.batch)).model:YM;
        if(!isYingman(model))fail('CLI_ARGUMENT','指定的批次不属于萤漫。');
        v.model=model;
      }
      if(command==='video run' && (v.model!==undefined || (input.batch && await hasSeedPlan(root,input.batch)))) {
        if(v['accept-unknown-result']&&!v['retry-of'])fail('CLI_ARGUMENT','An unknown retry must name its original operation.');
        return await runSeedance(root,{...input,model:v.model as string|undefined,runtime:v['runtime-dir'] as string|undefined,...pollOptions(v),...capacityOptions(v),
          reviewCost:v['review-cost'] as string|undefined,authorizationId:v['authorization-id'] as string|undefined,another:v['new-version']===true,submitOnly:v['submit-only']===true,continueSubmission:v['continue-submission']===true,deliveryRoot:v['delivery-root'] as string|undefined,
          retryOf:v['retry-of'] as string|undefined,acceptUnknown:v['accept-unknown-result']===true});
      }
      if(v['retry-of']||v['accept-unknown-result'])fail('CLI_ARGUMENT','Use the original H3 retry command for a Metaso operation.');
      return await (command === 'video run' ? runVideo : executeVideo)(root,input, await deps());
    }
    if (command === 'batch plan') return { exitCode: 0, data: await createBatchPlan(root, {
      ...(v.episodes !== undefined ? { episodes: required(v, 'episodes').split(',').map(id => id.trim()) } : {}),
      ...(v.selection !== undefined ? { selection: await readJson(resolve(required(v, 'selection'))) } : {}),
      allEpisodes: v['all-episodes'] === true, concurrency: number(v, 'concurrency'),
    }) };
    if (command === 'batch status') return { exitCode: 0, data: { ...await batchStatus(root, required(v, 'batch')),
      capacity: capacitySnapshot(root, await inspectRuntime(v['runtime-dir'] as string | undefined ?? injected?.runtimeRoot)) } };
    if (command === 'batch register') {
      const ledger = await reconcileRuntime(root, v['runtime-dir'] as string | undefined ?? injected?.runtimeRoot);
      return { exitCode: 0, data: { registeredProjects: ledger.projects, occupied: occupied(ledger), limit: 4, liveCheckPerformed: false, capacity: capacitySnapshot(root, ledger) } };
    }
    if (command === 'batch run' || command === 'batch resume' || command === 'batch retry') {
      if (command === 'batch retry' && v.confirm !== true) return { exitCode: 2, data: { error: { code: 'GENERATION_NOT_AUTHORIZED', message: 'batch retry needs current explicit confirmation for one new attempt.' } } };
      if(v['accept-existing-unknown']!==undefined&&command!=='batch run')fail('GENERATION_NOT_AUTHORIZED','Only batch run --confirm may add a scoped unknown acknowledgement.');
      if (command === 'batch run' && v.confirm !== true) fail('GENERATION_NOT_AUTHORIZED', 'batch run needs authorization for the frozen scope and inline IR.');
      const id = required(v, 'batch'), plan = await loadBatch(root, id), polling = pollOptions(v), capacity = capacityOptions(v), wait = number(v, 'scheduler-wait-ms');
      if (wait !== undefined && wait > 300000) fail('CLI_ARGUMENT', '--scheduler-wait-ms must be 0–300000.');
      if (command === 'batch resume' && !await loadBatchRun(root, plan)) fail('GENERATION_NOT_AUTHORIZED', 'No saved batch authorization; resume cannot authorize new work.');
      const dependencies = await deps();
      const old = command === 'batch retry' ? required(v, 'operation') : undefined;
      if (old) await authorizeBatchRetry(root, id, old, v.confirm === true, v['accept-unknown-result'] === true, dependencies);
      const result = await runBatch(root, id, command === 'batch run', { ...dependencies, ...(v['accept-existing-unknown']?{acceptExistingUnknown:required(v,'accept-existing-unknown').split(',').map(s=>s.trim())}:{}), ...(old ? { retryOperationId: old } : {}), ...(!injected ? { onStart: (summary: unknown) => { process.stderr.write(JSON.stringify({ event: 'batch-start', summary }) + '\n'); } } : {}) }, { ...polling, ...capacity, ...(wait === undefined ? {} : { schedulerWaitMs: wait }) });
      return { exitCode: result.run?.status === 'complete' ? 0 : 2, data: result };
    }
    if (command === 'import') {
      let draft: unknown;
      if (v.draft) {
        if (['file', 'kind', 'episode', 'duration'].some(k => v[k] !== undefined)) fail('CLI_ARGUMENT', '--draft cannot be combined with single-file import options.');
        const file = resolve(required(v, 'draft')); draft = await readJson(file);
        if (draft && typeof draft === 'object' && 'source' in draft && typeof draft.source === 'string') draft = { ...draft, source: resolve(dirname(file), draft.source) };
      } else {
        const source = resolve(required(v, 'file')), text = normalizeText(await readStable(source));
        draft = { source, kind: required(v, 'kind'), episodeId: required(v, 'episode'), segments: [{ id: 's1', start: 0, end: text.length, duration: durationNumber(v) }] };
      }
      const story = await importStory(root, draft, v.replace === true);
      return { exitCode: 0, data: { projectId: story.projectId, revision: story.revision, episodes: story.episodes.map(e => ({ id: e.id, kind: e.kind, segments: e.segments.length })), assets: await inspectAssets(root) } };
    }
    if (command === 'assets list') return { exitCode: 0, data: await inspectAssets(root) };
    if (command === 'assets register') {
      if (v.provenance !== undefined && !['user', 'imagegen'].includes(String(v.provenance))) fail('CLI_ARGUMENT', 'Unsupported provenance.');
      const asset = await registerAsset(root, required(v, 'id'), { file: v.file as string | undefined, url: v.url as string | undefined, provenance: v.provenance as 'user' | 'imagegen' | undefined, expectedSha256: v['expected-sha256'] as string | undefined }, injected?.fetcher);
      return { exitCode: 0, data: { assetId: asset.recipe.assetId, recipeHash: asset.recipeHash, sha256: asset.media?.sha256 } };
    }
    if (command === 'plan') {
      if (v['from-context-ir'] !== undefined || v.review !== undefined) {
        if (v.episode !== undefined || v.workflow !== undefined) fail('CLI_ARGUMENT', '--from-context-ir/--review cannot be combined with --episode/--workflow.');
        return { exitCode: 0, data: await createPlanFromContextIr(root, required(v, 'from-context-ir'), await readJson(resolve(required(v, 'review')))) };
      }
      if (v.workflow !== undefined && v.workflow !== 'h3-inline-ir' && v.workflow !== 'h3-context-ir') fail('CLI_ARGUMENT', '--workflow must be h3-inline-ir or h3-context-ir.');
      return { exitCode: 0, data: await createPlan(root, required(v, 'episode'), v.workflow as 'h3-inline-ir' | 'h3-context-ir' | undefined) };
    }
    if (command === 'context-ir') {
      if (v.confirm !== true) fail('GENERATION_NOT_AUTHORIZED', 'Authorize the independent paid IR stage before using --confirm.');
      const polling = pollOptions(v), planId = required(v, 'plan'), segmentId = required(v, 'segment');
      if (v['retry-of']) parse(z.uuid(), v['retry-of']);
      const dependencies = await irDeps();
      let operation = await submitContextIr(root, planId, segmentId, true, dependencies, v['retry-of'] as string | undefined);
      if (!v['submit-only'] && ['queued', 'running', 'query_unknown', 'enhanced'].includes(operation.status)) operation = await resumeContextIr(root, operation.operationId, dependencies, polling);
      return { exitCode: jobExit(operation), data: operation };
    }
    if (['status','resume','download','attach-task'].includes(command) && typeof v.operation==='string'){
      const job=await seedOperation(root,v.operation);
      if(job){
        if(command==='attach-task')return {exitCode:0,data:await attachSeedTask(root,job,required(v,'task'),v['confirm-task-link']===true,v['runtime-dir'] as string|undefined)};
        if(command==='status'&&!v.remote)return {exitCode:0,data:job.provider==='yingman'||job.provider==='nzt'||job.provider==='zhiying'?await localYingmanStatus(root,job):job};
        return await runSeedance(root,{batch:job.planId,operation:job.operationId,confirm:true,verifyAv:false,
          runtime:v['runtime-dir'] as string|undefined,...pollOptions(v),...(['status','download'].includes(command)?{maxPolls:1}:{}),observeOnly:command==='status',recheck:command==='status'||command==='resume'?command:undefined});
      }
    }
    if (command === 'status' && v.remote) {
      const operationId = required(v, 'operation');
      const job = await operationKind(root, operationId) === 'ir'
        ? await resumeContextIr(root, operationId, await irDeps(), { maxPolls: 1, observeOnly: true })
        : await resume(root, operationId, await deps(), { maxPolls: 1, download: false, observeOnly: true });
      return { exitCode: jobExit(job), data: job };
    }
    if (command === 'status' || command === 'doctor') {
      const story = await loadStory(root), assets = await inspectAssets(root);
      const selected = v.operation ? required(v, 'operation') : undefined, kind = selected ? await operationKind(root, selected) : undefined;
      const jobs = selected ? (kind === 'video' ? [await readJob(root, selected)] : []) : await listJobs(root);
      const contextIrOperations = selected ? (kind === 'ir' ? [await readIrOperation(root, selected)] : []) : await listIrOperations(root);
      if (contextIrOperations.some(ir => jobs.some(job => job.operationId === ir.operationId))) fail('OPERATION_CONFLICT', 'Operation ID exists in both namespaces.');
      const videoRetries = await Promise.all((await listVideoRetries(root)).map(a => retryProgress(root, a)));
      return { exitCode: 0, data: { version: VERSION, projectId: story.projectId, revision: story.revision, episodes: story.episodes.map(e => e.id), assets, jobs, contextIrOperations, videoRetries,
        capacity:capacitySnapshot(root,await inspectRuntime(v['runtime-dir'] as string|undefined??injected?.runtimeRoot)),
        ...(command === 'doctor' ? { node: process.version, credentials: await credentialStatus(), missingAssets: assets.filter(a => a.status !== 'ready').map(a => a.assetId), nativeApiVerifiedLive: false } : {}) } };
    }
    if (command === 'attach-task') {
      const operationId = required(v, 'operation'), taskId = required(v, 'task');
      return { exitCode: 0, data: await operationKind(root, operationId) === 'ir'
        ? await attachContextIrTask(root, operationId, taskId, v['confirm-task-link'] === true, await irDeps())
        : await attachTask(root, operationId, taskId, v['confirm-task-link'] === true, await deps()) };
    }
    if (command === 'resume' || command === 'download') {
      const operationId = required(v, 'operation'), polling = pollOptions(v), kind = await operationKind(root, operationId);
      if (kind === 'ir' && command === 'download') fail('IR_NOT_VIDEO', 'IR produces a managed prompt file, not a video to download.');
      const job = kind === 'ir' ? await resumeContextIr(root, operationId, await irDeps(), polling)
        : await resume(root, operationId, await deps(), command === 'download' ? { maxPolls: 1, observeOnly: true, redownloadMissing: v['redownload-missing'] === true } : polling);
      return { exitCode: jobExit(job), data: job };
    }
    if (command === 'generate') {
      if (v.confirm !== true) fail('GENERATION_NOT_AUTHORIZED', 'Review the plan, then use --confirm only within explicit paid-generation authorization.');
      const polling = pollOptions(v); // Validate every execution option before any paid request.
      const plan = await loadPlan(root, required(v, 'plan'));
      if (plan.workflow?.stage === 'prepare') fail('IR_PREPARE_NOT_VIDEO', 'Use context-ir --plan <id> --segment <id> --confirm, review its result, then derive a video plan.');
      if (v['retry-of'] && !v.segment) fail('CLI_ARGUMENT', '--retry-of requires exactly one --segment.');
      if (v['accept-unknown-result'] && (!v['retry-of'] || !v.segment)) fail('CLI_ARGUMENT', '--accept-unknown-result requires one --retry-of local operation and --segment.');
      if (v['retry-of']) parse(z.uuid(), v['retry-of']);
      const segments = v.segment ? plan.segments.filter(s => s.segmentId === v.segment) : plan.segments;
      if (!segments.length) fail('SEGMENT_MISSING', 'Segment does not exist in this plan.');
      if (segments.some(segment => segment.contextIr !== true)) fail('INLINE_IR_REQUIRED', 'New video generation requires context_ir_enabled=true. Replan the original episode with plan --episode <id> --workflow h3-inline-ir; use resume for existing tasks.');
      const dependencies = await deps();
      const jobs: Job[] = [];
      for (const segment of segments) {
          let job = await submit(root, plan.planId, segment.segmentId, true, dependencies, v['retry-of'] as string | undefined, v['accept-unknown-result'] === true);
        if (!v['submit-only'] && ['queued', 'running', 'query_unknown', 'generated', 'downloaded'].includes(job.status)) job = await resume(root, job.operationId, dependencies, polling);
        jobs.push(job); if (jobExit(job)) break;
      }
      const videoRetries = await Promise.all((await listVideoRetries(root)).filter(a => a.planId === plan.planId).map(a => retryProgress(root, a)));
      return { exitCode: jobs.some(jobExit) ? 2 : 0, data: { jobs, videoRetries } };
    }
    return fail('CLI_ARGUMENT', 'Unsupported command.');
  } catch (error) { const detail=publicError(error);return { exitCode: 1, data: { error: detail,...(args[0]==='images'&&args.includes('--summary')?{blocker:imageBlockerCategory(detail.code)}:{}),...(error instanceof Error&&'preparationProgress' in error?{preparation:error.preparationProgress}:{}) } }; }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const result = await runCli(args);
  // video execute/run emit a bounded projection of local IDs/paths/status codes.
  // Printing it (including a purely local delivery) needs no credential access.
  const secrets = (args[0] === 'video' && ['execute','run'].includes(args[1] ?? '')) || (args[0] === 'prompts' && args[1] === 'replace') ? [] : [process.env.METASO_API_KEY ?? '', process.env.METASOCLI_IMAGE_API_KEY ?? ''];
  const data = redact(result.data, secrets);
  process.stdout.write(typeof data === 'string' ? `${data}\n` : `${JSON.stringify(data, null, 2)}\n`);
  process.exitCode = result.exitCode;
}
