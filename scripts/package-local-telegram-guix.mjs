// Assemble a local, non-updating candidate from an installed Guix Electron runtime.
// Does not launch Electron, modify the store, or touch the user's application data.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as asar from '@electron/asar';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const base = process.argv[2] && fs.realpathSync(process.argv[2]);
assert(base && /^\/gnu\/store\/[a-z0-9]+-chat-on-steroids-[\w.-]+$/.test(base), 'Pass the installed Guix package directory');
const out = path.join(root, 'out');
const name = process.argv[3] ?? 'local-telegram';
assert(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,80}$/.test(name) && !['main', 'renderer', 'preload'].includes(name), 'Pass a new candidate directory name under out');
const dest = path.join(out, name);
assert(!fs.existsSync(dest), 'Candidate already exists; choose a fresh directory name');
assert(!/["`$\\\n]/.test(dest), 'Unsupported characters in candidate path');
const runtime = 'lib/chat-on-steroids';
const oldArchive = path.join(base, runtime, 'resources/app.asar');
const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
assert.equal(JSON.parse(asar.extractFile(oldArchive, 'package.json')).version, version, 'Runtime/package version mismatch');
for (const part of ['main', 'preload', 'renderer']) assert(fs.statSync(path.join(out, part)).isDirectory(), 'Run npm run build first');
const work = fs.mkdtempSync(path.join(out, '.telegram-package-'));
const candidate = path.join(work, 'candidate');
const extracted = path.join(work, 'extracted');
const repacked = path.join(work, 'app.asar');
const hash = data => createHash('sha256').update(data).digest('hex');
const entries = archive => new Map(asar.listPackage(archive).map(name => {
  const relative = name.replace(/^\//, '');
  return [relative, asar.statFile(archive, relative, false)];
}));
const isBuild = name => /^out\/(main|preload|renderer)(\/|$)/.test(name);
try {
  const old = entries(oldArchive);
  const unpacked = [...old].filter(([, info]) => info.unpacked).map(([name]) => name).sort();
  assert(unpacked.length && unpacked.every(name => !/[?*{}\[\](),!]/.test(name) && !isBuild(name)), 'Unsupported unpacked layout');
  asar.extractAll(oldArchive, extracted);
  for (const part of ['main', 'preload', 'renderer']) {
    const target = path.join(extracted, 'out', part);
    fs.rmSync(target, { recursive: true, force: true });
    fs.cpSync(path.join(out, part), target, { recursive: true });
  }
  await asar.createPackageWithOptions(extracted, repacked, {
    unpack: extracted + '/{' + unpacked.join(',') + '}'
  });
  const next = entries(repacked);
  assert.deepEqual([...next].filter(([, info]) => info.unpacked).map(([name]) => name).sort(), unpacked, 'Unpacked entries changed');
  assert.deepEqual([...next.keys()].filter(name => !isBuild(name)).sort(), [...old.keys()].filter(name => !isBuild(name)).sort(), 'Non-build entries changed');
  let preserved = 0, built = 0;
  for (const [name, info] of next) {
    if (info.files) continue;
    if (isBuild(name)) {
      assert.equal(hash(asar.extractFile(repacked, name)), hash(fs.readFileSync(path.join(root, name))), name);
      built++;
      continue;
    }
    const original = old.get(name);
    assert.equal(info.link, original.link, name);
    assert.equal(!!info.executable, !!original.executable, name);
    if (!info.link) assert.equal(hash(asar.extractFile(repacked, name)), hash(asar.extractFile(oldArchive, name)), name);
    preserved++;
  }
  assert(built > 0);
  fs.mkdirSync(path.join(candidate, 'lib'), { recursive: true });
  execFileSync('cp', ['-a', '--no-preserve=ownership', '--reflink=auto', path.join(base, runtime), path.join(candidate, 'lib')]);
  fs.chmodSync(path.join(candidate, runtime, 'resources'), 0o755);
  const archive = path.join(candidate, runtime, 'resources/app.asar');
  fs.unlinkSync(archive);
  fs.copyFileSync(repacked, archive);
  fs.chmodSync(archive, 0o644);
  for (const name of unpacked) {
    const file = path.join(candidate, runtime, 'resources/app.asar.unpacked', name);
    assert.equal(hash(fs.readFileSync(file)), hash(asar.extractFile(repacked, name)), name);
  }
  // The main process and browser companion must ship from the same checkout.
  // Keep the installed runtime and all other resources; replace only this bundled extension.
  const sourceExtension = path.join(root, 'extension');
  const packagedExtension = path.join(candidate, runtime, 'resources', 'extension');
  const stamp = fs.readFileSync(path.join(sourceExtension, 'build-stamp.txt'), 'utf8').trim();
  assert(/^[0-9a-f]{12}$/.test(stamp), 'Run npm run build to prepare the extension');
  const extensionHash = dir => {
    const digest = createHash('sha256');
    const walk = (folder, prefix = '') => {
      for (const entry of fs.readdirSync(folder, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        const name = prefix + entry.name, full = path.join(folder, entry.name);
        if (entry.isDirectory()) walk(full, name + '/');
        else {
          assert(entry.isFile(), 'Unexpected extension entry: ' + name);
          if (name === 'build-stamp.txt' || name.endsWith('.d.ts')) continue;
          digest.update(name + '\0');
          digest.update(fs.readFileSync(full));
        }
      }
    };
    walk(dir);
    return digest.digest('hex').slice(0, 12);
  };
  assert.equal(extensionHash(sourceExtension), stamp, 'Source extension stamp mismatch');
  const writableExtension = dir => {
    fs.chmodSync(dir, 0o755);
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) if (entry.isDirectory()) writableExtension(path.join(dir, entry.name));
  };
  writableExtension(packagedExtension);
  fs.rmSync(packagedExtension, { recursive: true, force: true });
  fs.cpSync(sourceExtension, packagedExtension, { recursive: true, filter: file => !file.endsWith('.map') });
  assert.equal(extensionHash(packagedExtension), stamp, 'Packaged extension stamp mismatch');
  assert.equal(fs.readFileSync(path.join(packagedExtension, 'build-stamp.txt'), 'utf8').trim(), stamp);
  console.log('Verified bundled companion: ' + stamp);
  fs.mkdirSync(path.join(candidate, 'bin'));
  const outer = fs.readFileSync(path.join(base, 'bin/chat-on-steroids'), 'utf8');
  let inner = fs.readFileSync(path.join(base, 'bin/.chat-on-steroids-real'), 'utf8');
  // Drop only the known Guix updater/redirect prefix. Retain the runtime environment,
  // proxy setup, browser resources and managed-installation flag.
  const start = inner.indexOf('if [ "${COS_GUIX_DIRECT:-0}" != 1 ]; then\n');
  const end = inner.indexOf('unset APPIMAGE COS_GUIX_DIRECT\n');
  assert(start > 0 && end > start && inner.slice(start, end).includes('chat-on-steroids-update'), 'Unrecognized Guix launcher');
  inner = inner.slice(0, start) + inner.slice(end);
  const launch = 'exec "' + base + '/' + runtime + '/chat-on-steroids"';
  assert(inner.includes(launch + ' --proxy-server='));
  inner = inner.replace(launch, 'if [ "${ELECTRON_RUN_AS_NODE:-0}" = 1 ]; then\n  ' + launch + ' "$@"\nfi\n' + launch);
  for (const [name, original] of [['chat-on-steroids', outer], ['.chat-on-steroids-real', inner]]) {
    const contents = original.replaceAll(base, dest);
    assert(!contents.includes(base) && !contents.includes('chat-on-steroids-update') && !contents.includes('$state/profile'));
    fs.writeFileSync(path.join(candidate, 'bin', name), contents, { mode: 0o755 });
    execFileSync('sh', ['-n', path.join(candidate, 'bin', name)]);
  }
  fs.renameSync(candidate, dest);
  console.log(`Verified ${preserved} preserved files, ${unpacked.length} unpacked entries and ${built} new build files.`);
  console.log(path.join(dest, 'bin/chat-on-steroids'));
} finally {
  // The runtime copy contains read-only Guix directories. Make only the temporary
  // tree's own directories writable before cleaning it (never follow symlinks).
  if (fs.existsSync(work)) {
    const writable = dir => {
      fs.chmodSync(dir, 0o755);
      for (const child of fs.readdirSync(dir, { withFileTypes: true })) if (child.isDirectory()) writable(path.join(dir, child.name));
    };
    writable(work);
    fs.rmSync(work, { recursive: true, force: true });
  }
}
