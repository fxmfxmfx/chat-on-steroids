import { updateConfig } from './config.js';
import { logInfo } from './logger.js';
import { uniqueRootName, validateNewRoot } from './sandbox.js';
import { forgetWorkspaceRoot } from './workspace.js';

const listeners = new Set<(removed: boolean) => void>();

export function onApprovedFoldersChange(listener: (removed: boolean) => void): void {
  listeners.add(listener);
}

export async function approveFolder(folderPath: string): Promise<void> {
  let addedName = '';
  await updateConfig(async config => {
    const real = await validateNewRoot(folderPath, config.roots);
    addedName = uniqueRootName(real, config.roots);
    return { ...config, roots: [...config.roots, { name: addedName, path: real }] };
  });
  logInfo(`approved folder /${addedName}`);
  for (const listener of listeners) listener(false);
}

export async function revokeFolder(name: string, expectedPath?: string): Promise<void> {
  await updateConfig(config => {
    const root = config.roots.find(candidate => candidate.name === name);
    if (!root) throw new Error(`/${name} is not an approved folder`);
    if (expectedPath !== undefined && root.path !== expectedPath) throw new Error(`/${name} now refers to a different folder`);
    return { ...config, roots: config.roots.filter(candidate => candidate !== root) };
  }, () => { forgetWorkspaceRoot(name); });
  logInfo(`removed folder /${name}`);
  for (const listener of listeners) listener(true);
}
