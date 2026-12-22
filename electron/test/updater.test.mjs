import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { createServer } from 'node:http';
import { EventEmitter } from 'node:events';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { MAX_ATTEMPTS, privateFolder, Updater } from '../updater.mjs';
import { canInstall, installUpdate, relaunchAppImage } from '../install-update.mjs';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const pem = publicKey.export({ type: 'spki', format: 'pem' });
const other = generateKeyPairSync('ed25519').privateKey;
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const NAME = (version) => `Bunnyhop-${version}-linux-x86_64.AppImage`;

/* A release server on this computer: the signed note, the site's switch and the file. */
async function release({ version = '0.2.8', key = privateKey, bytes = randomBytes(300_000), entry = {}, hold = {}, serve = bytes, cut = 0, fields = {} } = {}) {
  const feed = { version, bytes, serve, cut, hold: { version, paused: false, rollout: 100, ...hold }, holdStatus: 200, requests: [], ranges: [], broken: false };
  feed.sign = (v = version, k = key, more = entry) => {
    const manifest = JSON.stringify({ schema: 1, product: 'bunnyhop-client', version: v, page: `https://github.com/8tp/bunnyhop-client/releases/tag/v${v}`, notes: 'Faster', files: [{ name: NAME(v), platform: 'linux', arch: 'x86_64', size: bytes.length, sha256: sha(bytes), ...more }], ...fields });
    return JSON.stringify({ manifest, signature: sign(null, Buffer.from(manifest), k).toString('base64') });
  };
  feed.note = feed.sign();
  const server = createServer((req, res) => {
    feed.requests.push(req.url);
    if (feed.broken) return res.destroy();
    if (req.url === '/note') return res.end(feed.note);
    if (req.url === '/hold') { res.statusCode = feed.holdStatus; return res.end(JSON.stringify(feed.hold)); }
    const from = Number(/^bytes=(\d+)-$/.exec(req.headers.range ?? '')?.[1] ?? 0);
    feed.ranges.push(from);
    const body = feed.serve.subarray(from);
    res.writeHead(from ? 206 : 200, { 'content-length': body.length, ...(from ? { 'content-range': `bytes ${from}-${feed.serve.length - 1}/${feed.serve.length}` } : {}) });
    if (!feed.cut) return res.end(body);
    res.write(body.subarray(0, feed.cut), () => setTimeout(() => res.destroy(), 30));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  feed.origin = `http://127.0.0.1:${server.address().port}`;
  feed.close = () => { server.closeAllConnections(); server.close(); };
  return feed;
}

function client(feed, options = {}) {
  const root = options.root ?? path.join(mkdtempSync(path.join(os.tmpdir(), 'bh-updater-')), 'updates');
  const log = [], installs = [], states = [];
  const updater = new Updater({
    root, version: '0.2.7', kind: 'appimage', self: true, fetch, publicKeys: [pem], speed: 1e12, space: async () => 1e12,
    feedUrl: `${feed.origin}/note`, holdUrl: `${feed.origin}/hold`, downloadBase: feed.origin,
    log: (...args) => log.push(args.join(' ')), onStatus: (s) => states.push(s),
    install: async (file, o) => { installs.push({ file, ...o }); return { pid: 1234, reopens: false }; }, ...options,
  });
  return { updater, root, log, installs, states, file: (v = '0.2.8') => path.join(root, NAME(v)) };
}
async function ready(feed, options) {
  const c = client(feed, options);
  await c.updater.start();
  c.updater.setQuiet(true);
  await c.updater.check();
  await c.updater.settled();
  return c;
}

test('an update is downloaded, checked, kept over a start and installed on quit', async (t) => {
  const feed = await release(); t.after(feed.close);
  const c = await ready(feed);
  assert.equal(c.updater.status.state, 'ready');
  assert.deepEqual(readFileSync(c.file()), feed.bytes);
  assert.equal(statSync(c.root).mode & 0o077, 0);
  assert.equal(statSync(c.file()).mode & 0o077, 0);
  const again = client(feed, { root: c.root });
  assert.deepEqual(await again.updater.start(), { installing: false });
  assert.equal(again.updater.status.state, 'ready');
  assert.deepEqual(await again.updater.install({ restart: true }), { installed: true, reopens: false });
  assert.deepEqual(again.installs, [{ file: c.file(), restart: true, sha256: sha(feed.bytes), size: feed.bytes.length }]);
  // Never twice from one app.
  assert.equal((await again.updater.install()).installed, false);
  assert.equal(again.installs.length, 1);
  // The new version starts: nothing left behind.
  const next = client(feed, { root: c.root, version: '0.2.8' });
  await next.updater.start();
  assert.deepEqual(readdirSync(c.root), ['state.json']);
  await next.updater.check();
  assert.deepEqual(next.updater.status, { state: 'current', version: '0.2.8', self: true });
});

test('a note with a bad signature is refused', async (t) => {
  for (const make of [(f) => f.sign('0.2.8', other), (f) => f.note.replace('0.2.8', '0.2.9'), () => '{}', () => 'x'.repeat(70_000)]) {
    const feed = await release(); t.after(feed.close);
    feed.note = make(feed);
    const c = await ready(feed);
    assert.equal(c.updater.status.state, 'error');
    assert.deepEqual(readdirSync(c.root), ['state.json']);
    assert.ok(c.log.some((line) => line.startsWith('update check failed')));
  }
});

test('an older or equal version is refused', async (t) => {
  for (const version of ['0.2.7', '0.2.6', '0.1.99']) {
    const feed = await release({ version }); t.after(feed.close);
    const c = await ready(feed);
    assert.equal(c.updater.status.state, 'current');
    assert.deepEqual(feed.requests, ['/note']);
  }
});

test('a finished update older than this version is not installed', async (t) => {
  const feed = await release(); t.after(feed.close);
  const c = await ready(feed);
  const newer = client(feed, { root: c.root, version: '0.2.9' });
  await newer.updater.start();
  assert.equal(newer.updater.status.state, 'idle');
  assert.equal((await newer.updater.install()).installed, false);
  assert.equal(existsSync(c.file()), false);
});

test('a file for another system, or with a wrong size or hash in the note, is refused', async (t) => {
  for (const entry of [{ platform: 'win' }, { arch: 'arm64' }, { name: 'Bunnyhop-0.2.8-win-x64-setup.exe' }, { size: 0 }, { size: 1e12 }, { size: '300000' }, { sha256: 'x' }]) {
    const feed = await release({ entry }); t.after(feed.close);
    const c = await ready(feed);
    assert.deepEqual([c.updater.status.state, c.updater.status.failed], ['available', true], JSON.stringify(entry));
    assert.equal(feed.requests.some((url) => url.startsWith('/v')), false);
  }
});

test('a download that is not the signed file is deleted', async (t) => {
  const bytes = randomBytes(300_000);
  const changed = Buffer.from(bytes); changed[150_000] ^= 1;
  for (const [serve, message] of [[changed, /not the signed file; deleted/], [Buffer.concat([bytes, Buffer.from('x')]), /larger than/]]) {
    const feed = await release({ bytes, serve }); t.after(feed.close);
    const c = await ready(feed);
    assert.equal(c.updater.status.state, 'error');
    assert.match(c.updater.status.message, message);
    assert.deepEqual(readdirSync(c.root), ['state.json']);
    assert.ok(c.log.some((line) => message.test(line)));
    // Not offered to the browser, and not fetched again and again; only when the player asks.
    assert.deepEqual([c.updater.status.refused, c.updater.browserUrl()], [true, null]);
    const downloads = () => feed.requests.filter((url) => url.startsWith('/v')).length;
    await c.updater.check(); await c.updater.settled();
    assert.deepEqual([downloads(), c.updater.status.state], [1, 'error']);
    await c.updater.check({ manual: true }); await c.updater.settled();
    assert.equal(downloads(), 2);
  }
});

test('a cut-off download goes on where it stopped', async (t) => {
  const feed = await release({ cut: 100_000 }); t.after(feed.close);
  const c = await ready(feed);
  assert.equal(c.updater.status.state, 'error');
  assert.equal(existsSync(c.file()), false);
  const got = statSync(`${c.file()}.part`).size;
  assert.ok(got > 0 && got < feed.bytes.length);
  feed.cut = 0;
  await c.updater.check();
  await c.updater.settled();
  assert.equal(c.updater.status.state, 'ready');
  assert.deepEqual(feed.ranges, [0, got]);
  assert.deepEqual(readFileSync(c.file()), feed.bytes);
});

test('a file swapped on disk is refused, deleted and logged', async (t) => {
  const feed = await release(); t.after(feed.close);
  const swaps = [
    (file) => writeFileSync(file, randomBytes(300_000)),
    (file) => { const b = readFileSync(file); b[0] ^= 1; writeFileSync(file, b); },
    (file) => writeFileSync(file, 'short'),
  ];
  for (const swap of swaps) {
    const c = await ready(feed);
    swap(c.file());
    assert.equal((await c.updater.install()).installed, false);
    assert.deepEqual(c.installs, []);
    assert.equal(existsSync(c.file()), false);
    assert.ok(c.log.some((line) => /not the signed file any more; deleted/.test(line)));
    assert.equal(c.updater.status.state, 'error');
  }
  // A link in its place, even to the right bytes.
  const c = await ready(feed);
  const copy = path.join(path.dirname(c.root), 'copy'); writeFileSync(copy, feed.bytes);
  rmSync(c.file()); symlinkSync(copy, c.file());
  assert.equal((await c.updater.install()).installed, false);
  assert.deepEqual(c.installs, []);
});

test('the note kept with the download is checked again too', async (t) => {
  const feed = await release(); t.after(feed.close);
  const c = await ready(feed);
  const state = JSON.parse(readFileSync(path.join(c.root, 'state.json'), 'utf8'));
  const evil = randomBytes(300_000);
  writeFileSync(c.file(), evil);
  state.ready = feed.sign('0.2.8', other, { sha256: sha(evil) });
  writeFileSync(path.join(c.root, 'state.json'), JSON.stringify(state));
  const again = client(feed, { root: c.root });
  await again.updater.start();
  assert.equal(again.updater.status.state, 'idle');
  assert.equal((await again.updater.install()).installed, false);
  assert.equal(existsSync(c.file()), false);
});

test('a full disk stops before and during the download', async (t) => {
  const feed = await release(); t.after(feed.close);
  const c = await ready(feed, { space: async () => 5_000 });
  assert.match(c.updater.status.message, /not enough free disk space/);
  assert.equal(feed.requests.some((url) => url.startsWith('/v')), false);
  // Room for the download, none left for the install.
  let space = 1e12;
  const d = await ready(feed, { space: async () => space });
  space = 5_000;
  assert.equal((await d.updater.install()).installed, false);
  assert.equal(d.installs.length, 0);
  assert.equal(existsSync(d.file()), true);
});

test('a paused, unopened or silent switch holds everything back', async (t) => {
  for (const change of [(f) => { f.hold.paused = true; }, (f) => { f.hold.version = '0.2.6'; }, (f) => { f.hold.version = null; }]) {
    const feed = await release(); t.after(feed.close);
    change(feed);
    const c = await ready(feed);
    assert.equal(c.updater.status.state, 'held');
    await c.updater.check({ manual: true });
    assert.equal(c.updater.status.state, 'held');
    assert.equal(feed.requests.some((url) => url.startsWith('/v')), false);
  }
  for (const change of [(f) => { f.holdStatus = 500; }, (f) => { f.hold = { version: '0.2.8' }; }, (f) => { f.hold.rollout = 101; }]) {
    const feed = await release(); t.after(feed.close);
    change(feed);
    assert.equal((await ready(feed)).updater.status.state, 'error');
  }
});

test('a pause after the download still stops the install', async (t) => {
  const feed = await release(); t.after(feed.close);
  for (const change of [() => { feed.hold.paused = true; }, () => { feed.hold.paused = false; feed.broken = true; }]) {
    feed.broken = false; feed.hold.paused = false;
    const c = await ready(feed);
    change();
    assert.equal((await c.updater.install({ restart: true })).installed, false);
    assert.deepEqual(c.installs, []);
    assert.equal(existsSync(c.file()), true);
  }
});

test('a rollout reaches that share of computers, and Check for updates skips it', async (t) => {
  const feed = await release({ hold: { rollout: 0 } }); t.after(feed.close);
  const c = await ready(feed);
  assert.equal(c.updater.status.state, 'later');
  await c.updater.check({ manual: true });
  await c.updater.settled();
  assert.equal(c.updater.status.state, 'ready');
  feed.hold.rollout = 30;
  let got = 0;
  for (let i = 0; i < 60; i++) {
    const one = client(feed);
    await one.updater.start();
    await one.updater.check();
    if (one.updater.status.state === 'waiting') got++;
  }
  assert.ok(got > 5 && got < 35, `${got} of 60`);
});

test('nothing is fetched in a map; a started download stops there and goes on in the menu', async (t) => {
  const feed = await release({ bytes: randomBytes(3_000_000) }); t.after(feed.close);
  const c = client(feed, { speed: 4_000_000 });
  await c.updater.start();
  await c.updater.check();
  assert.equal(c.updater.status.state, 'waiting');
  assert.equal(feed.ranges.length, 0);
  c.updater.setQuiet(true);
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(c.updater.status.state, 'downloading');
  c.updater.setQuiet(false);
  assert.equal(c.updater.status.state, 'waiting');
  await c.updater.settled();
  const got = statSync(`${c.file()}.part`).size;
  assert.ok(got > 0 && got < 3_000_000);
  c.updater.setQuiet(true);
  await c.updater.settled();
  assert.equal(c.updater.status.state, 'ready');
  assert.deepEqual(feed.ranges, [0, got]);
});

test('the download keeps to its speed', async (t) => {
  const feed = await release({ bytes: randomBytes(1_000_000) }); t.after(feed.close);
  const began = Date.now();
  await ready(feed, { speed: 2_000_000 });
  assert.ok(Date.now() - began >= 450, `${Date.now() - began} ms`);
});

test('with the automatic switch off nothing is fetched or installed until the player asks', async (t) => {
  const feed = await release(); t.after(feed.close);
  const c = client(feed);
  await c.updater.start();
  c.updater.setQuiet(true);
  await c.updater.check({ auto: false });
  assert.equal(c.updater.status.state, 'available');
  assert.equal(feed.ranges.length, 0);
  c.updater.download({ asked: true });
  await c.updater.settled();
  assert.equal(c.updater.status.state, 'ready');
  // Asked for in this session: it goes in on quit.
  assert.equal((await c.updater.install({ auto: false })).installed, true);
  // Left over from an earlier one, with the switch off since: only Restart to update.
  const d = await ready(feed);
  const later = client(feed, { root: d.root });
  await later.updater.start();
  assert.equal((await later.updater.install({ auto: false })).installed, false);
  assert.equal((await later.updater.install({ auto: false, asked: true, restart: true })).installed, true);
});

test('turning the switch off stops an automatic download, and on fetches again', async (t) => {
  const feed = await release({ bytes: randomBytes(2_000_000) }); t.after(feed.close);
  const c = client(feed, { speed: 4_000_000 });
  await c.updater.start();
  c.updater.setQuiet(true);
  await c.updater.check();
  await new Promise((resolve) => setTimeout(resolve, 100));
  c.updater.setAuto(false);
  await c.updater.settled();
  assert.equal(c.updater.status.state, 'available');
  assert.equal(existsSync(c.file()), false);
  c.updater.setAuto(true);
  await c.updater.check();
  await c.updater.settled();
  assert.equal(c.updater.status.state, 'ready');
});

test('an installer still at work is left alone, and one that failed twice is not tried again', async (t) => {
  const feed = await release(); t.after(feed.close);
  const c = await ready(feed);
  await c.updater.install();
  // A second copy started while the installer runs.
  assert.deepEqual(await client(feed, { root: c.root, alive: (pid) => pid === 1234 }).updater.start(), { installing: true, version: '0.2.8' });
  // The installer is gone and this is still the old version.
  const second = client(feed, { root: c.root, alive: () => false });
  assert.deepEqual(await second.updater.start(), { installing: false });
  assert.ok(second.log.includes('the update did not take 0.2.8'));
  assert.equal(second.updater.status.state, 'ready');
  assert.equal((await second.updater.install()).installed, true);
  assert.equal(MAX_ATTEMPTS, 2);
  const third = client(feed, { root: c.root, alive: () => false });
  await third.updater.start();
  third.updater.setQuiet(true);
  await third.updater.check();
  assert.deepEqual([third.updater.status.state, third.updater.status.failed], ['available', true]);
  assert.equal((await third.updater.install()).installed, false);
  assert.equal(third.updater.browserUrl(), `${feed.origin}/v0.2.8/${NAME('0.2.8')}`);
  // The next release starts fresh.
  feed.version = '0.2.9'; feed.hold.version = '0.2.9'; feed.note = feed.sign('0.2.9');
  await third.updater.check();
  await third.updater.settled();
  assert.deepEqual([third.updater.status.state, third.updater.status.version], ['ready', '0.2.9']);
  assert.deepEqual(readdirSync(c.root).sort(), [NAME('0.2.9'), 'state.json']);
});

test('a copy that cannot replace itself saves the checked file and installs nothing', async (t) => {
  const feed = await release(); t.after(feed.close);
  const c = client(feed, { self: false });
  await c.updater.start();
  c.updater.setQuiet(true);
  await c.updater.check({ manual: true });
  assert.deepEqual([c.updater.status.state, c.updater.status.self], ['available', false]);
  c.updater.download({ asked: true });
  await c.updater.settled();
  assert.equal(c.updater.status.state, 'saved');
  assert.equal((await c.updater.install({ restart: true })).installed, false);
  assert.equal((await c.updater.savedFile()).path, c.file());
  writeFileSync(c.file(), 'swapped');
  assert.equal(await c.updater.savedFile(), null);
});

test('an update folder that is a link, or a file, is refused', async (t) => {
  const feed = await release(); t.after(feed.close);
  const base = mkdtempSync(path.join(os.tmpdir(), 'bh-updater-'));
  mkdirSync(path.join(base, 'elsewhere'));
  symlinkSync(path.join(base, 'elsewhere'), path.join(base, 'updates'));
  const c = client(feed, { root: path.join(base, 'updates') });
  await c.updater.start();
  assert.equal(c.updater.status.self, false);
  writeFileSync(path.join(base, 'file'), '');
  await assert.rejects(privateFolder(path.join(base, 'file')));
  mkdirSync(path.join(base, 'open'), { mode: 0o777 }); chmodSync(path.join(base, 'open'), 0o777);
  await privateFolder(path.join(base, 'open'));
  assert.equal(statSync(path.join(base, 'open')).mode & 0o777, 0o700);
  await assert.rejects(privateFolder(path.join(base, 'open'), 1), /someone else/);
});

test('a damaged state file starts over', async (t) => {
  const feed = await release(); t.after(feed.close);
  const c = client(feed);
  mkdirSync(c.root, { recursive: true });
  for (const text of ['{', '[]', 'null', '{"ready":5,"attempts":[1],"installing":"x"}']) {
    writeFileSync(path.join(c.root, 'state.json'), text);
    assert.deepEqual(await client(feed, { root: c.root }).updater.start(), { installing: false });
  }
});

/* ---- install-update.mjs */
test('the Windows installer runs silently, once started, and reopens only on a restart', async () => {
  const calls = [];
  const start = (...args) => { calls.push(args); const child = new EventEmitter(); child.pid = 77; child.unref = () => {}; queueMicrotask(() => child.emit('spawn')); return child; };
  assert.deepEqual(await installUpdate('win-setup', 'C:\\u\\s.exe', { restart: false }, { start }), { pid: 77, reopens: false });
  assert.deepEqual(await installUpdate('win-setup', 'C:\\u\\s.exe', { restart: true }, { start }), { pid: 77, reopens: true });
  assert.deepEqual(calls.map((c) => c[1]), [['/S', '--updated'], ['/S', '--updated', '--force-run']]);
  const blocked = () => { const child = new EventEmitter(); queueMicrotask(() => child.emit('error', new Error('blocked'))); return child; };
  await assert.rejects(installUpdate('win-setup', 'x', {}, { start: blocked }), /blocked/);
  for (const kind of ['win-zip', 'mac-arm64', 'mac-x64', 'deb']) {
    assert.equal(await canInstall(kind, {}), false);
    await assert.rejects(installUpdate(kind, 'x', {}), /can't replace itself/);
  }
});

test('an AppImage starts again once this process has gone, with its arguments', { skip: process.platform === 'win32' }, async () => {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'bh-relaunch-'));
  const file = path.join(folder, 'my app'), seen = path.join(folder, 'seen');
  writeFileSync(file, `#!/bin/sh\nprintf '%s|' "$@" > '${seen}'\n`); chmodSync(file, 0o755);
  const { spawn } = await import('node:child_process');
  for (const shell of ['/bin/sh', '/bin/bash'].filter(existsSync)) {
    rmSync(seen, { force: true });
    const old = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)']);
    relaunchAppImage(['--windowed', 'a b', '$(x)'], { env: { APPIMAGE: file }, pid: old.pid, shell });
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.equal(existsSync(seen), false);
    old.kill('SIGKILL');
    for (let i = 0; i < 50 && !existsSync(seen); i++) await new Promise((resolve) => setTimeout(resolve, 100));
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(readFileSync(seen, 'utf8'), '--windowed|a b|$(x)|');
  }
});

