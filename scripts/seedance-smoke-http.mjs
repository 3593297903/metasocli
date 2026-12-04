import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';

export const digest = bytes => createHash('sha256').update(bytes).digest('hex');
export const credential = 'local-test-only-seedance-abc123456';
export const model = res => 'seedance-2.5-i30-a10-v10-noface-v2-' + res;
const keys = {
  reference_image: 'referenceImages', reference_audio: 'referenceAudios', reference_video: 'referenceVideos',
  first_frame: 'first_frame_image', last_frame: 'last_frame_image',
};

export const referenceOrigin = 'https://seedance-refs.example';
export function referenceFixture() {
  const files = new Map(), uploads = [];
  function add(bytes, mime) {
    const url = referenceOrigin + '/' + digest(bytes);
    files.set(url, {bytes, mime});
    return url;
  }
  async function handle(req, res) {
    assert.equal(req.headers.authorization, undefined);
    assert.equal(req.headers.cookie, undefined);
    if (req.url === '/image-host/api/upload') {
      assert.equal(req.method, 'POST');
      assert.equal(req.headers['x-upload-type'], 'meitu');
      const mime = req.headers['content-type'];
      assert.ok(['image/png', 'image/jpeg'].includes(mime));
      const chunks = []; for await (const chunk of req) chunks.push(chunk);
      const bytes = Buffer.concat(chunks);
      assert.equal(req.headers['x-file-size'], String(bytes.length));
      assert.equal(req.headers['x-file-name'], digest(bytes) + (mime === 'image/png' ? '.png' : '.jpg'));
      const url = add(bytes, mime); uploads.push(url);
      res.writeHead(200, {'content-type':'application/json'}); res.end(JSON.stringify({code:200,data:url}));
    } else {
      assert.equal(req.method, 'GET');
      const stored = files.get(referenceOrigin + req.url.slice('/references'.length));
      res.writeHead(stored ? 200 : 404, {'content-type':stored?.mime ?? 'text/plain'}); res.end(stored?.bytes);
    }
  }
  return { files, uploads, add, handle };
}

