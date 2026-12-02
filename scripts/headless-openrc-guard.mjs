import { readdir, readlink, stat } from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';

// Do not start a second connector with the same tunnel or let the companion
// discover two competing bridges. This script deliberately fails closed.
const uid = process.getuid();
for (const pid of await readdir('/proc')) {
  if (!/^\d+$/.test(pid)) continue;
  const dir = path.join('/proc', pid);
  try {
    if ((await stat(dir)).uid !== uid) continue;
    const exe = path.basename(await readlink(path.join(dir, 'exe')));
    if (/^chat[- ]on[- ]steroids(?:[.-].*)?$/i.test(exe)) {
      console.error('Existing Chat On Steroids desktop process is still running. Quit it before starting the Node service.');
      process.exit(1);
    }
  } catch { /* process exited, or is not accessible to this user */ }
}
const ports = [8765,8766,8767,8768,8769,18765,18766,18767,18768,18769,38765,38766,38767,38768,38769];
function occupied(port) {
  return new Promise(resolve => {
    const socket = net.createConnection({host:'127.0.0.1', port});
    const done = value => { socket.destroy(); resolve(value); };
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
    socket.setTimeout(500, () => done(true));
  });
}
if ((await Promise.all(ports.map(occupied))).some(Boolean)) {
  console.error('A normal companion bridge port is already in use. Stop the competing service before starting this one.');
  process.exit(1);
}
