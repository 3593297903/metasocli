import assert from 'node:assert/strict';
import {cp,mkdir,mkdtemp,writeFile,readFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {spawn,spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {pathToFileURL} from 'node:url';
const base=resolve(process.argv[2]??'.work/ymBD');
await mkdir(base,{recursive:true});
const work=await mkdtemp(join(base,'local-'));
for(const name of ['package.json','dist','skills/ym2','skills/ym2s','skills/nzt2','skills/nzt-wan3','skills/yingman2','scripts/seedance-skill.mjs','scripts/seedance-codex-skills.mjs','scripts/install-seedance-skills.mjs','scripts/connect-yingman-local.mjs'])
 await cp(name,join(work,name),{recursive:true});
const install=()=>spawnSync(process.execPath,['scripts/install-seedance-skills.mjs','--repo','--yingman'],{cwd:work,windowsHide:true});
for(let i=0;i<2;i++)assert.equal(install().status,0);
for(const id of ['ym2s','ym2','yingman2','nzt2','nzt-wan3']){
const entry=join(work,'.agents','skills',id,'SKILL.md');
const original=await readFile(entry,'utf8');
await writeFile(entry,'local edits');
assert.notEqual(install().status,0);assert.equal(await readFile(entry,'utf8'),'local edits');
await writeFile(entry,original);
}
const {saveYingmanApiKey,loadYingmanApiKey,YINGMAN_VIDEO_CREDENTIAL_FILE:file}=await import(pathToFileURL(join(work,'dist/yingman/credentials.js')));
const key='local-test-token-only';
const p=spawn(process.execPath,['scripts/connect-yingman-local.mjs'],{cwd:work,env:{...process.env,METASOCLI_YINGMAN_VIDEO_API_KEY:''},windowsHide:true});
const finished=once(p,'exit');
try{
 const lines=createInterface({input:p.stdout});
 const [line]=await once(lines,'line');
 const url=new URL(JSON.parse(line).setupUrl);assert.equal(url.hostname,'127.0.0.1');
 assert.match(await (await fetch(url)).text(),/type="password"/u);
 assert.equal((await fetch(url.origin)).status,404);
 const post=origin=>fetch(url,{method:'POST',headers:{origin,'content-type':'application/x-www-form-urlencoded'},body:'apiKey='+key});
 assert.equal((await post('https://invalid.example')).status,403);
 assert.equal((await post(url.origin)).status,200);
 assert.equal((await finished)[0],0);
 assert.ok(!(await readFile(file,'utf8')).includes(key));
 assert.ok(await loadYingmanApiKey({env:{}})===key);
 await assert.rejects(saveYingmanApiKey('replacement'),{code:'CREDENTIAL_EXISTS'});
 const result={work,install:true,skills:['ym2','ym2s','yingman2','nzt2','nzt-wan3'],repeat:true,conflictPreserved:true,loopback:true,origin:true,dpapi:true,overwriteBlocked:true};
 await writeFile(join(base,'local.json'),JSON.stringify(result));console.log(result);
}finally{p.kill();}
