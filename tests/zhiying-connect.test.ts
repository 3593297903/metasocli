import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { expect, it } from 'vitest';
import { nativeFetch } from './offline.js';

it('keeps the browser POST origin and rejects untrusted submissions without consuming the Zhiying form', async () => {
  const root = await mkdtemp(join(tmpdir(), 'metasocli-zhiying-form-'));
  try {
    // Run the actual form against a disposable in-memory store, never the installed credentials.
    await mkdir(join(root, 'scripts'));
    await mkdir(join(root, 'dist/zhiying'), { recursive: true });
    await copyFile(new URL('../scripts/connect-zhiying-local.mjs', import.meta.url), join(root, 'scripts/connect.mjs'));
    await writeFile(join(root, 'package.json'), '{"type":"module"}');
    await writeFile(join(root, 'dist/zhiying/credentials.js'), `
      let saved = false;
      export function saveZhiyingApiKey(key) {
        if (saved || key !== 'offline+sample') throw Error('Unexpected save');
        saved = true;
      }
      export function zhiyingCredentialStatus() { return { configured: saved }; }
    `);
    const child = spawn(process.execPath, ['scripts/connect.mjs'], {
      cwd: root, windowsHide: true, timeout: 12000, env: { SystemRoot: process.env.SystemRoot }
    });
    const closed = once(child, 'close');
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    try {
      const url = new URL(JSON.parse((await lines.next()).value).setupUrl);
      expect(url.hostname).toBe('127.0.0.1');
      const page = await nativeFetch(url, { redirect: 'error' });
      expect(page.status).toBe(200);
      // no-referrer turns the Origin of a browser form POST into "null".
      expect(page.headers.get('referrer-policy')).toBe('strict-origin');
      expect(page.headers.get('cache-control')).toBe('no-store');
      expect(page.headers.get('content-security-policy')).toContain("form-action 'self'");
      expect(await page.text()).toContain('<form method="post">');
      const post = (origin: string, type = 'application/x-www-form-urlencoded') =>
        nativeFetch(url, { method: 'POST', redirect: 'error', headers: { origin, 'content-type': type },
          body: 'apiKey=offline%2Bsample' });
      for (const origin of ['null', 'https://example.invalid']) {
        expect((await post(origin)).status).toBe(403);
      }
      expect((await post(url.origin, 'text/plain')).status).toBe(403);
      const accepted = await post(url.origin);
      expect(accepted.status).toBe(200);
      const html = await accepted.text();
      expect(html).toContain('连接凭据已加密保存');
      expect(html).not.toContain('offline+sample');
      expect(JSON.parse((await lines.next()).value)).toEqual({ saved: true, configured: true });
    } finally {
      if (child.exitCode === null) child.kill();
      await closed;
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
