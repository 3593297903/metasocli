import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, rmdir, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withSkillService } from './seedance-codex-skills.mjs';
import { seedanceEntries, zhiyingEntries } from './seedance-skill.mjs';
import { parse as yamlParse } from 'yaml';

const installRoot = await realpath(dirname(dirname(fileURLToPath(import.meta.url))));
const group=process.argv[3],ym=group==='--yingman',zy=group==='--zhiying',prep=group==='--yingman-prep';
const entries = zy ? Object.keys(zhiyingEntries) : prep ? ['yingman2'] : ym ? ['yingman2','ym2','ym2s','nzt2','nzt-wan3'] : ['ycy480sd2','ycy720sd2','yiciyuang2'];
const scope = process.argv[2];
if (!['--repo', '--user'].includes(scope) || process.argv.length !== (ym||zy||prep?4:3)) {
  throw Error('Usage: node scripts/install-seedance-skills.mjs --repo|--user [--yingman|--zhiying|--yingman-prep]');
}
if(zy&&entries.slice().sort().join(',')!=='zy25l1,zy25l2,zy26l1,zy26l3')throw Error('Missing Zhiying registry. Run npm run build first.');
if (JSON.parse(await readFile(join(installRoot, 'package.json'), 'utf8')).name !== 'metasocli') {
  throw Error('Unknown installation owner');
}
async function statIfPresent(path) {
  try { return await lstat(path); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}
async function checkedDirectory(parent, name) {
  const path = join(parent, name);
  try { await mkdir(path); } catch (error) { if (error.code !== 'EEXIST') throw error; }
  if (!(await lstat(path)).isDirectory() || relative(path, await realpath(path))) {
    throw Error('Skill installation needs a real directory at '+path);
  }
  return path;
}
const root = scope === '--repo' ? installRoot : await realpath(homedir());
if((zy||prep)&&scope==='--user'&&relative(root,homedir()))throw Error('Refuse redirected home');
const discovery = await checkedDirectory(await checkedDirectory(root, '.agents'), 'skills');
const prepared = [];
const sha256 = value => createHash('sha256').update(value).digest('hex');
// Exact previous Yingman wrappers and YAML. Normalize only links rooted in
// this installation, after verifying the prep body's original checksum.
const legacyYM={
  nzt2:[
    ['ec02f493ca353a0a0bc8f06c4b79ffc74d21ee8de72447035f3833a2e90400e0','60f1e3edfd77c4dc073b57e1809452d9197241e109499df02d47bee0be3e295e'],
    ['2919f259c9173885dc1117d4cfda5707e849ebb464d6b1110867c454a698a4f7','1d5a2a5142ac9f25eb1a71c2c193f0f8d6a2e5f136393bc55c4216c7a80fcc5f'],
    ['0883b364af981314bc697858b4603f9ef4e3bfa2f986889bcd9f31be5b098110','a5bd6d0bba7f5e545e17ebaaa50651388a4b01dacec8edd702f9b67588d21955']],
  yingman2:[
    ['3790750ffe92a7dcf0141a6af5368c5d74293a3ac11f9720b9a2af2eb72eaec7','fdaade67897b2923072bf5863560249102550fb71bbd1b5aca169ef668ff3e03'],
    ['5ec2cba2569f3506d53a96b3253a1fde9f9552483293e5a8688becbfb87f2e84','fdaade67897b2923072bf5863560249102550fb71bbd1b5aca169ef668ff3e03'],
    ['5ceec672cfab026f2b844f2a9a8bf23c3c4daf6e64e2fb22d2c6c32a7388f174','fdaade67897b2923072bf5863560249102550fb71bbd1b5aca169ef668ff3e03'],
    ['214284e4eb91413d3008d628e219ca5ea15948f3cb07ae1d20b51f2db9f6d99e','fdaade67897b2923072bf5863560249102550fb71bbd1b5aca169ef668ff3e03'],
    ['1cc174b34837eacbb55c2c0ac492046c2f9c32074bcc189b090a1c0d381fd364','fdaade67897b2923072bf5863560249102550fb71bbd1b5aca169ef668ff3e03'],
    ['dda5c17a4e26077d8839210a9d2b922762fe5ed170b047414547aed2a1d027f7','fdaade67897b2923072bf5863560249102550fb71bbd1b5aca169ef668ff3e03'],
    ['a53e68ac5c3cabdf624927936e6fbdada7f2d889e75f80678421ca3c84d4b8bf','fdaade67897b2923072bf5863560249102550fb71bbd1b5aca169ef668ff3e03'],
    ['3005eca9e0d3a857bee4954eb16837910588c7a3146601bb9fea183929caf704','fdaade67897b2923072bf5863560249102550fb71bbd1b5aca169ef668ff3e03'],
    ['8532eecaf8b37544cf5660ecafbf46dc2d5676854c502bbfbf065a7f208c8008','fdaade67897b2923072bf5863560249102550fb71bbd1b5aca169ef668ff3e03'],
    ['0acee9d66e62e81295cb34b5584c6a791372af8614d29155a3c9a33eceaa90bb','fdaade67897b2923072bf5863560249102550fb71bbd1b5aca169ef668ff3e03'],
    ['74b26e891c6d56ed0d8b08ef9012297da6be8967950ac2bc264c6e5c89005f90','fdaade67897b2923072bf5863560249102550fb71bbd1b5aca169ef668ff3e03'],
    ['bb15a52ec8ad6126b0e69275e02dd75b82dc3be775a93b7c440e99245117487a','fdaade67897b2923072bf5863560249102550fb71bbd1b5aca169ef668ff3e03']],
  ym2:[
    ['ab4c8606f58564ef6e729d44b3103d504dbfb73e3aa6490c876e6728d2c62aa3','750b6dd18dbb8ce1eacb14fc27ac7af6ed6c088554b602920ca7581d1cbbe3b1'],
    ['5f1a5e3310eaad8f22820aaea84abca12b87e09adce0c486d1dae4a64a0b3c75','f281ce96242df12e5a7042b66972e42abc8356da7d13be55de85be4c1d104dbf']]
};
function knownYingman(id,wrapper,yaml,from=scope){
  const yamlHash=sha256(yaml);
  if(id==='yingman2'){
    const match=wrapper.match(/(<!-- metasocli-prep-sha256 ([a-f0-9]{64}) -->)\n([\s\S]+)$/u);
    if(!match||sha256(match[3])!==match[2])return false;
    wrapper=wrapper.replace(match[1],'<!-- verified -->');
  }
  if(from==='--user'){
    const prefix=installRoot.replaceAll('\\','/')+'/';
    if([...wrapper.matchAll(/\]\(<([^>]+)>\)/gu)].some(m=>!m[1].startsWith(prefix)))return false;
    wrapper=wrapper.replaceAll('(<'+prefix,'(<../../../');
  }
  const wrapperHash=sha256(wrapper);
  return legacyYM[id]?.some(([w,y])=>w===wrapperHash&&y===yamlHash)??false;
}
async function checkedText(path){
  const stat=await lstat(path);
  if(!stat.isFile()||stat.nlink!==1||relative(path,await realpath(path)))throw Error('Unsafe entry at '+path);
  return readFile(path,'utf8');
}
const updates=[];
for (const id of entries) {
  if (scope === '--user') {
    const other = join(root, '.codex', 'skills', id);
    if (await statIfPresent(other)) throw Error('Another user-level entry exists at '+other);
  }
  const name=seedanceEntries[id].skillName??id;
  const source = join(installRoot, 'skills', id);
  const body = await checkedText(join(source, 'SKILL.md'));
  const header = body.match(/^---\r?\n[\s\S]+?\r?\n---\r?\n/u)?.[0];
  if (!header?.includes('name: '+name+'\n') && !header?.includes('name: '+name+'\r\n')) throw Error('Unexpected skill identity '+id);
  const link = scope === '--repo' ? '../../../skills/'+id+'/SKILL.md' :
    join(source, 'SKILL.md').replaceAll('\\', '/');
  const usage = seedanceEntries[id].purpose === 'story'
    ? '，按正文整理剧本、准备素材并交付逐集分镜清单。'
    : zy?'。智赢手打口令可能共同加载 zhiying2。将完整当轮原话交给脚本按全文识别专线。仅实际点击本候选时才传 selectedInUI。缺少完整口令且未点选时不得猜线或下单。'
      : '，依据用户原话区分选型、讨论和明确生成的集段。';
  const pointer = header+'\n读取[项目技能正文](<'+link+'>)'+usage+'\n';
  let wrapper = pointer;
  const dest = join(discovery, id);
  if(seedanceEntries[id].purpose==='story'){
    // Give explicit selection the full instructions on its first model turn.
    // Links in an installed user entry must still resolve into the same package.
    const destLink = path => (scope==='--repo' ? relative(dest,path) : path).replaceAll('\\','/');
    const expanded = body.slice(header.length).trim().replace(
      /\]\((\.\.?\/[^)]+)\)/gu,(_match,target)=>'](<'+destLink(join(source,target))+'>)');
    const content='安装根见[本包 package.json](<'+destLink(join(installRoot,'package.json'))+'>) 所在目录。\n\n'+expanded+'\n';
    wrapper=pointer+'\n<!-- metasocli-prep-sha256 '+sha256(content)+' -->\n'+content;
  }
  const yaml = await checkedText(join(source, 'agents', 'openai.yaml'));
  if(zy){
    const ui=yamlParse(yaml),trigger=seedanceEntries[id].trigger;
    if(yamlParse(header.slice(3).trim().slice(0,-3)).name!==name||
        ui.interface?.default_prompt!==trigger||ui.interface?.display_name!==trigger.slice(1)||
        ui.policy?.allow_implicit_invocation!==false)throw Error('Unexpected Zhiying identity '+id);
  }
  const already = await statIfPresent(dest);
  if(prep&&!already)throw Error('No installed preparation entry to refresh: '+dest);
  let previousWrapper;
  if (already) {
    if (!already.isDirectory() || relative(dest, await realpath(dest))) throw Error('Unexpected skill path '+dest);
    if(zy||prep)await checkEntryDirectory(dest);
    if(ym||prep||zy){
      const a=join(dest,'SKILL.md'),b=join(dest,'agents','openai.yaml');
      const old=await checkedText(a),ui=await checkedText(b);
      if(old!==wrapper||ui!==yaml){
        if(zy||!knownYingman(id,old,ui))throw Error('Existing entry differs at '+dest);
        updates.push({path:a,old,next:wrapper},{path:b,old:ui,next:yaml});
      }
    }else for (const [name, expected] of [['SKILL.md', wrapper], ['agents/openai.yaml', yaml]]) {
      const path = join(dest, name);
      if (!(await lstat(path)).isFile() || relative(path, await realpath(path))) throw Error('Existing entry differs at '+path);
      const actual=await readFile(path,'utf8');
      if(actual===expected)continue;
      // Upgrade only our exact historical pointer or an intact, checksummed
      // full story wrapper. Local edits or another installation must survive.
      if(name==='SKILL.md' && seedanceEntries[id].purpose==='story' && actual.startsWith(pointer)){
        const prior=actual.slice(pointer.length).match(/^\n<!-- metasocli-prep-sha256 ([a-f0-9]{64}) -->\n([\s\S]+)$/u);
        if(actual===pointer || (prior && sha256(prior[2])===prior[1])){previousWrapper=actual;continue;}
      }
      throw Error('Existing entry differs at '+path);
    }
  }
  prepared.push({id,name, dest, already: !!already, previousWrapper, wrapper, yaml});
}
async function checkEntryDirectory(path){
  for(const [dir,expected] of [[path,['SKILL.md','agents']],[join(path,'agents'),['openai.yaml']]]){
    if(!(await lstat(dir)).isDirectory()||relative(dir,await realpath(dir))||
       (await readdir(dir)).sort().join('/')!==expected.join('/'))throw Error('Unexpected skill directory '+dir);
  }
}
async function upgradeYingman(){
  if(!updates.length)return;
  const stage=await mkdtemp(join(discovery,'.ym-upgrade-'));
  const applied=[];
  let preserve=false;
  try{
    for(const [i,u] of updates.entries()){
      u.backup=join(stage,i+'.old');u.staged=join(stage,i+'.next');
      await writeFile(u.backup,u.old);await writeFile(u.staged,u.next);
    }
    for(const u of updates){
      if(await checkedText(u.path)!==u.old)throw Error('Entry changed at '+u.path);
      if(u.next===u.old)continue;
      await rename(u.staged,u.path);applied.push(u);
    }
  }catch(error){
    preserve=true;
    for(const u of applied.reverse()){
      if(await checkedText(u.path)!==u.next)throw Error('Concurrent edit, backups in '+stage);
      await rename(u.backup,u.path);
    }
    preserve=false;throw error;
  }finally{
    if(!preserve&&dirname(stage)===discovery)await rm(stage,{recursive:true,force:true});
  }
}
async function installFiles(created){
await upgradeYingman();
for (const item of prepared) {
  if (!item.already || item.previousWrapper!==undefined) {
    const stage = await mkdtemp(join(discovery, '.'+item.id+'-'));
    try {
      await writeFile(join(stage, 'SKILL.md'), item.wrapper);
      if(item.already){
        const path=join(item.dest,'SKILL.md');
        if(await readFile(path,'utf8')!==item.previousWrapper)throw Error('Existing entry changed at '+path);
        await rename(join(stage,'SKILL.md'),path);
      } else {
        await mkdir(join(stage, 'agents'));
        await writeFile(join(stage, 'agents', 'openai.yaml'), item.yaml);
        await rename(stage, item.dest);
        created.push(item);
      }
    } finally {
      if (dirname(stage) === discovery) await rm(stage, {recursive: true, force: true});
    }
  }
  if(!zy&&!prep)console.log(item.dest);
}
}
async function register(service,disabled){

    const [row]=await service.list([installRoot]);
    for(const item of prepared){
      const installed=join(item.dest,'SKILL.md');
      const enabledUser=row.skills.find(s=>s.name===item.name && s.enabled && s.scope==='user' && !relative(s.path,installed));
      if(!enabledUser) throw Error('Codex has not enabled the installed entry: '+installed);
      const repoFile=join(installRoot,'.agents','skills',item.id,'SKILL.md');
      const duplicate=row.skills.find(s=>s.name===item.name && s.scope==='repo' && !relative(s.path,repoFile));
      if(duplicate?.enabled)disabled.push(repoFile);
      if(duplicate?.enabled && await service.disableFile(repoFile)!==false) {
        throw Error('Codex did not disable the duplicate entry at '+repoFile);
      }
    }
    const [verified]=await service.list([installRoot]);
    for(const item of prepared){
      const matches=verified.skills.filter(s=>s.enabled && s.name===item.name);
      if(matches.length!==1 || relative(matches[0].path,join(item.dest,'SKILL.md'))) {
        throw Error('Expected one active Codex entry for '+item.id);
      }
    }
}

