import { afterEach, expect, it } from 'vitest';
import { withHostedImages } from '../src/seedance/image-host.js';
import { encodeRequest } from '../src/seedance/client.js';
import type { Request } from '../src/seedance/request.js';
import type { Fetch } from '../src/metaso/transport.js';
import { sha256Hex } from '../src/storage/canonical.js';
import { cleanup, fixture, png } from './helpers.js';

afterEach(cleanup);
const high = 'seedance-2.5-i30-a10-v10-noface-v2-720p';
function picture(n: number) {
  const bytes = Uint8Array.from(png(256, 256, n));
  const file = new Blob([bytes], { type: 'image/png' });
  return { file, asset: { role:'reference_image' as const, mime:'image/png' as const, path:`assets/${n}.image`, sha256:sha256Hex(bytes) } };
}
function request(assets: Request['assets']): Request {
  const prompt = assets.map((_, i) => `@图${i+1}`).join(' ') + '。“请打开参考图1。”';
  return {model:high, assets, prompt, sourcePrompt:prompt, promptHash:sha256Hex(prompt), sourceHash:sha256Hex(prompt),
    duration:29,targetDuration:29,ratio:'9:16',requireAudio:false};
}
function host() {
  const files = new Map<string, Blob>();
  const uploads: string[] = [];
  const fetcher: Fetch = async (url, init) => {
    expect(init?.credentials).toBe('omit');
    expect(new Headers(init?.headers).has('authorization')).toBe(false);
    if (init?.method === 'POST') {
      expect(url).toBe('https://file.sang.pub/api/upload');
      const file = init.body as Blob, hash = sha256Hex(new Uint8Array(await file.arrayBuffer()));
      const link = `https://img.example/${hash}?v=${uploads.length}`;
      uploads.push(hash);files.set(link,file);
      return Response.json({code:200,data:link});
    }
    const file = files.get(url);
    return file ? new Response(file) : new Response(null, {status:404});
  };
  return {files,uploads,fetcher};
}

it('reuses seven images across resolutions and refreshes only the expired image in its original position', async () => {
  const {root} = await fixture(), api = host();
  const images = Array.from({length:7}, (_, i) => picture(i+1));
  const original = request(images.map(i=>i.asset)), files = images.map(i=>i.file);
  const first = await withHostedImages(root, original, files, api.fetcher);
  expect(api.uploads).toHaveLength(7);
  expect(original.assets.every(a=>a.url === undefined)).toBe(true);
  const next = {...original, model:'seedance-2.5-i30-a10-v10-noface-v2-480p' as const};
  const second = await withHostedImages(root, next, files, api.fetcher);
  expect(second.assets).toEqual(first.assets);expect(api.uploads).toHaveLength(7);
  api.files.delete(first.assets[3]!.url!);
  const refreshed = await withHostedImages(root, next, files, api.fetcher);
  expect(api.uploads.slice(7)).toEqual([images[3]!.asset.sha256]);
  expect(refreshed.assets.filter((a,i)=>a.url!==first.assets[i]!.url)).toEqual([refreshed.assets[3]]);
  const json=JSON.parse(encodeRequest(refreshed,files).body as string);
  expect(json.referenceImages).toEqual(refreshed.assets.map(a=>a.url));expect(json.prompt).toBe(original.prompt);
});

it('uses an already-bound link for identical bytes even if a local reference comes first', async () => {
  const {root} = await fixture(), api = host(), image = picture(3), url='https://existing.example/board';
  api.files.set(url,image.file);
  const input=request([image.asset, {...image.asset,role:'last_frame',url}]);
  input.assets[0]!.role='first_frame';
  const result=await withHostedImages(root,input,[image.file,image.file],api.fetcher);
  expect(api.uploads).toHaveLength(0);
  expect(JSON.parse(encodeRequest(result,[]).body as string)).toMatchObject({first_frame_image:url,last_frame_image:url});
});

it('recovers an uploaded candidate after a temporary download failure without uploading the same bytes again', async () => {
  const {root} = await fixture(), api = host(), image = picture(5), input=request([image.asset]);
  const interrupted:Fetch=(url,init)=>init?.method==='POST'?api.fetcher(url,init):Promise.resolve(new Response(null,{status:503}));
  await expect(withHostedImages(root,input,[image.file],interrupted)).rejects.toMatchObject({code:'SEED_IMAGE_VERIFY'});
  const recovered=await withHostedImages(root,input,[image.file],api.fetcher);
  expect(recovered.assets[0]!.url).toBeTruthy();expect(api.uploads).toHaveLength(1);
});

it('tries an already-cached original when a different registered link temporarily fails', async () => {
  const {root}=await fixture(), api=host(), image=picture(11), input=request([image.asset]);
  const previous=await withHostedImages(root,input,[image.file],api.fetcher);
  const other='https://existing.example/temporary';
  const fetcher:Fetch=(url,init)=>url===other?Promise.resolve(new Response(null,{status:503})):api.fetcher(url,init);
  const result=await withHostedImages(root,request([{...image.asset,url:other}]),[image.file],fetcher);
  expect(result.assets[0]!.url).toBe(previous.assets[0]!.url);expect(api.uploads).toHaveLength(1);
});

it.each(['different bytes','HTML','private URL','malformed receipt','upload denied'])('blocks an unusable image host result (%s)', async mode => {
  const {root}=await fixture(), api=host(), image=picture(6);
  const fetcher:Fetch=async(url,init)=>{
    if(init?.method==='POST') {
      if(mode==='private URL')return Response.json({code:200,data:'https://127.0.0.1/ref?secret=sample'});
      if(mode==='malformed receipt')return Response.json({code:500,msg:'secret=sample'});
      if(mode==='upload denied')return new Response('secret=sample',{status:403});
      return api.fetcher(url,init);
    }
    return mode==='different bytes'?new Response(picture(7).file):new Response('<html>Login</html>',{headers:{'content-type':'text/html'}});
  };
  await expect(withHostedImages(root,request([image.asset]),[image.file],fetcher)).rejects.toMatchObject({
    code:mode==='different bytes'||mode==='HTML'?'SEED_IMAGE_VERIFY':'SEED_IMAGE_UPLOAD',message:expect.not.stringContaining('secret=sample'),
  });
});

it('requires URLs for local audio and video before uploading any picture; historical plans keep their transport', async () => {
  const {root}=await fixture(), api=host(), image=picture(8);
  for(const role of ['reference_audio','reference_video'] as const){
    const media={...image.asset,role,mime:role==='reference_audio'?'audio/wav' as const:'video/mp4' as const};
    const input=request([image.asset,media]);
    await expect(withHostedImages(root,input,[image.file,image.file],api.fetcher)).rejects.toMatchObject({code:'SEED_MEDIA_URL_REQUIRED'});
    const legacy={...input,model:'seedance-2.5-face-full-5s-720p' as const};
    expect(await withHostedImages(root,legacy,[],api.fetcher)).toBe(legacy);
  }
  expect(api.uploads).toHaveLength(0);
});
