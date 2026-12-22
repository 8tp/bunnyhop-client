import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { RELEASE_PUBLIC_KEYS, checkForUpdate, compareVersions, fetchHold, holdAllows, installerUrl, isReleasePage, packageKind, readHold, readSignedFeed, updateSource } from '../update-check.mjs';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const pem = publicKey.export({ type: 'spki', format: 'pem' });
function feed(fields = {}, key = privateKey) {
  const manifest = JSON.stringify({ schema: 1, product: 'bunnyhop-client', version: '0.2.0', page: 'https://github.com/8tp/bunnyhop-client/releases/tag/v0.2.0', notes: 'Faster', files: [], ...fields });
  return JSON.stringify({ manifest, signature: sign(null, Buffer.from(manifest), key).toString('base64') });
}
const respond = (body, status = 200) => async () => new Response(body, { status });

test('the shipped release key is a real Ed25519 key', () => {
  assert.ok(RELEASE_PUBLIC_KEYS.length >= 1);
  for (const key of RELEASE_PUBLIC_KEYS) assert.doesNotMatch(key, /__/);
  assert.equal(readSignedFeed(feed(), RELEASE_PUBLIC_KEYS), null);
});

test('versions compare numerically', () => {
  assert.equal(compareVersions('0.10.0', '0.9.9'), 1);
  assert.equal(compareVersions('1.0.0', '1.0.0'), 0);
  assert.equal(compareVersions('0.1.0', '0.2.0'), -1);
  assert.equal(compareVersions('v1.0.0', '1.0.0'), null);
});

test('only release pages may be opened from a feed', () => {
  assert.equal(isReleasePage('https://github.com/8tp/bunnyhop-client/releases/tag/v0.2.0'), true);
  assert.equal(isReleasePage('https://bunnyhop.lol/download'), true);
  for (const u of ['http://github.com/8tp/bunnyhop-client/releases', 'https://github.com/evil/bunnyhop-client/releases', 'https://github.com/8tp/bunnyhop-client/releases/download/v1.0.0/x.exe', 'https://bunnyhop.lol/download?x=1', 'https://user@bunnyhop.lol/download', 'https://bunnyhop.lol.evil.test/download']) assert.equal(isReleasePage(u), false, u);
});

test('a signed feed is read; altered, wrongly signed or misdirected feeds are not', () => {
  assert.deepEqual(readSignedFeed(feed(), pem), { version: '0.2.0', page: 'https://github.com/8tp/bunnyhop-client/releases/tag/v0.2.0', notes: 'Faster', files: [] });
  const tampered = JSON.parse(feed());
  tampered.manifest = tampered.manifest.replace('0.2.0', '9.9.9');
  assert.equal(readSignedFeed(JSON.stringify(tampered), pem), null);
  assert.equal(readSignedFeed(feed({}, generateKeyPairSync('ed25519').privateKey), pem), null);
  assert.equal(readSignedFeed(feed({ page: 'https://evil.test/' }), pem), null);
  assert.equal(readSignedFeed(feed({ product: 'other' }), pem), null);
  assert.equal(readSignedFeed('not json', pem), null);
  assert.equal(readSignedFeed('x'.repeat(70_000), pem), null);
});

test('checkForUpdate reports newer releases only, and failures as errors', async () => {
  assert.equal((await checkForUpdate({ fetch: respond(feed()), currentVersion: '0.1.0', publicKeys: pem })).state, 'available');
  assert.equal((await checkForUpdate({ fetch: respond(feed()), currentVersion: '0.2.0', publicKeys: pem })).state, 'current');
  assert.equal((await checkForUpdate({ fetch: respond('', 404), currentVersion: '0.1.0', publicKeys: pem })).state, 'current');
  assert.equal((await checkForUpdate({ fetch: respond('', 500), currentVersion: '0.1.0', publicKeys: pem })).state, 'error');
  assert.equal((await checkForUpdate({ fetch: respond(feed({}, generateKeyPairSync('ed25519').privateKey)), currentVersion: '0.1.0', publicKeys: pem })).state, 'error');
  assert.equal((await checkForUpdate({ fetch: async () => { throw new Error('offline'); }, currentVersion: '0.1.0', publicKeys: pem })).message, 'offline');
});

