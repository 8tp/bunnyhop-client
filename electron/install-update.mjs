/* The last step of an update, for each kind of copy that can replace itself.
   updater.mjs has checked the file a moment before. */
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { access, constants, lstat, open, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

/** Whether a copy of this kind can replace itself. The rest gets a checked download to open. */
export async function canInstall(kind, env = process.env) {
  if (kind === 'win-setup') return true;
  if (kind !== 'appimage') return false;
  try {
    const file = await realpath(env.APPIMAGE);
    await access(file, constants.W_OK);
    await access(path.dirname(file), constants.W_OK);
    return (await lstat(file)).isFile();
  } catch {
    return false;
  }
}

/* The installer players run by hand, in the way electron-builder's installer
   expects from an updater: /S shows nothing, --updated keeps shortcuts and
   waits for the app to close, --force-run opens the new version. It installs
   for this user only, so there is no administrator question. */
function runSetup(file, { restart, start }) {
  return new Promise((resolve, reject) => {
    const child = start(file, ['/S', '--updated', ...(restart ? ['--force-run'] : [])], { detached: true, stdio: 'ignore', windowsHide: true });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve({ pid: child.pid, reopens: restart });
    });
  });
}

/* The new AppImage goes in beside the old one and takes its name in one step,
   so there is always a working file, menu entries keep working, and the copy
   that runs keeps the old one open. What is hashed is what is written: a file
   swapped after the last check is refused here. */
async function replaceAppImage(file, { appImage, sha256, size }) {
  const target = await realpath(appImage);
  const { mode } = await lstat(target);
  const temporary = path.join(path.dirname(target), `.bunnyhop-update-${randomUUID()}`);
  const hash = createHash('sha256');
  let from, to, bytes = 0;
  try {
    from = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    to = await open(temporary, 'wx', 0o700);
    for await (const chunk of from.createReadStream({ autoClose: false, highWaterMark: 1024 * 1024 })) {
      hash.update(chunk);
      bytes += chunk.length;
      await to.writeFile(chunk);
    }
    if (bytes !== size || hash.digest('hex') !== sha256) throw new Error('the update changed on disk');
    await to.chmod((mode & 0o777) | 0o500);
    await to.sync();
    await to.close();
    to = null;
    await rename(temporary, target);
  } finally {
    await from?.close().catch(() => {});
    await to?.close().catch(() => {});
    await rm(temporary, { force: true }).catch(() => {});
  }
  // The app starts the same path again itself (relaunchAppImage).
  return { reopens: false };
}

/* Electron's own relaunch waits in a program on the AppImage's mount, which
   goes away with the app, so nothing ever started again. The system's shell
   waits instead. It first lets go of every file it got from the app: they
   would keep the old version's mount, and the app's open sockets, alive in the
   new one. Only bash can close them all; without it they stay. */
export function relaunchAppImage(args, { env = process.env, pid = process.pid, start = spawn, shell = existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh' } = {}) {
  const wait = '[ -n "$BASH_VERSION" ] && for f in /proc/$$/fd/*; do f=${f##*/}; [ "$f" -gt 2 ] 2>/dev/null && eval "exec $f>&-"; done; n=0; while kill -0 "$1" 2>/dev/null && [ $n -lt 150 ]; do sleep 0.1; n=$((n+1)); done; shift; exec "$@"';
  start(shell, ['-c', wait, 'sh', String(pid), env.APPIMAGE, ...args], { detached: true, stdio: 'ignore', cwd: '/' }).unref();
}

export function installUpdate(kind, file, options, { env = process.env, start = spawn } = {}) {
  if (kind === 'win-setup') return runSetup(file, { ...options, start });
  if (kind === 'appimage') return replaceAppImage(file, { ...options, appImage: env.APPIMAGE });
  return Promise.reject(new Error(`a ${kind} copy can't replace itself`));
}

/* A browser marks what it downloads, and Windows and macOS check marked files
   before they first run. A file this app fetched gets the same mark, so those
   checks stay as they are for a download from the site. */
export async function markDownloaded(file, { platform = process.platform, run = spawn } = {}) {
  if (platform === 'win32') return writeFile(`${file}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3\r\nHostUrl=https://github.com/8tp/bunnyhop-client/releases\r\n');
  if (platform !== 'darwin') return;
  const value = `0083;${Math.floor(Date.now() / 1000).toString(16)};Bunnyhop;${randomUUID().toUpperCase()}`;
  await new Promise((resolve, reject) => {
    const child = run('/usr/bin/xattr', ['-w', 'com.apple.quarantine', value, file], { stdio: 'ignore' });
    child.once('error', reject);
    child.once('exit', (code) => (code === 0 ? resolve() : reject(new Error('the download could not be marked'))));
  });
}
