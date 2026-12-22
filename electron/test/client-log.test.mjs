import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cleanLogText, ClientLog } from '../client-log.mjs';

function temp(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'bunnyhop-log-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('no account name, sign-in code or second line gets into the log', () => {
  assert.equal(cleanLogText('open C:\\Users\\sam\\AppData\\x', 'C:\\Users\\sam'), 'open ~\\AppData\\x');
  assert.equal(cleanLogText('at /home/sam/.config', '/home/sam'), 'at ~/.config');
  assert.equal(cleanLogText('load https://bunnyhop.lol/auth?code=secret&state=1 failed'), 'load https://bunnyhop.lol/auth failed');
  assert.equal(cleanLogText('go discord-155://join#secret'), 'go discord-155://join');
  assert.equal(cleanLogText('a\nb'), 'a b');
});

test('a repeated warning is counted, not repeated', (t) => {
  const log = new ClientLog(path.join(temp(t), 'logs', 'client.log'), { now: () => new Date(0) });
  for (let i = 0; i < 5; i++) log.write('[client] %s', 'no Discord');
  log.write('[client] other');
  assert.deepEqual(log.tail(), ['1970-01-01T00:00:00.000Z [client] no Discord', '  (4 more times)', '1970-01-01T00:00:00.000Z [client] other']);
});

test('the log stays small, keeps the newest lines and never throws', (t) => {
  const dir = temp(t);
  const file = path.join(dir, 'client.log');
  const log = new ClientLog(file, { maxBytes: 2000 });
  for (let i = 0; i < 200; i++) log.write('line', i);
  assert.ok(statSync(file).size <= 2000);
  assert.match(log.tail(3).at(-1), /line 199$/);
  writeFileSync(path.join(dir, 'blocked'), '');
  const blocked = new ClientLog(path.join(dir, 'blocked', 'client.log'));
  blocked.write('x');
  assert.deepEqual(blocked.tail(), []);
  assert.equal(readFileSync(path.join(dir, 'blocked'), 'utf8'), '');
});
