import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { acquireProfile } from '../src/headless/profile.js';
import { sealNodeSecret, openNodeSecret, nodeSecureStorage } from '../src/headless/secret-storage.js';

describe('standalone Node encrypted credentials', () => {
  it('encrypts using unique nonces and authenticates the header, key and payload', () => {
    const key = randomBytes(32);
    const text = JSON.stringify({ bridgeToken: 'test-credential' });
    const first = sealNodeSecret(text, key);
    const second = sealNodeSecret(text, key);
    expect(first.equals(second)).toBe(false);
    expect(first.includes(Buffer.from(text))).toBe(false);
    expect(openNodeSecret(first, key)).toBe(text);
    expect(() => openNodeSecret(first, randomBytes(32))).toThrow();
    for (const index of [0, 8, 20, first.length - 1]) {
      const damaged = Buffer.from(first);
      damaged[index] = damaged[index]! ^ 1;
      expect(() => openNodeSecret(damaged, key)).toThrow();
    }
    expect(() => openNodeSecret(Buffer.from('v11-old-electron-blob'), key)).toThrow();
  });

  it('does not silently write with an unavailable keyring', async () => {
    expect(await nodeSecureStorage.isAsyncEncryptionAvailable()).toBe(false);
    await expect(nodeSecureStorage.encryptStringAsync('test')).rejects.toThrow();
  });
});

describe.skipIf(process.platform !== 'linux')('standalone Node profile isolation', () => {
  let base: string | null = null;
  afterEach(async () => { if (base) await rm(base, { recursive: true, force: true }); base = null; });

  it('creates a private marked profile and prevents simultaneous writers', async () => {
    base = await mkdtemp(path.join(os.tmpdir(), 'cos-node-unit-'));
    const directory = path.join(base, 'profile');
    const first = await acquireProfile(directory, true);
    try {
      expect((await stat(first.path)).mode & 0o777).toBe(0o700);
      await expect(acquireProfile(directory, true)).rejects.toThrow(/locked/);
      await expect(acquireProfile(directory, false)).rejects.toThrow(/locked/);
    } finally { await first.release(); }
    const again = await acquireProfile(directory, false);
    await again.release();
  });

  it('never initializes over a pre-existing Electron or unmarked profile', async () => {
    base = await mkdtemp(path.join(os.tmpdir(), 'cos-node-unit-'));
    const directory = path.join(base, 'electron');
    await mkdir(directory, { mode: 0o700 });
    await writeFile(path.join(directory, 'secrets.bin'), 'old-data', { mode: 0o600 });
    await expect(acquireProfile(directory, true)).rejects.toThrow();
    await expect(acquireProfile(directory, false)).rejects.toThrow();
    await expect(stat(path.join(directory, 'cos-node-profile-v1'))).rejects.toThrow();
  });
});