async function preflight(service){
  const [row]=await service.list([installRoot]);
  for(const item of prepared){
    const repoDir=join(installRoot,'.agents','skills',item.id);
    for(const candidate of row.skills.filter(s=>s.name===item.name)){
      if(candidate.scope==='repo'&&!relative(candidate.path,join(repoDir,'SKILL.md'))){
        await checkEntryDirectory(repoDir);
        const wrapper=await checkedText(candidate.path),yaml=await checkedText(join(repoDir,'agents/openai.yaml'));
        const prefix=installRoot.replaceAll('\\','/')+'/';
        const local=item.wrapper.replaceAll('(<'+prefix,'(<../../../');
        const normalize=s=>s.replace(/<!-- metasocli-prep-sha256 [a-f0-9]{64} -->/u,'<!-- verified -->');
        if(normalize(local)!==normalize(wrapper)||yaml!==item.yaml)throw Error('Unowned project candidate: '+candidate.path);
        if(prep&&candidate.enabled)throw Error('Preparation refresh cannot change enabled entries');
      }else if(candidate.scope!=='user'||!item.already||relative(candidate.path,join(item.dest,'SKILL.md'))||!candidate.enabled){
        throw Error('Conflicting or disabled Skill: '+candidate.path);
      }
    }
  }
}
async function installScoped(service){
  const created=[],disabled=[];
  if(service)await preflight(service);
  let installed=false;
  try{
    await installFiles(created);installed=true;
    if(service)await register(service,disabled);
  }catch(error){
    // Roll back only our own writes. A concurrent edit always wins.
    const problems=[];
    const attempt=async fn=>{try{await fn();}catch(e){problems.push(e);}};
    for(const path of disabled.reverse())await attempt(async()=>{
      if(await service.enableFile(path)!==true)throw Error('Could not restore '+path);
    });
    for(const item of created.reverse())await attempt(async()=>{
      const dir=item.dest,a=join(dir,'SKILL.md'),b=join(dir,'agents','openai.yaml');
      await checkEntryDirectory(dir);
      if(await checkedText(a)!==item.wrapper||await checkedText(b)!==item.yaml)throw Error('Concurrent edit at '+dir);
      await unlink(a);await unlink(b);await rmdir(join(dir,'agents'));await rmdir(dir);
    });
    if(installed&&updates.length)await attempt(async()=>{
      for(const u of updates)[u.old,u.next]=[u.next,u.old];
      await upgradeYingman();
    });
    if(problems.length)throw new AggregateError([error,...problems],'Review installation rollback');
    throw error;
  }
  for(const item of prepared)console.log(item.dest);
}
if(zy||prep){
  if(scope==='--user')await withSkillService(installRoot,process.env,installScoped);
  else await installScoped();
}else{
  await installFiles([]);
  if(scope==='--user')await withSkillService(installRoot,process.env,service=>register(service,[]));
}
