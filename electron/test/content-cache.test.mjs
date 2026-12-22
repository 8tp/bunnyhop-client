import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { ContentCache } from '../content-cache.mjs';
const hash = b => createHash('sha256').update(b).digest('hex');

test('cache persists across instances, separates versions, and rejects corrupt files', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'bunnyhop-cache-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cache = new ContentCache(root);
  const first = Buffer.from('first map'), second = Buffer.from('updated map');
  assert.equal(await cache.get(hash(first)), null);
  assert.equal(await cache.put(hash(first), first), true);
  assert.equal(await cache.put(hash(second), second), true);
  const restarted = new ContentCache(root);
  assert.deepEqual(await restarted.get(hash(first)), first);
  assert.deepEqual(await restarted.get(hash(second)), second);
  await writeFile(cache.file(hash(first)), 'corrupted');
  assert.equal(await restarted.get(hash(first)), null);
  assert.equal(await restarted.put(hash(first), second), false);
  assert.equal(await restarted.get(hash(first)), null);
});

test('the cache stays under its limit, dropping what was unused for longest, and clears only its own files', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'bunnyhop-cache-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cache = new ContentCache(root, { maxTotal: 250 });
  const map = n => Buffer.alloc(100, n);
  const key = n => hash(map(n));
  for (const n of [1, 2]) {
    assert.equal(await cache.put(key(n), map(n)), true);
    await utimes(cache.file(key(n)), n, n);
  }
  assert.equal(await cache.size(), 200);
  // Opened again: 2 is now the one unused for longest.
  assert.ok(await cache.get(key(1)));
  assert.equal(await cache.put(key(3), map(3)), true);
  assert.equal(await cache.size(), 200);
  assert.equal(await cache.get(key(2)), null);
  assert.ok(await cache.get(key(1)));
  assert.ok(await cache.get(key(3)));
  // One file over the limit by itself still loads once and is kept.
  const small = new ContentCache(root, { maxTotal: 50 });
  assert.equal(await small.put(key(4), map(4)), true);
  assert.ok(await small.get(key(4)));
  await mkdir(path.join(root, 'ab'), { recursive: true });
  await writeFile(path.join(root, 'ab', 'notes.txt'), 'mine');
  await writeFile(path.join(root, 'readme.txt'), 'mine');
  await cache.clear();
  assert.equal(await cache.size(), 0);
  assert.equal(await readFile(path.join(root, 'ab', 'notes.txt'), 'utf8'), 'mine');
  assert.equal(await readFile(path.join(root, 'readme.txt'), 'utf8'), 'mine');
});

test('invalid keys and unavailable storage are nonfatal misses', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'bunnyhop-cache-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const bytes = Buffer.from('map');
  const cache = new ContentCache(path.join(root, 'blocked'));
  await writeFile(cache.root, 'not a directory');
  assert.equal(await cache.put(hash(bytes), bytes), false);
  assert.equal(await cache.get(hash(bytes)), null);
  for (const key of ['../escape', null, {}, 'a'.repeat(65)]) {
    assert.equal(await cache.get(key), null);
    assert.equal(await cache.put(key, bytes), false);
  }
  assert.equal(await cache.put(hash(bytes), 'not bytes'), false);
});

test('sandbox bridge forwards cache bytes and Discord artwork through narrow channels', async () => {
  const calls = [];
  const listeners = [];
  let bridge;
  vm.runInNewContext(readFileSync(new URL('../game-preload.cjs', import.meta.url), 'utf8'), {
    window: { addEventListener() {} },
    require: () => ({ contextBridge: { exposeInMainWorld: (_name, value) => { bridge = value; } },
      ipcRenderer: { invoke: (...args) => { calls.push(args); return Promise.resolve(null); }, send: (...args) => calls.push(args), on: (...args) => listeners.push(args) } }),
  });
  const bytes = new Uint8Array([1,2,3]);
  await bridge.getCachedContent(hash(bytes));
  await bridge.cacheContent(hash(bytes), bytes);
  bridge.setPresence({ kind: 'playing', mapImage: '/thumbs/map.webp' });
  assert.equal(calls[0][0], 'client:cache-get');
  assert.equal(calls[1][0], 'client:cache-put');
  assert.equal(calls[1][2], bytes);
  assert.equal(calls[2][1].mapImage, '/thumbs/map.webp');
  assert.equal(calls[2][1].room, null);
  bridge.setPresence({ kind: 'playing', room: { id: 'eu-1\u0007', lobby: 'yes', players: 3, max: 12, secret: 'x' } });
  assert.deepEqual({ ...calls[3][1].room }, { id: 'eu-1', lobby: false, players: 3, max: 12 });

  // The benchmark: registering tells the shell; its request reaches the game; results go back on their own channel.
  const requests = [];
  bridge.onBenchmark((r) => requests.push(r));
  assert.equal(calls[4][0], 'client:benchmark-ready');
  const [channel, deliver] = listeners.find(([name]) => name === 'client:benchmark');
  assert.equal(channel, 'client:benchmark');
  deliver({}, { seconds: 30 });
  assert.equal(requests[0].seconds, 30);
  bridge.benchmarkResult({ frames: 10 });
  assert.equal(calls[5][0], 'client:benchmark-result');
});
