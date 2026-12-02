import type { ExtensionBuildStatus } from '../shared/types.js';
import { t } from './i18n.js';

/** The version number and the shipped bytes are independent checks. */
export function extensionBuildProblem(build: ExtensionBuildStatus | undefined): { title: string; detail: string } | null {
  if (!build || build.status === 'matching') return null;
  const title = build.status === 'mismatch' ? t('Extension build does not match this app') : t('Extension build not verified');
  const ids = build.expected ? ` (${build.reported ?? '—'} → ${build.expected})` : '';
  const detail = !build.expected ? t('Rebuild or reinstall this app from the fork.')
    : build.engine === 'gecko' ? t('Load the matching fork add-on using about:debugging, then refresh ChatGPT.')
    : t('Disable other copies and reload the extension from this app’s folder, then refresh ChatGPT.');
  return { title: title + ids, detail };
}
