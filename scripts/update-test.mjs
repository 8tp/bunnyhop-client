/* Trying an update for real, without a release (docs/releases.md).

     npm run update-test -- build --host 192.168.1.20 --win     two builds, "0.2.7" and "0.2.8", and a feed for them
     npm run update-test -- serve                               serves them on that address

   The builds are called Bunnyhop Update Test. They keep to their own folder,
   settings and sign-in, and believe only this feed and the key made for it
   here, which is thrown away with dist/update-test. A real copy can't see the
   feed, and scripts/release.mjs refuses to sign these builds. */
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createReadStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import process from 'node:process';
import { createInterface } from 'node:readline';

import { readSignedFeed, updateFile, updateSource } from '../electron/update-check.mjs';

const ROOT = path.resolve('dist', 'update-test');
const KINDS = { win: ['win-x64-setup.exe', 'win', 'x64', 'win-setup'], linux: ['linux-x86_64.AppImage', 'linux', 'x86_64', 'appimage'] };
const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
const [from, to] = (arg('--versions') || '0.2.7,0.2.8').split(',');

function build() {
  const systems = Object.keys(KINDS).filter((name) => process.argv.includes(`--${name}`));
  const origin = `http://${arg('--host') || '127.0.0.1'}:${arg('--port') || 8047}`;
  if (!systems.length) throw new Error('say what to build: --win, --linux or both');
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const key = publicKey.export({ type: 'spki', format: 'pem' });
  if (!updateSource({ origin, key })) throw new Error(`${origin} is not this computer or a home network`);
  rmSync(ROOT, { recursive: true, force: true });
  mkdirSync(ROOT, { recursive: true });
  for (const version of [from, to]) {
    const output = path.join(ROOT, 'build');
    const config = path.join(ROOT, 'builder.json');
    // Its own name in all three places: the Windows installer names its folder after the package.
    writeFileSync(config, JSON.stringify({
      extends: path.resolve('electron', 'electron-builder.yml'),
      appId: 'lol.bunnyhop.client.updatetest',
      productName: 'Bunnyhop Update Test',
      artifactName: 'Bunnyhop-${version}-${os}-${arch}.${ext}',
      directories: { output },
      nsis: { artifactName: 'Bunnyhop-${version}-${os}-${arch}-setup.${ext}' },
      extraMetadata: { name: 'bunnyhop-client-update-test', version, bunnyhopReleaseBuild: true, bunnyhopUpdateTest: { origin, key } },
    }));
    const targets = systems.flatMap((name) => (name === 'win' ? ['--win', 'nsis'] : ['--linux', 'AppImage']));
    const { status } = spawnSync(process.execPath, [path.resolve('node_modules', 'electron-builder', 'cli.js'), '--config', config, ...targets, '--x64', '--publish', 'never'], { stdio: 'inherit', env: { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: 'false' } });
    if (status) throw new Error('the build failed');
    mkdirSync(path.join(ROOT, `v${version}`), { recursive: true });
    for (const name of systems) renameSync(path.join(output, `Bunnyhop-${version}-${KINDS[name][0]}`), path.join(ROOT, `v${version}`, `Bunnyhop-${version}-${KINDS[name][0]}`));
    rmSync(output, { recursive: true, force: true });
  }
  const files = systems.map((system) => {
    const [suffix, platform, arch] = KINDS[system];
    const name = `Bunnyhop-${to}-${suffix}`;
    const bytes = readFileSync(path.join(ROOT, `v${to}`, name));
    return { name, platform, arch, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
  });
  const manifest = JSON.stringify({ schema: 1, product: 'bunnyhop-client', version: to, publishedAt: new Date().toISOString(), page: `https://github.com/8tp/bunnyhop-client/releases/tag/v${to}`, notes: 'A test update', files });
  const note = JSON.stringify({ manifest, signature: sign(null, Buffer.from(manifest), privateKey).toString('base64') });
  const read = readSignedFeed(note, key);
  if (!systems.every((name) => updateFile(read, KINDS[name][3]))) throw new Error('the test note does not read back');
  writeFileSync(path.join(ROOT, 'bunnyhop-update.json'), note);
  writeFileSync(path.join(ROOT, 'origin'), origin);
  console.log(`Ready. Start the feed with: npm run update-test -- serve\nThen open ${origin} on the computer to test.`);
}

function serve() {
  if (!existsSync(path.join(ROOT, 'origin'))) throw new Error('run the build step first');
  const { hostname, port, origin } = new URL(readFileSync(path.join(ROOT, 'origin'), 'utf8'));
  const state = { paused: process.argv.includes('--paused'), wrong: false, cut: false };
  createServer((req, res) => {
    const { pathname } = new URL(req.url, origin);
    if (pathname === '/hold') { res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify({ version: to, paused: state.paused, rollout: 100 })); }
    if (pathname === '/') {
      res.setHeader('content-type', 'text/html');
      return res.end(`<!doctype html><title>Update test</title><h1>Bunnyhop Update Test</h1>${Object.values(KINDS).map(([suffix]) => `v${from}/Bunnyhop-${from}-${suffix}`).filter((file) => existsSync(path.join(ROOT, file))).map((file) => `<p><a href="/${file}">${path.basename(file)}</a>`).join('')}`);
    }
    if (pathname !== '/bunnyhop-update.json' && !/^\/v\d+\.\d+\.\d+\/Bunnyhop-[\w.-]+$/.test(pathname)) { res.statusCode = 404; return res.end(); }
    const file = path.join(ROOT, pathname);
    if (!existsSync(file)) { res.statusCode = 404; return res.end(); }
    const { size } = statSync(file);
    const start = Math.min(Number(/^bytes=(\d+)-$/.exec(req.headers.range ?? '')?.[1] ?? 0), size - 1);
    console.log(new Date().toLocaleTimeString(), pathname, start ? `from ${start}` : '');
    res.writeHead(start ? 206 : 200, { 'content-type': 'application/octet-stream', 'content-length': size - start, ...(start ? { 'content-range': `bytes ${start}-${size - 1}/${size}` } : {}) });
    const update = pathname.startsWith(`/v${to}/`);
    let sent = 0;
    const stream = createReadStream(file, { start });
    stream.on('data', (chunk) => {
      if (update && state.wrong && !sent) chunk[0] ^= 1;
      sent += chunk.length;
      if (!res.write(chunk)) { stream.pause(); res.once('drain', () => stream.resume()); }
      if (update && state.cut && sent > 20_000_000) { stream.destroy(); res.destroy(); }
    });
    stream.on('end', () => res.end());
    res.on('close', () => stream.destroy());
  }).listen(Number(port), hostname === 'localhost' ? '127.0.0.1' : hostname, () => console.log(`Serving ${from} and its update ${to} on ${origin}\nType: pause, open, wrong (damages the file), cut (stops it at 20 MB), fix, or quit.`));
  createInterface({ input: process.stdin }).on('line', (line) => {
    const word = line.trim();
    if (word === 'pause' || word === 'open') state.paused = word === 'pause';
    else if (word === 'wrong' || word === 'cut') state[word] = true;
    else if (word === 'fix') state.wrong = state.cut = false;
    else if (word === 'quit') process.exit(0);
    console.log(state);
  });
}

const command = process.argv[2];
if (command === 'build') build();
else if (command === 'serve') serve();
else {
  console.error('usage: npm run update-test -- build --host <this computer> [--win] [--linux] | serve [--paused]');
  process.exit(2);
}
