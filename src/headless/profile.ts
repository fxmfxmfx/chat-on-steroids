import { mkdir, lstat, open, readFile, realpath, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

const MARKER = 'cos-node-profile-v1';
export const defaultProfile = () => path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'chat-on-steroids-node');

/** Never open an Electron profile or share a writable profile between two processes. */
export async function acquireProfile(input: string, create: boolean): Promise<{ path: string; release: () => Promise<void> }> {
  const requested = path.resolve(input);
  if (create) {
    try {
      await mkdir(requested, { mode: 0o700 });
      await writeFile(path.join(requested, MARKER), '1\n', { flag: 'wx', mode: 0o600 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
  }
  const stat = await lstat(requested);
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0)
    throw new Error('Node profile must be an owned private directory (0700), not a symlink.');
  const directory = await realpath(requested);
  const marker = path.join(directory, MARKER);
  const markerStat = await lstat(marker);
  if (!markerStat.isFile() || markerStat.uid !== process.getuid?.() || (markerStat.mode & 0o077) !== 0 ||
      await readFile(marker, 'utf8') !== '1\n') throw new Error('Not a Node daemon profile. Do not reuse the Electron profile.');
  const lock = path.join(directory, 'daemon.lock');
  let handle;
  try { handle = await open(lock, 'wx', 0o600); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST')
      throw new Error('Profile already locked. Stop the daemon first; after a crash verify its PID is gone before removing daemon.lock.');
    throw error;
  }
  try { await handle.writeFile(String(process.pid) + '\n'); }
  catch (error) { await handle.close(); await unlink(lock); throw error; }
  await handle.close();
  return { path: directory, release: async () => { await unlink(lock); } };
}
