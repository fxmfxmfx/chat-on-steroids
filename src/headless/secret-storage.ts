import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { lstat } from 'node:fs/promises';
import path from 'node:path';

const MAGIC = Buffer.from('COSNODE1');
const NONCE = 12, TAG = 16;
let profile: string | null = null;
let key: Buffer | null = null;

/** Secret Service receives the wrapping key via stdin, never argv or a plaintext file. */
function secretTool(args: string[], input?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn('secret-tool', args, { stdio: ['pipe', 'pipe', 'ignore'], shell: false });
    let output = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error('Secret Service request timed out')); }, 15_000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      output += chunk;
      if (output.length > 256) { child.kill(); reject(new Error('Unexpected Secret Service response')); }
    });
    child.stdin.on('error', () => {});
    child.on('error', () => { clearTimeout(timer); reject(new Error('Install secret-tool and unlock Secret Service')); });
    child.on('close', code => { clearTimeout(timer); code === 0 ? resolve(output.trim()) : reject(new Error('Secret Service key unavailable')); });
    child.stdin.end(input);
  });
}

function attributes(directory: string): string[] {
  return ['application', 'chat-on-steroids-node', 'profile', createHash('sha256').update(directory).digest('hex')];
}

export async function initNodeSecrets(directory: string, create: boolean): Promise<void> {
  profile = directory;
  key = null;
  const attrs = attributes(directory);
  let encoded: string;
  try { encoded = await secretTool(['lookup', ...attrs]); }
  catch {
    if (!create) throw new Error('Node profile key unavailable. Unlock Secret Service; do not reset existing credentials.');
    // Never mint a replacement wrapping key over an existing encrypted store.
    try {
      await lstat(path.join(directory, 'secrets.bin'));
      throw new Error('Existing encrypted credentials have no readable wrapping key.');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    encoded = randomBytes(32).toString('base64url');
    await secretTool(['store', '--label=Chat On Steroids Node profile', ...attrs], encoded);
    if (await secretTool(['lookup', ...attrs]) !== encoded) throw new Error('Secret Service did not preserve the new key.');
  }
  if (!/^[A-Za-z0-9_-]{43}$/.test(encoded)) throw new Error('Invalid Node profile wrapping key.');
  key = Buffer.from(encoded, 'base64url');
}

export function sealNodeSecret(value: string, wrappingKey: Buffer): Buffer {
  const nonce = randomBytes(NONCE);
  const cipher = createCipheriv('aes-256-gcm', wrappingKey, nonce);
  cipher.setAAD(MAGIC);
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return Buffer.concat([MAGIC, nonce, cipher.getAuthTag(), encrypted]);
}

export function openNodeSecret(blob: Buffer, wrappingKey: Buffer): string {
  if (blob.length < MAGIC.length + NONCE + TAG || !blob.subarray(0, MAGIC.length).equals(MAGIC))
    throw new Error('Not a Node credential store');
  const offset = MAGIC.length;
  const decipher = createDecipheriv('aes-256-gcm', wrappingKey, blob.subarray(offset, offset + NONCE));
  decipher.setAAD(MAGIC);
  decipher.setAuthTag(blob.subarray(offset + NONCE, offset + NONCE + TAG));
  return Buffer.concat([decipher.update(blob.subarray(offset + NONCE + TAG)), decipher.final()]).toString('utf8');
}

function requireKey(): Buffer {
  if (!profile || !key) throw new Error('Node credential storage is not initialized');
  return key;
}

/** Implements only the shared secrets.ts contract; no Electron runtime is loaded. */
export const nodeSecureStorage = {
  isAsyncEncryptionAvailable: async () => key !== null,
  encryptStringAsync: async (value: string) => sealNodeSecret(value, requireKey()),
  decryptStringAsync: async (blob: Buffer) => ({ result: openNodeSecret(blob, requireKey()), shouldReEncrypt: false })
};