test('Download gets the file this copy was installed from', () => {
  const win = (names) => packageKind({ platform: 'win32', arch: 'x64', exe: 'C:\\Apps\\Bunnyhop\\Bunnyhop.exe', exists: (file) => names.includes(file) });
  assert.equal(win(['C:\\Apps\\Bunnyhop\\Uninstall Bunnyhop.exe']), 'win-setup');
  assert.equal(win([]), 'win-zip');
  assert.equal(packageKind({ platform: 'darwin', arch: 'arm64' }), 'mac-arm64');
  assert.equal(packageKind({ platform: 'darwin', arch: 'x64' }), 'mac-x64');
  assert.equal(packageKind({ platform: 'linux', arch: 'x64', env: { APPIMAGE: '/x.AppImage', APPDIR: '/tmp/.mount_x' }, exe: '/tmp/.mount_x/bunnyhop' }), 'appimage');
  // A deb started from another program's AppImage has that one's variables.
  assert.equal(packageKind({ platform: 'linux', arch: 'x64', env: { APPIMAGE: '/editor.AppImage', APPDIR: '/tmp/.mount_e' }, exe: '/opt/Bunnyhop/bunnyhop' }), 'deb');
  assert.equal(packageKind({ platform: 'linux', arch: 'x64' }), 'deb');
  const update = readSignedFeed(feed({ version: '0.2.7', files: [{ name: 'Bunnyhop-0.2.7-win-x64-setup.exe', platform: 'win', arch: 'x64', size: 1, sha256: 'a'.repeat(64) }] }), pem);
  assert.equal(installerUrl(update, 'win-setup'), 'https://github.com/8tp/bunnyhop-client/releases/download/v0.2.7/Bunnyhop-0.2.7-win-x64-setup.exe');
  // Not in the note, not a version, not a kind: the release page instead.
  for (const args of [[update, 'win-zip'], [{ ...update, version: '0.2.7/../x' }, 'win-setup'], [update, 'toString'], [undefined, 'win-setup']]) assert.equal(installerUrl(...args), null);
});

test('a lost first key: the spare signs, and nobody else does', () => {
  const spare = generateKeyPairSync('ed25519');
  const keys = [pem, spare.publicKey.export({ type: 'spki', format: 'pem' })];
  assert.equal(readSignedFeed(feed({}, spare.privateKey), keys)?.version, '0.2.0');
  assert.equal(readSignedFeed(feed(), keys)?.version, '0.2.0');
  assert.equal(readSignedFeed(feed({}, generateKeyPairSync('ed25519').privateKey), keys), null);
});

test("the site's switch is read strictly, and silence holds back", async () => {
  const open = { version: '0.2.8', paused: false, rollout: 25 };
  assert.deepEqual(readHold({ ...open, more: 1 }), open);
  assert.equal(holdAllows(open, '0.2.8'), true);
  for (const [hold, version] of [[{ ...open, paused: true }, '0.2.8'], [open, '0.2.9'], [{ ...open, version: null }, '0.2.8'], [null, '0.2.8']]) assert.equal(holdAllows(hold, version), false);
  for (const raw of [null, [], 'x', {}, { ...open, paused: 0 }, { ...open, rollout: 101 }, { ...open, rollout: 1.5 }, { ...open, version: '0.2.8-x' }, { paused: false, rollout: 1 }]) assert.equal(readHold(raw), null, JSON.stringify(raw));
  assert.deepEqual(await fetchHold({ fetch: respond(JSON.stringify(open)) }), open);
  assert.equal(await fetchHold({ fetch: respond(JSON.stringify(open), 503) }), null);
  assert.equal(await fetchHold({ fetch: respond('<html>') }), null);
  assert.equal(await fetchHold({ fetch: async () => { throw new Error('offline'); } }), null);
});

test('a test build can only listen to this computer or a home network', () => {
  assert.deepEqual(updateSource(undefined), {});
  assert.deepEqual(updateSource({ origin: 'http://192.168.1.20:8047', key: pem }), { feedUrl: 'http://192.168.1.20:8047/bunnyhop-update.json', holdUrl: 'http://192.168.1.20:8047/hold', downloadBase: 'http://192.168.1.20:8047', publicKeys: [pem] });
  for (const origin of ['http://127.0.0.1:1', 'http://localhost:1', 'http://10.0.0.2:1', 'http://172.16.0.1:1']) assert.ok(updateSource({ origin, key: pem }), origin);
  for (const origin of ['https://bunnyhop.lol', 'http://bunnyhop.lol', 'http://8.8.8.8', 'http://10.evil.test', 'http://192.168.1.20:8047/x', 'http://192.168.1.evil.test', 'http://172.32.0.1', 'http://127.0.0.1.evil.test', undefined]) assert.equal(updateSource({ origin, key: pem }), null, String(origin));
  assert.equal(updateSource({ origin: 'http://127.0.0.1:1' }), null);
});
