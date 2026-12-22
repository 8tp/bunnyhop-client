/* Local release helper (docs/releases.md). Nothing here runs on its own and
   nothing is published without `draft`, which only makes a draft release.

     node scripts/release.mjs keygen                  one-time Ed25519 release key
     node scripts/release.mjs keygen --spare          the spare key, kept somewhere else
     node scripts/release.mjs lock                    put a passphrase on the release key
     node scripts/release.mjs manifest --notes "..."  sign bunnyhop-update.json, write SHA256SUMS
     node scripts/release.mjs draft                   upload dist/electron artifacts to a draft release

   The private key lives outside the repository, at BUNNYHOP_RELEASE_KEY or
   ~/.config/bunnyhop-client/release-ed25519.pem. Installed clients run what it
   signs, so it can do more than any other file here. Back it up: without it
   and the spare, no later release reaches installed clients. */
import { createHash, createPrivateKey, generateKeyPairSync, sign } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';

import { readSignedFeed } from '../electron/update-check.mjs';

const REPO = '8tp/bunnyhop-client';
const OUTPUT = path.resolve('dist', 'electron');
const FEED = 'bunnyhop-update.json';
const spare = process.argv.includes('--spare');
const keyFile = process.env.BUNNYHOP_RELEASE_KEY || path.join(os.homedir(), '.config', 'bunnyhop-client', spare ? 'release-ed25519-spare.pem' : 'release-ed25519.pem');
const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const arg = (name) => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};
const ARTIFACT = new RegExp(`^Bunnyhop-${version.replace(/\./g, '\\.')}-(mac|win|linux)-([A-Za-z0-9_]+)(?:-setup)?\\.(dmg|exe|zip|AppImage|deb)$`);

function artifacts() {
  if (!existsSync(OUTPUT)) throw new Error(`no build output in ${OUTPUT}`);
  const names = readdirSync(OUTPUT).filter((name) => ARTIFACT.test(name)).sort();
  if (!names.length) throw new Error(`no Bunnyhop-${version}-* artifacts in ${OUTPUT}; run npm run release:build first`);
  return names;
}

/** Asks in the terminal without showing what is typed. Never from an argument or the environment, where other programs can read it. */
function askPassphrase(question) {
  if (!process.stdin.isTTY) throw new Error('the release key has a passphrase; run this in a terminal');
  process.stdout.write(question);
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: new Writable({ write: (_chunk, _encoding, done) => done() }), terminal: true });
    rl.question('', (answer) => { rl.close(); process.stdout.write('\n'); resolve(answer); });
  });
}

async function privateKey() {
  const pem = readFileSync(keyFile);
  return createPrivateKey(pem.includes('ENCRYPTED') ? { key: pem, passphrase: await askPassphrase('Release key passphrase: ') } : pem);
}

async function lock() {
  const pem = readFileSync(keyFile);
  if (pem.includes('ENCRYPTED')) throw new Error(`${keyFile} has a passphrase already`);
  const key = createPrivateKey(pem);
  const passphrase = await askPassphrase('New passphrase (12 characters or more): ');
  if (passphrase.length < 12 || passphrase !== await askPassphrase('Again: ')) throw new Error('too short, or not the same twice; nothing changed');
  const temporary = `${keyFile}.new`;
  writeFileSync(temporary, key.export({ type: 'pkcs8', format: 'pem', cipher: 'aes-256-cbc', passphrase }), { mode: 0o600, flag: 'wx' });
  createPrivateKey({ key: readFileSync(temporary), passphrase });
  renameSync(temporary, keyFile);
  console.log(`${keyFile} needs the passphrase from now on. Copies made before still work without it.`);
}

