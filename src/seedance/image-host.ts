import { z } from 'zod';
import { fail, isCode } from '../core/errors.js';
import { boundedBody, publicHttps, type Fetch } from '../metaso/transport.js';
import { sha256Hex } from '../storage/canonical.js';
import { readJson, writeJson } from '../storage/io.js';
import { exists } from '../storage/paths.js';
import { extension, type Request } from './request.js';
import { seedPath } from './store.js';
import { fetchHostedImage } from './image-host-transport.js';

const uploadEndpoint = 'https://file.sang.pub/api/upload';
const uploadReply = z.object({ code: z.literal(200), data: z.string().min(1) });
const maxUploadBytes = 100 * 1024 * 1024;
type Asset = Request['assets'][number];
type Picture = { asset: Asset; file: Blob; label: string; links: Set<string> };

async function originalAt(url: string, picture: Picture, fetcher: Fetch): Promise<boolean> {
  const address = publicHttps(url);
  let response: Response;
  try {
    response = await fetcher(address, { credentials: 'omit', redirect: 'manual', signal: AbortSignal.timeout(30000) });
  } catch {
    return fail('SEED_IMAGE_VERIFY', `${picture.label}的直链暂时无法访问。可按原批次续交。`);
  }
  try {
    if ([401, 403, 404, 410].includes(response.status) || (response.status >= 300 && response.status < 400)) return false;
    if (response.status !== 200) fail('SEED_IMAGE_VERIFY', `${picture.label}的直链返回 HTTP ${response.status}。可按原批次续交。`);
    if (response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== picture.asset.mime) return false;
    try {
      return sha256Hex(await boundedBody(response, picture.file.size)) === picture.asset.sha256;
    } catch (error) {
      if (isCode(error, 'RESPONSE_LIMIT')) return false;
      return fail('SEED_IMAGE_VERIFY', `${picture.label}的原图下载不完整。可按原批次续交。`);
    }
  } finally { await response.body?.cancel().catch(() => {}); }
}

async function upload(picture: Picture, fetcher: Fetch) {
  const { asset, file, label } = picture;
  if (file.size > maxUploadBytes) fail('SEED_IMAGE_UPLOAD', `${label}超过图床单文件 100 MB 上限，请提供原图直链。`);
  let response: Response;
  try {
    response = await fetcher(uploadEndpoint, {
      method: 'POST', body: file, credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(60000),
      headers: { 'X-Upload-Type': 'meitu', 'X-File-Name': `${asset.sha256}.${extension[asset.mime]}`,
        'X-File-Size': String(file.size), 'Content-Type': asset.mime },
    });
  } catch {
    return fail('SEED_IMAGE_UPLOAD', `${label}未取得 file.sang.pub 上传回执。可按原批次续交。`);
  }
  try {
    if (!response.ok) fail('SEED_IMAGE_UPLOAD', `${label}上传到 file.sang.pub 返回 HTTP ${response.status}。本段尚未向创艺坊发单。`);
    try {
      const value = JSON.parse((await boundedBody(response, 16 * 1024)).toString('utf8'));
      return publicHttps(uploadReply.parse(value).data);
    } catch { return fail('SEED_IMAGE_UPLOAD', `${label}未取得图床返回的有效 HTTPS 原图直链。`); }
  } finally { await response.body?.cancel().catch(() => {}); }
}

async function imageUrl(root: string, picture: Picture, fetcher: Fetch): Promise<string> {
  const cache = await seedPath(root, `image-urls/${picture.asset.sha256}.json`);
  let cached: string | undefined;
  if (await exists(cache)) {
    try {
      const candidate = await readJson(cache);
      if (typeof candidate === 'string') cached = publicHttps(candidate);
    } catch (error) {
      if (!isCode(error, 'INVALID_JSON') && !isCode(error, 'INVALID_URL') && !isCode(error, 'ENOENT')) throw error;
    }
  }
  if (cached) picture.links.add(cached);
  let unavailable: unknown;
  for (const link of picture.links) {
    try {
      if (!await originalAt(link, picture, fetcher)) continue;
    } catch (error) {
      if (!isCode(error, 'SEED_IMAGE_VERIFY')) throw error;
      unavailable = error;
      continue;
    }
    if (cached !== link) await writeJson(cache, link);
    return link;
  }
  if (unavailable) throw unavailable;
  const link = await upload(picture, fetcher);
  // Save the candidate before its anonymous readback so an interrupted download can reuse it.
  await writeJson(cache, link);
  if (!await originalAt(link, picture, fetcher)) {
    fail('SEED_IMAGE_VERIFY', `${picture.label}的图床直链未返回与本地完全一致的原图。本段尚未向创艺坊发单。`);
  }
  return link;
}

const usesImageHost = (request: Request) => request.model.startsWith('seedance-2.5-i30-a10-v10-noface-v2-');

export function checkMediaUrls(request: Request) {
  if (!usesImageHost(request)) return;
  for (const role of ['reference_audio', 'reference_video'] as const) {
    const missing = request.assets.filter(asset => asset.role === role).findIndex(asset => !asset.url);
    if (missing >= 0) {
      const kind = role === 'reference_audio' ? '条参考音频' : '段参考视频';
      fail('SEED_MEDIA_URL_REQUIRED', `第 ${missing + 1} ${kind}需要公网 HTTPS 直链。图床自动上传仅适用于图片。`);
    }
  }
}

/** Only called under the story's video stage lock, before the durable video submission intent. */
export async function withHostedImages(root: string, request: Request, files: Blob[], fetcher: Fetch = fetchHostedImage): Promise<Request> {
  if (!usesImageHost(request)) return request;
  checkMediaUrls(request);
  const pictures = new Map<string, Picture>();
  let imageNumber = 0;
  for (const [index, asset] of request.assets.entries()) {
    if (asset.role === 'reference_audio' || asset.role === 'reference_video') continue;
    if (asset.role === 'reference_image') imageNumber++;
    const label = asset.role === 'reference_image' ? `@图${imageNumber}` : asset.role === 'first_frame' ? '首帧图' : '尾帧图';
    const picture = pictures.get(asset.sha256) ?? { asset, file: files[index]!, label, links: new Set<string>() };
    if (asset.url) picture.links.add(asset.url);
    pictures.set(asset.sha256, picture);
  }
  const unique = [...pictures.values()];
  const links = new Map<string, string>();
  // Bound uploads and finish both cache writes before releasing the stage if either one fails.
  for (let first = 0; first < unique.length; first += 2) {
    const results = await Promise.allSettled(unique.slice(first, first + 2).map(async picture => {
      links.set(picture.asset.sha256, await imageUrl(root, picture, fetcher));
    }));
    for (const result of results) if (result.status === 'rejected') throw result.reason;
  }
  // Only the transport gets fresh URLs. Plans, operation identity and original image order stay stable.
  return { ...request, assets: request.assets.map(asset => ({ ...asset, url: links.get(asset.sha256) ?? asset.url })) };
}
