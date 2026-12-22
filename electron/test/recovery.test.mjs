import test from 'node:test';
import assert from 'node:assert/strict';
import { backendPrompt, CrashRecovery, HANG_PROMPT } from '../recovery.mjs';

const home = 'https://bunnyhop.lol/';
const url = 'https://bunnyhop.lol/?map=bhop_a';

test('a crashed page opens again where it was, and at home when it crashes there again within a minute', () => {
  const recovery = new CrashRecovery();
  const first = recovery.crashed({ reason: 'crashed', url, home, now: 1000 });
  assert.equal(first.target, url);
  assert.deepEqual(first.prompt.buttons, ['Reload game', 'Close']);
  assert.equal(recovery.crashed({ reason: 'crashed', url, home, now: 30_000 }).target, home);
  assert.equal(recovery.crashed({ reason: 'crashed', url, home, now: 200_000 }).target, url);
});

test('running out of memory is said, and a page that ended normally asks nothing', () => {
  const recovery = new CrashRecovery();
  assert.equal(recovery.crashed({ reason: 'clean-exit', url, home }), null);
  assert.match(recovery.crashed({ reason: 'oom', url, home }).prompt.detail, /out of memory/);
});

test('Escape and Enter wait on a page that hangs', () => {
  assert.equal(HANG_PROMPT.buttons[HANG_PROMPT.defaultId], 'Wait');
  assert.equal(HANG_PROMPT.buttons[HANG_PROMPT.cancelId], 'Wait');
});

test('only a hand-picked GPU backend without WebGL offers Automatic', () => {
  assert.equal(backendPrompt({ gpuBackend: 'auto', webgl: 'disabled_off' }), null);
  assert.equal(backendPrompt({ gpuBackend: 'vulkan', webgl: 'enabled' }), null);
  assert.equal(backendPrompt({ gpuBackend: 'vulkan', webgl: undefined }), null);
  assert.match(backendPrompt({ gpuBackend: 'vulkan', webgl: 'disabled_off' }).message, /^Vulkan /);
  assert.match(backendPrompt({ gpuBackend: 'd3d11', webgl: 'unavailable_off' }).message, /^Direct3D 11 /);
});
