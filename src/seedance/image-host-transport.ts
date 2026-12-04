import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { EnvHttpProxyAgent, ProxyAgent, type Dispatcher } from 'undici';
import type { Fetch } from '../metaso/transport.js';

const run = promisify(execFile);
const routes = new Map<string, Promise<Dispatcher | undefined>>();
const agents = new Map<string, ProxyAgent>();
let environmentProxy: EnvHttpProxyAgent | undefined;

async function windowsProxy(origin: string): Promise<Dispatcher | undefined> {
  // Use the user's normal system route, including its bypass rules. Only the public origin enters the helper.
  const command = "$u=[Uri]$env:METASOCLI_REF_ORIGIN; $p=[Net.WebRequest]::GetSystemWebProxy(); if(!$p.IsBypassed($u)){[Console]::Write($p.GetProxy($u).AbsoluteUri)}";
  const powershell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const { stdout } = await run(powershell, ['-NoProfile', '-NonInteractive', '-Command', command], {
    windowsHide: true, timeout: 5000, maxBuffer: 8192, env: { ...process.env, METASOCLI_REF_ORIGIN: origin },
  });
  const route = stdout.trim();
  if (!route || new URL(route).origin === origin) return;
  const existing = agents.get(route);
  if (existing) return existing;
  const proxy = new ProxyAgent(route);
  agents.set(route, proxy);
  return proxy;
}

export const fetchHostedImage: Fetch = async (url, init) => {
  // An explicitly configured Node proxy takes precedence. Do not change the global dispatcher.
  let dispatcher: Dispatcher | undefined;
  if (process.env.https_proxy || process.env.HTTPS_PROXY || process.env.http_proxy || process.env.HTTP_PROXY) {
    if (process.env.NODE_USE_ENV_PROXY === '1' || process.execArgv.includes('--use-env-proxy')) return fetch(url, init);
    dispatcher = environmentProxy ??= new EnvHttpProxyAgent();
  } else if (process.platform === 'win32') {
    const origin = new URL(url).origin;
    const route = routes.get(origin) ?? windowsProxy(origin);
    routes.set(origin, route);
    try { dispatcher = await route; } catch (error) { routes.delete(origin); throw error; }
  }
  return fetch(url, { ...init, ...(dispatcher ? { dispatcher } : {}) });
};
