import { readFile, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stageFirefoxExtension } from './stage-firefox-extension.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const target = await stageFirefoxExtension(path.join(root, 'release', 'firefox-node'));
const manifestPath = path.join(target, 'manifest.json');
const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
// A distinct Gecko identity cannot be replaced by upstream's signed auto-updates.
manifest.browser_specific_settings.gecko.id = 'companion-node@fxmfxmfx.github.com';
delete manifest.browser_specific_settings.gecko.update_url;
await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
// A developer's ignored stamp can describe an older local AppImage, not these files.
await rm(path.join(target, 'build-stamp.txt'), { force: true });
console.log('Node companion staged: release/firefox-node (unsigned; load temporarily or sign for persistent install)');