test('an AppImage is replaced in one step, through a link, and only by the signed bytes', async () => {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'bh-appimage-'));
  const real = path.join(folder, 'Bunnyhop.AppImage'), link = path.join(folder, 'link');
  writeFileSync(real, 'old'); chmodSync(real, 0o755); symlinkSync(real, link);
  const file = path.join(folder, 'download'), bytes = randomBytes(2_500_000);
  writeFileSync(file, bytes);
  const env = { APPIMAGE: link };
  assert.equal(await canInstall('appimage', env), true);
  await assert.rejects(installUpdate('appimage', file, { sha256: sha('other'), size: bytes.length }, { env }), /changed on disk/);
  assert.equal(readFileSync(real, 'utf8'), 'old');
  assert.deepEqual(await installUpdate('appimage', file, { sha256: sha(bytes), size: bytes.length }, { env }), { reopens: false });
  assert.deepEqual(readFileSync(real), bytes);
  assert.equal(statSync(real).mode & 0o777, 0o755);
  assert.deepEqual(readdirSync(folder).sort(), ['Bunnyhop.AppImage', 'download', 'link']);
  chmodSync(folder, 0o500);
  try { assert.equal(await canInstall('appimage', env), false); } finally { chmodSync(folder, 0o700); }
  assert.equal(await canInstall('appimage', {}), false);
});
