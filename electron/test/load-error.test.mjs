import test from 'node:test';
import assert from 'node:assert/strict';
import { loadErrorUrl, retryDelay, SiteRetry } from '../load-error.mjs';

const html = (details) => decodeURIComponent(loadErrorUrl(details).replace(/^data:text\/html;charset=utf-8,/, ''));

test('the page says what is wrong and its link keeps the address that failed', () => {
  const target = 'https://bunnyhop.lol/?map=bhop_a&client=x';
  assert.match(html({ kind: 'offline', target }), /Can’t reach bunnyhop\.lol/);
  assert.match(html({ kind: 'slow', target }), /Still connecting/);
  assert.match(html({ kind: 'server', status: 503, target }), /error \(503\)/);
  for (const kind of ['offline', 'slow', 'server', 'unknown']) assert.match(html({ kind, target }), /href="https:\/\/bunnyhop\.lol\/\?map=bhop_a&#38;client=x"/);
});

test('an address can not break out of the page, which runs no script', () => {
  const page = html({ target: 'https://bunnyhop.lol/"><script>alert(1)</script>' });
  assert.equal(page.includes('<script'), false);
  assert.match(page, /default-src 'none'/);
});

test('it asks again until the site answers, waits longer each time, and opens the game once', async () => {
  const waits = [];
  let next = null;
  const answers = [false, new Error('offline'), false, true];
  let opened = 0;
  const retry = new SiteRetry({
    probe: async () => { const a = answers.shift(); if (a instanceof Error) throw a; return a; },
    onReady: () => { opened++; },
    schedule: (fn, ms) => { waits.push(ms); next = fn; return waits.length; },
    cancel: () => { next = null; },
  });
  retry.start();
  while (next) { const run = next; next = null; await run(); }
  assert.equal(opened, 1);
  assert.deepEqual(waits, [2000, 3000, 4500, 6750]);
  assert.equal(retryDelay(50), 20_000);
});

test('a try still under way when the retry is stopped opens nothing', async () => {
  let opened = 0;
  let answer;
  let run;
  const retry = new SiteRetry({ probe: () => new Promise((resolve) => { answer = resolve; }), onReady: () => { opened++; }, schedule: (fn) => { run = fn; return 1; }, cancel() {} });
  retry.start();
  const pending = run();
  retry.stop();
  answer(true);
  await pending;
  assert.equal(opened, 0);
});
