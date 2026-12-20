import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp, rm, unlink, writeFile } from 'node:fs/promises';
import { afterEach, expect, test } from 'vitest';
import { initializeStory } from '../src/core/project.js';
import { pathIdentity } from '../src/storage/paths.js';
import { canonicalSha256, sha256Hex } from '../src/storage/canonical.js';
import type { Request } from '../src/seedance/request.js';
import * as media from '../src/zhiying/media.js';

const testRoots:string[]=[];
afterEach(async()=>{for(const root of testRoots.splice(0))await rm(root,{recursive:true,force:true});});
const x='file_'+'X'.repeat(24),y='file_'+'Y'.repeat(24),key=sha256Hex('offline');
async function setup(){
  const root=await mkdtemp(join(tmpdir(),'zy-cache-test-'));
  testRoots.push(root);
  const story=await initializeStory(root,'离线素材复核');
  function stage(name:string,batch=randomUUID(),model:Request['model']='seedance-2.6-line3',account=key){
    const assets=[{role:'reference_image',mime:'image/png',sha256:sha256Hex(name),path:name+'.png'}];
    const request={model,assets} as Request;
    const blobs=[new Blob([name],{type:'image/png'})];
    const measured=[{kind:'image' as const,seconds:0,bytes:blobs[0]!.size,md5:'',path:name+'.png'}];
    let uploads=0;
    return {batch,account,request,blobs,uploads:()=>uploads,
      run:(id:string)=>media.resolveZyMedia(root,batch,account,request,blobs,measured,async()=>{uploads++;return id;}),
      freeze:(id:string,commit:()=>Promise<void>)=>media.freezeZyMedia(root,batch,account,request,blobs,[id],commit)};
  }
  return {root,story,stage};
}
test('cross-batch and cross-line collisions block old cached IDs at the final dispatch boundary',async()=>{
  const {stage}=await setup();
  const a=stage('a'),b=stage('b',randomUUID(),'sd-2.5-fullblood-line2');
  expect(await a.run(x)).toEqual([x]);
  await expect(b.run(x)).rejects.toThrow('冲突');
  await expect(stage('a').run(x)).rejects.toThrow('冲突');
  let freezes=0;
  await expect(a.freeze(x,async()=>{freezes++;})).rejects.toThrow('冲突');
  expect(freezes).toBe(0);
  expect(await a.run(y)).toEqual([y]);
  await a.freeze(y,async()=>{freezes++;});
  expect(freezes).toBe(1);
  expect(await a.run(x)).toEqual([y]);
  expect(a.uploads()).toBe(2);
});
test('same identity can be recognized again only after a new upload in a different batch',async()=>{
  const {stage}=await setup(),a=stage('a'),alsoA=stage('a');
  expect(await a.run(x)).toEqual([x]);
  expect(await alsoA.run(x)).toEqual([x]);
  expect(alsoA.uploads()).toBe(1);
  expect(await a.run(y)).toEqual([x]);
  expect(a.uploads()).toBe(1);
  const accountB=stage('b',randomUUID(),undefined,sha256Hex('other'));
  expect(await accountB.run(x)).toEqual([x]);
  const otherStory=await setup();
  expect(await otherStory.stage('b').run(x)).toEqual([x]);
});
test('a simultaneous collision cannot freeze either identity or poison other IDs',async()=>{
  const {stage}=await setup(),a=stage('a'),b=stage('b');
  const results=await Promise.allSettled([a.run(x),b.run(x)]);
  expect(results.filter(r=>r.status==='rejected')).toHaveLength(1);
  for(const row of [a,b])await expect(row.freeze(x,async()=>{})).rejects.toThrow();
  expect(await stage('c').run(y)).toEqual([y]);
});

test.each(['lost','invalid','checksum','ambiguous'])('a %s reverse claim disables the original ID but new IDs recover',async mode=>{
  const {stage,story,root}=await setup(),a=stage('a');
  expect(await a.run(x)).toEqual([x]);
  const owner=canonicalSha256({provider:'zhiying',credentialRef:key,projectId:story.projectId,root:pathIdentity(root)});
  const path=join(root,'.metasocli/seedance/zhiying/media-ids',canonicalSha256({owner,id:x}));
  const file=join(path,'binding.json');
  if(mode==='lost')await unlink(file);
  if(mode==='invalid')await writeFile(file,'{');
  if(mode==='checksum')await writeFile(file,JSON.stringify({owner,idHash:sha256Hex(x),contents:[key],conflict:false,checksum:key}));
  if(mode==='ambiguous')await writeFile(join(path,'quarantine.json'),'{}');
  await expect(a.freeze(x,async()=>{})).rejects.toThrow('冲突');
  await expect(a.run(x)).rejects.toThrow('冲突');
  expect(a.uploads()).toBe(2);
  expect(await a.run(y)).toEqual([y]);
  expect(a.uploads()).toBe(3);
});
