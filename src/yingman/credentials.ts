import { transform as dpapi } from '../images/credentials.js';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { fail } from '../core/errors.js';
import { exists, safePath } from '../storage/paths.js';
import { readJson } from '../storage/io.js';

// Bound to this installation, never to the story root, old package or shared user configuration.
export const YINGMAN_VIDEO_CREDENTIAL_FILE = fileURLToPath(new URL('../../.local/yingman-video-credentials.json', import.meta.url));
const StoredCredential = z.object({ version: z.literal(1), origin: z.literal('https://yingman.xlapis.com'), protection: z.literal('windows-dpapi-current-user'),
  ciphertext: z.string().min(1).max(65536).regex(/^[A-Za-z0-9+/]+={0,2}$/u) }).strict();
type Options = { env?: NodeJS.ProcessEnv; file?: string };

const transform=(value:string,direction:'protect'|'unprotect')=>dpapi(value,direction,'METASOCLI_YINGMAN_VIDEO_API_KEY');

function validKey(value: string): string {
  if (!/^[\x21-\x7e]{1,4096}$/u.test(value)) fail('API_KEY_INVALID', 'The Yingman API key must be a nonempty token without whitespace.');
  return value;
}

export async function yingmanCredentialStatus(options: Options = {}) {
  const env = options.env ?? process.env;
  if (env.METASOCLI_YINGMAN_VIDEO_API_KEY) { validKey(env.METASOCLI_YINGMAN_VIDEO_API_KEY); return { configured: true, source: 'environment' as const }; }
  const file = await safePath(options.file ?? YINGMAN_VIDEO_CREDENTIAL_FILE);
  if (!await exists(file)) return { configured: false, source: 'none' as const };
  const parsed = StoredCredential.safeParse(await readJson(file));
  if (!parsed.success) fail('CREDENTIAL_INVALID', 'The local encrypted credential is invalid. Reconnect locally.');
  return { configured: true, source: 'local-encrypted' as const };
}

export async function loadYingmanApiKey(options: Options = {}): Promise<string> {
  const env = options.env ?? process.env;
  if (env.METASOCLI_YINGMAN_VIDEO_API_KEY) return validKey(env.METASOCLI_YINGMAN_VIDEO_API_KEY);
  const file = await safePath(options.file ?? YINGMAN_VIDEO_CREDENTIAL_FILE);
  if (!await exists(file)) fail('API_KEY_MISSING', 'Set METASOCLI_YINGMAN_VIDEO_API_KEY or connect this installation to the Yingman provider.');
  const parsed = StoredCredential.safeParse(await readJson(file));
  if (!parsed.success) fail('CREDENTIAL_INVALID', 'The local encrypted credential is invalid. Reconnect locally.');
  return validKey(await transform(parsed.data.ciphertext, 'unprotect'));
}

export async function saveYingmanApiKey(value: string, file = YINGMAN_VIDEO_CREDENTIAL_FILE): Promise<void> {
  validKey(value);
  await safePath(file);
  if (await exists(file)) fail('CREDENTIAL_EXISTS', 'A local credential already exists; preserve it and use METASOCLI_YINGMAN_VIDEO_API_KEY to override explicitly.');
  const ciphertext = await transform(value, 'protect');
  // Check decryption before persisting; never store the plaintext key.
  if (await transform(ciphertext, 'unprotect') !== value) fail('CREDENTIAL_UNAVAILABLE', 'Credential encryption verification failed.');
  await mkdir(dirname(file),{recursive:true});
  await writeFile(await safePath(file), JSON.stringify(StoredCredential.parse({ version: 1, origin: 'https://yingman.xlapis.com', protection: 'windows-dpapi-current-user', ciphertext })), {flag:"wx",mode:0o600});
}