function keygen() {
  if (existsSync(keyFile)) throw new Error(`${keyFile} already exists; a new key would orphan installed clients`);
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  mkdirSync(path.dirname(keyFile), { recursive: true, mode: 0o700 });
  writeFileSync(keyFile, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' });
  const pem = publicKey.export({ type: 'spki', format: 'pem' });
  const source = path.resolve('electron', 'update-check.mjs');
  const text = readFileSync(source, 'utf8');
  const body = pem.trim().split('\n').slice(1, -1).join('\n');
  if (spare) {
    if (!text.includes("'__SPARE_PUBLIC_KEY__'")) throw new Error('update-check.mjs has a spare key already');
    writeFileSync(source, text.replace("'__SPARE_PUBLIC_KEY__'", `\`${pem}\``));
  } else if (text.includes('__RELEASE_PUBLIC_KEY__')) writeFileSync(source, text.replace('__RELEASE_PUBLIC_KEY__', body));
  console.log(`Private key written to ${keyFile} (back it up). Public key:\n${pem}`);
}

/** A build for trying updates listens to a feed on a home network. It must never be signed or uploaded. */
async function refuseTestBuilds() {
  const { default: asar } = await import('@electron/asar');
  for (const folder of readdirSync(OUTPUT, { withFileTypes: true }).filter((entry) => entry.isDirectory())) {
    for (const place of ['resources', 'Bunnyhop.app/Contents/Resources']) {
      const archive = path.join(OUTPUT, folder.name, place, 'app.asar');
      if (!existsSync(archive)) continue;
      const built = JSON.parse(asar.extractFile(archive, 'package.json').toString('utf8'));
      if (built.bunnyhopUpdateTest || built.version !== version || built.bunnyhopReleaseBuild !== true) throw new Error(`${folder.name} is not a release build of ${version}`);
    }
  }
}

async function manifest() {
  await refuseTestBuilds();
  const notes = String(arg('--notes') || '').trim();
  if (!notes) throw new Error('--notes "one line players see in F10" is required');
  const files = artifacts().map((name) => {
    const bytes = readFileSync(path.join(OUTPUT, name));
    const [, platform, arch] = ARTIFACT.exec(name);
    return { name, platform, arch, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
  });
  const body = JSON.stringify({
    schema: 1,
    product: 'bunnyhop-client',
    version,
    publishedAt: new Date().toISOString(),
    page: `https://github.com/${REPO}/releases/tag/v${version}`,
    notes: notes.slice(0, 500),
    files,
  });
  const signature = sign(null, Buffer.from(body, 'utf8'), await privateKey()).toString('base64');
  const feed = `${JSON.stringify({ manifest: body, signature }, null, 2)}\n`;
  // The shipped public key must accept it, or installed clients would ignore this release.
  if (readSignedFeed(feed)?.version !== version) throw new Error('the signed feed does not verify against electron/update-check.mjs');
  writeFileSync(path.join(OUTPUT, FEED), feed);
  writeFileSync(path.join(OUTPUT, 'SHA256SUMS'), files.map((f) => `${f.sha256}  ${f.name}`).join('\n') + '\n');
  console.log(`Signed ${FEED} for ${version}:\n${files.map((f) => `  ${f.name}`).join('\n')}`);
}

function draft() {
  const tag = `v${version}`;
  execFileSync('git', ['rev-parse', '--verify', '--quiet', `refs/tags/${tag}`], { stdio: 'ignore' });
  const feed = readSignedFeed(readFileSync(path.join(OUTPUT, FEED), 'utf8'));
  if (feed?.version !== version) throw new Error(`${FEED} is missing or not for ${version}; run manifest first`);
  const notesFile = path.join(OUTPUT, 'release-notes.md');
  writeFileSync(notesFile, `${feed.notes}\n\nInstall help, including the one-time Windows and macOS security prompts: https://github.com/${REPO}#install\n\nChecksums are in SHA256SUMS.\n`);
  const upload = [...artifacts(), FEED, 'SHA256SUMS'].map((name) => path.join(OUTPUT, name));
  execFileSync('gh', ['release', 'create', tag, '--repo', REPO, '--verify-tag', '--draft', '--title', `Bunnyhop Client ${version}`, '--notes-file', notesFile, ...upload], { stdio: 'inherit' });
  console.log('Draft created. Review it on GitHub, then publish. Installed clients update themselves only once the site opens this version (docs/releases.md).');
}

const command = process.argv[2];
if (command === 'keygen') keygen();
else if (command === 'lock') await lock();
else if (command === 'manifest') await manifest();
else if (command === 'draft') draft();
else {
  console.error('usage: node scripts/release.mjs keygen [--spare] | lock | manifest --notes "..." | draft');
  process.exit(2);
}
