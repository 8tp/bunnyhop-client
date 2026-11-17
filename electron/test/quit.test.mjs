import { test } from 'node:test';
import assert from 'node:assert/strict';

import { settleWrites, WriteTracker } from '../quit.mjs';

const clock = () => {
  let t = 0;
  return { now: () => t, sleep: async ms => { t += ms; } };
};

test('only writes are tracked, until they finish or fail', () => {
  const w = new WriteTracker();
  w.start({ id: 1, method: 'GET' });
  w.start({ id: 2, method: 'HEAD' });
  assert.equal(w.pending, 0);
  w.start({ id: 3, method: 'POST' });
  w.start({ id: 4, method: 'PUT' });
  assert.equal(w.pending, 2);
  w.end({ id: 3 });
  w.end({ id: 4 });
  w.end({ id: 99 });
  w.start(null);
  assert.equal(w.pending, 0);
});

test('quit waits the minimum when nothing is in flight', async () => {
  const c = clock();
  const r = await settleWrites(new WriteTracker(), { min: 150, max: 1000, poll: 25, ...c });
  assert.equal(r.waited, 150);
});

test('quit waits for a beacon in flight, then goes', async () => {
  const c = clock();
  const w = new WriteTracker();
  w.start({ id: 7, method: 'POST' });
  const sleep = async ms => { await c.sleep(ms); if (c.now() >= 400) w.end({ id: 7 }); };
  const r = await settleWrites(w, { min: 150, max: 1000, poll: 25, now: c.now, sleep });
  assert.equal(r.waited, 400);
  assert.equal(r.pending, 0);
});

test('quit never waits longer than the maximum', async () => {
  const c = clock();
  const w = new WriteTracker();
  w.start({ id: 1, method: 'POST' });
  const r = await settleWrites(w, { min: 150, max: 1000, poll: 25, ...c });
  assert.equal(r.waited, 1000);
  assert.equal(r.pending, 1);
});
