import path from 'node:path';
import { spawn } from 'node:child_process';
import { nodeSecureStorage } from './secret-storage.js';

let profile = '';
export function setNodeProfile(directory: string): void { profile = directory; }

// Only the shared path/credential contracts are available. No fake UI or approval.
export const app = {
  isPackaged: false,
  getAppPath: () => path.resolve(__dirname, '../..'),
  getPath: (name: string) => {
    if (name !== 'userData' || !profile) throw new Error('Unsupported Node application path');
    return profile;
  },
  relaunch: () => { throw new Error('Desktop updates are unavailable in Node mode'); }
};
export const safeStorage = nodeSecureStorage;
export const shell = {
  async openExternal(value: string): Promise<void> {
    const url = new URL(value);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('Unsupported external URL');
    await new Promise<void>((resolve, reject) => {
      const child = spawn('xdg-open', [url.href], { stdio: 'ignore', detached: true });
      child.once('error', reject);
      child.once('spawn', () => { child.unref(); resolve(); });
    });
  }
};
// Dynamic native clipboard/accessibility paths explicitly cannot work here.
export const clipboard = undefined;
export const systemPreferences = undefined;