export async function startProvider(outputVideos) {
  const cases = new Map();
  function newCase(name, options = {}) {
    const item = { name, requests: [], tasks: new Map(), expected: new Map(), errors: [], options, references:referenceFixture() };
    cases.set(name, item);
    return item;
  }
  function reply(res, status, body, headers = {}) {
    res.writeHead(status, { 'content-type': Buffer.isBuffer(body) ? 'video/mp4' : 'application/json', ...headers });
    res.end(Buffer.isBuffer(body) ? body : JSON.stringify(body));
  }
  async function receive(req) {
    assert.match(req.headers['content-type'] ?? '', /application\/json/);
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }
  async function handle(req, res, item, log) {
    const { options } = item;
    if (req.url.startsWith('/cdn/')) {
      assert.equal(req.headers.authorization, undefined, 'API credential reached the storage domain');
      const task = item.tasks.get(req.url.split('/').at(-1));
      assert.ok(task);
      log.taskId = task.id;
      return reply(res, 200, task.output);
    }
    assert.equal(req.headers.authorization, 'Bearer ' + credential);
    if (req.method === 'POST') {
      assert.equal(req.url, '/api/v1/videos');
      const params = await receive(req);
      const expected = item.expected.get(params.prompt);
      assert.ok(expected, 'Unexpected prompt bytes on the wire: ' + JSON.stringify(params.prompt));
      assert.equal(params.model, model(params.resolution));
      assert.equal(params.ratio, '9:16');
      assert.equal(Number(params.duration), Math.ceil(expected.duration));
      assert.equal(params.context_ir_enabled, undefined);
      const references = [];
      for (const [role, field] of Object.entries(keys)) {
        const wanted = expected.assets.filter(a => a.role === role);
        const urls = [params[field] ?? []].flat();
        assert.equal(urls.length, wanted.length, field);
        if (wanted.length && field.endsWith('_image')) assert.equal(typeof params[field], 'string');
        for (const [i, url] of urls.entries()) {
          if (wanted[i].url) assert.equal(url, wanted[i].url);
          const source = item.references.files.get(url); assert.ok(source, 'Provider could not read ' + field);
          const sha256 = digest(source.bytes);
          assert.equal(sha256, wanted[i].sha256); assert.equal(source.mime, wanted[i].mime);
          references.push({field, url, sha256, mime:source.mime});
        }
      }
      const id = 'task_' + randomUUID();
      const outputKey = [options.wrongResolution ?? params.resolution, params.duration,
        options.silentResult ? false : expected.requireAudio].join('-');
      const template = outputVideos.get(outputKey);
      assert.ok(template, 'No generated fixture ' + outputKey);
      const tag=Buffer.from(id), box=Buffer.alloc(8);
      box.writeUInt32BE(tag.length+8);box.write('free',4);
      const output=Buffer.concat([template,box,tag]);
      const task = { id, queries:0, downloads:0, receivedAt:log.now, output,
        ...(options.captureWire ? {receivedPrompt: params.prompt, receivedJson:params, references} : {}),
        segmentId:expected.id, model:params.model, promptSha256:digest(params.prompt) };
      item.tasks.set(id, task);
      log.taskId = id;
      if (options.dropCreate) return req.socket.destroy();
      return reply(res,200,{[item.tasks.size % 2 ? 'id' : 'task_id']:id,status:'queued'});
    }
    assert.equal(req.method,'GET');
    const match = /^\/api\/v1\/videos\/([^/]+)(\/content)?$/.exec(req.url);
    assert.ok(match, 'Unrecognized route ' + req.url);
    const task = item.tasks.get(match[1]);
    assert.ok(task);
    log.taskId = task.id;
    if (match[2]) {
      task.downloads++;
      if (options.downloadFailure && (!options.allowDownload || task.downloads===1)) {
        options.onDownloadFailure?.(); return reply(res,503,{});
      }
      if (options.redirect) {
        res.writeHead(302, {location:'https://seedance-cdn.example/files/' + task.id});
        return res.end();
      }
      return reply(res,200,task.output);
    }
    task.queries++;
    if (options.holdQuery) { options.onHeld?.(); return; }
    if (options.query429 && task.queries===1) return reply(res,429,{},{'retry-after':'1'});
    if (options.badIdentity) return reply(res,200,{id:'task_unrelated',status:'completed',model:task.model});
    const elapsed = log.now-task.receivedAt;
    if (options.minutes && elapsed < options.minutes*60000) {
      // Keep the 39/40/41-minute boundary observable while skipping uneventful queue time.
      const advance = elapsed < 37*60000 ? 38*60000 : 0;
      log.status = 'processing';
      return reply(res,200,{id:task.id,status:'processing'},{'x-fixture-advance-ms':String(advance)});
    }
    log.status = 'completed';
    return reply(res,200,{id:task.id,status:'completed',model:task.model});
  }
  const server=createServer((req,res)=>{
    const item=cases.get(req.headers['x-fixture-scenario']);
    if(!item) { res.writeHead(400); res.end(); return; }
    if (req.url.startsWith('/image-host/') || req.url.startsWith('/references/')) {
      item.references.handle(req,res).catch(e=>{item.errors.push(String(e.stack));res.destroy();}); return;
    }
    const log={method:req.method,route:req.url,now:Number(req.headers['x-fixture-now'])};
    item.requests.push(log);
    res.on('finish',()=>{ log.httpStatus=res.statusCode; });
    res.on('close',()=>{ if(!res.writableFinished)log.disconnected=true; });
    handle(req,res,item,log).catch(e=>{item.errors.push(String(e.stack));if(!res.headersSent)reply(res,500,{});else res.destroy();});
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  return { newCase, origin:'http://127.0.0.1:'+server.address().port, close:async()=>{
    server.closeAllConnections(); await new Promise(r=>server.close(r));
  } };
}
