import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {cp,mkdir,mkdtemp,readFile,readdir,writeFile} from 'node:fs/promises';
import {join,resolve,dirname} from 'node:path';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {execFileSync,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {offlineHome,testZhiyingSkills} from './zhiying-skill-smoke.mjs';

const project=dirname(dirname(fileURLToPath(import.meta.url)));
const base=resolve(process.argv[2]??'.work/zhiying-install');
await mkdir(base,{recursive:true});
const work=await mkdtemp(join(base,'case-')),root=join(work,'project');
const env=await offlineHome(work),home=env.HOME;
const read=p=>readFile(p,'utf8'),hash=async p=>createHash('sha256').update(await readFile(p)).digest('hex');
const users=[root,home];
const ids=['zy26l1','zy26l3','zy25l1','zy25l2'];
const dir=(origin,id)=>join(origin,'.agents','skills',id);
const skill=(origin,id)=>join(dir(origin,id),'SKILL.md');
const digest=async(roots,groups)=>Promise.all(roots.flatMap(origin=>groups.flatMap(id=>
  ['SKILL.md','agents/openai.yaml'].map(name=>hash(join(dir(origin,id),name))))));
const report={work,root,home,tests:[]};
const pass=async label=>{
  report.tests.push(label);
  console.log(label);
  await writeFile(join(work,'install.json'),JSON.stringify(report,null,2));
};
const launch=(program,args,extra={})=>promisify(execFile)(program,args,{cwd:root,env:{...env,...extra},windowsHide:true,timeout:90000});
await mkdir(join(root,'.git'),{recursive:true});
assert.equal(resolve((await launch(process.execPath,['-p','require("node:os").homedir()'])).stdout.trim()),home);
for(const name of ['package.json','skills','dist','scripts/seedance-skill.mjs','scripts/install-seedance-skills.mjs'])
  await cp(join(project,name),join(root,name),{recursive:true});
const state=join(home,'disabled.json');
await writeFile(state,'[]');
// Temporary installer only. It never calls the personal Codex settings service.
await writeFile(join(root,'scripts/seedance-codex-skills.mjs'),[
  "import {readFile,readdir,writeFile} from 'node:fs/promises';",
  "import {join} from 'node:path';",
  "export async function withSkillService(cwd,env,visit){",
  " const state=join(env.HOME,'disabled.json'),disabled=new Set(JSON.parse(await readFile(state,'utf8')));",
  " const save=()=>writeFile(state,JSON.stringify([...disabled].sort()));let changes=0;",
  " return visit({async disableFile(path){disabled.add(path);await save();",
  "   if(env.BREAK_DISABLE&&++changes===2)throw Error('simulated settings interruption');return false;},",
  " async enableFile(path){disabled.delete(path);await save();return true;},",
  " async list(){const skills=[];for(const [scope,origin] of [['user',env.HOME],['repo',cwd]]){",
  "  const folder=join(origin,'.agents','skills');for(const entry of await readdir(folder)){",
  "   const path=join(folder,entry,'SKILL.md'),s=await readFile(path,'utf8');",
  "   const name=/^name: (.+)$/m.exec(s)[1].trim();skills.push({path,name,enabled:!disabled.has(path),scope});",
  "  }}return [{skills}];}});",
  "}"
].join('\n'));
const install=(scope,group,extra)=>launch(process.execPath,['scripts/install-seedance-skills.mjs',scope,group],extra);
const inject=join(work,'interrupt.mjs');
await writeFile(inject,[
  "import {registerHooks} from 'node:module';",
  "registerHooks({load(url,ctx,next){const r=next(url,ctx);",
  " if(!url.endsWith('install-seedance-skills.mjs'))return r;",
  " const token=process.env.INTERRUPT==='prep'?'applied.push(u);':'created.push(item);';",
  " return {...r,source:Buffer.from(r.source).toString().replace(token,token+\"throw Error('simulated file interruption');\")};}});"
].join('\n'));
const interrupt=kind=>({INTERRUPT:kind,NODE_OPTIONS:'--import='+pathToFileURL(inject).href});
const sentinel=skill(home,'foreign');
await mkdir(dirname(sentinel),{recursive:true});await writeFile(sentinel,'---\nname: foreign\n---\nUnrelated owner\n');
const foreign=await hash(sentinel);
const prep=join(root,'skills/yingman2/SKILL.md'),updated=await read(prep);
// An optional untouched source snapshot supports pre-release working tree upgrades.
const previous=process.argv[3]?await read(resolve(process.argv[3])):execFileSync('git',['show','3c48de7:skills/yingman2/SKILL.md'],{cwd:project,encoding:'utf8',windowsHide:true});
assert.ok(previous.includes('name: yingman2')&&!previous.includes('$zhiying'));
await writeFile(prep,previous);
for(const scope of ['--repo','--user'])await install(scope,'--yingman');
const legacy=['ym2','ym2s','nzt2','nzt-wan3'];
const before=await digest(users,legacy);
const prepOld=await digest(users,['yingman2']);
report.before={legacy:before,prepOld};
await writeFile(prep,updated);
await assert.rejects(install('--repo','--yingman-prep',interrupt('prep')),/simulated file interruption/u);
report.afterRollback=await digest(users,['yingman2']);
assert.deepEqual(report.afterRollback,prepOld);
if(process.argv[4]){
  // Caller-supplied exact pre-fix source, used only inside this temporary copy.
  const prior=await read(resolve(process.argv[4]));
  assert.ok(prior.includes('$zhiying')&&prior!==updated);
  await writeFile(prep,prior);
  for(const scope of ['--repo','--user'])await install(scope,'--yingman-prep');
  const installed=await digest(users,['yingman2']);
  await writeFile(prep,updated);
  await assert.rejects(install('--repo','--yingman-prep',interrupt('prep')),/simulated file interruption/u);
  const restored=await digest(users,['yingman2']);
  assert.deepEqual(restored,installed);
  report.currentUpgrade={installed,restored};
  await pass('previous-four-line-prep-rollback');
}
await pass('prep-upgrade-rollback');
for(const scope of ['--repo','--user']){
  await install(scope,'--yingman-prep');await install(scope,'--yingman-prep');
}
for(const origin of users)assert.ok((await read(skill(origin,'yingman2'))).includes('$zhiying'));
assert.deepEqual(await digest(users,legacy),before);
await pass('prep-only-upgrade');
const customPath=skill(home,'yingman2'),owned=await read(customPath);
await writeFile(customPath,owned+'\nlocal edit');
await assert.rejects(install('--user','--yingman-prep'),/Existing entry differs/u);
assert.equal(await read(customPath),owned+'\nlocal edit');
await writeFile(customPath,owned);
await pass('prep-custom-preserved');
const afterPrep=await digest(users,['yingman2']);
if(report.currentUpgrade)report.currentUpgrade.upgraded=afterPrep;
const empty=async origin=>{
  const files=await readdir(join(origin,'.agents','skills'));
  assert.ok(ids.every(id=>!files.includes(id)));
};
await assert.rejects(install('--repo','--zhiying',interrupt('new')),/simulated file interruption/u);
await empty(root);await pass('repo-install-rollback');
await install('--repo','--zhiying');await install('--repo','--zhiying');
await pass('repo-repeat');
const settings=await read(state);
await assert.rejects(install('--user','--zhiying',{BREAK_DISABLE:'1'}),/simulated settings interruption/u);
await empty(home);
report.settingsHashes={before:createHash('sha256').update(settings).digest('hex'),restored:await hash(state)};
assert.equal(await read(state),settings);
await pass('user-files-settings-rollback');
await install('--user','--zhiying');
const result=await digest(users,ids),active=await read(state);
await install('--user','--zhiying');
assert.deepEqual(await digest(users,ids),result);assert.equal(await read(state),active);
for(const id of ids)assert.ok(JSON.parse(active).includes(skill(root,id)));
await pass('user-repeat');
for(const [scope,origin] of [['--repo',root],['--user',home]]){
  for(const path of [skill(origin,'zy25l1'),join(dir(origin,'zy26l3'),'agents/openai.yaml')]){
    const text=await read(path);
    await writeFile(path,'foreign contents');
    await assert.rejects(install(scope,'--zhiying'),/Existing entry differs/u);
    assert.equal(await read(path),'foreign contents');
    await writeFile(path,text);
  }
  await pass(scope.slice(2)+'-custom-preserved');
}
assert.deepEqual(await digest(users,ids),result);
assert.deepEqual(await digest(users,legacy),before);
assert.deepEqual(await digest(users,['yingman2']),afterPrep);
assert.equal(await hash(sentinel),foreign);
assert.equal(await read(state),active);
Object.assign(report,{legacyUnchanged:true,sentinelPreserved:true,settingsRestored:true,ids,sha256:result});
report.afterLegacy=await digest(users,legacy);
report.settingsHashes.final=await hash(state);
await pass('legacy-and-foreign-preserved');
await testZhiyingSkills(join(work,'menu.json'),{root,isolatedHome:home});
await pass('native-menu-and-dispatch');
