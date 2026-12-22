import { createPublicKey, verify } from 'node:crypto';

/* What a release says about itself, and whether to believe it.

   Every release carries one small note, bunnyhop-update.json: the version and
   each file's name, size and SHA-256, signed with the maintainer's Ed25519 key
   (scripts/release.mjs). Release builds are not OS-signed, so this signature is
   the only proof a file is ours. updater.mjs downloads and installs nothing a
   valid note doesn't list. A forged or altered note, or one pointing anywhere
   but the release pages, is ignored.

   The note alone starts nothing: the site also has to have opened that version
   (readHold), which is how a bad release is stopped. */
export const UPDATE_FEED_URL = 'https://github.com/8tp/bunnyhop-client/releases/latest/download/bunnyhop-update.json';
export const UPDATE_HOLD_URL = 'https://bunnyhop.lol/api/download/desktop/update';
const DOWNLOAD_BASE = 'https://github.com/8tp/bunnyhop-client/releases/download';
export const RELEASE_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEARKy2xBqEAMieXg0d2Okq0hBjfiVOEK89F104JN62A98=
-----END PUBLIC KEY-----
`;
/* A spare, so a lost first key doesn't cut installed copies off (docs/releases.md).
   `npm run release:keygen -- --spare` fills it in. */
export const SPARE_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAXquqxelobPVC572kwiRi6Mn87lEwwnG2vCTh2hpkhr0=
-----END PUBLIC KEY-----
`;
export const RELEASE_PUBLIC_KEYS = Object.freeze([RELEASE_PUBLIC_KEY, SPARE_PUBLIC_KEY].filter((key) => key.includes('BEGIN PUBLIC KEY')));
const MAX_FEED_BYTES = 64 * 1024;
/* Far above any release (about 150 MB); a note asking for more is wrong. */
const MAX_FILE_BYTES = 400 * 1024 * 1024;
const VERSION = /^(\d{1,4})\.(\d{1,4})\.(\d{1,4})$/;

export function compareVersions(a, b) {
  const x = VERSION.exec(String(a)), y = VERSION.exec(String(b));
  if (!x || !y) return null;
  for (let i = 1; i <= 3; i++) {
    const d = Number(x[i]) - Number(y[i]);
    if (d) return Math.sign(d);
  }
  return 0;
}

export function isReleasePage(value) {
  try {
    const u = new URL(value);
    if (u.protocol !== 'https:' || u.username || u.password || u.port || u.search || u.hash) return false;
    if (u.hostname === 'github.com') return /^\/8tp\/bunnyhop-client\/releases(?:\/tag\/v\d{1,4}\.\d{1,4}\.\d{1,4})?\/?$/.test(u.pathname);
    return u.hostname === 'bunnyhop.lol' && /^\/download\/?$/.test(u.pathname);
  } catch {
    return false;
  }
}

/* Release files by how this copy was installed (electron-builder.yml
   artifactName and arch), and what the signed note calls their system. */
const INSTALLERS = Object.freeze({
  'win-setup': ['win-x64-setup.exe', 'win', 'x64'],
  'win-zip': ['win-x64.zip', 'win', 'x64'],
  'mac-arm64': ['mac-arm64.dmg', 'mac', 'arm64'],
  'mac-x64': ['mac-x64.dmg', 'mac', 'x64'],
  appimage: ['linux-x86_64.AppImage', 'linux', 'x86_64'],
  deb: ['linux-amd64.deb', 'linux', 'amd64'],
});

/** Which release file this copy came from. The installer leaves its uninstaller beside the program; the zip has none. */
export function packageKind({ platform, arch, env = {}, exe = '', exists }) {
  if (platform === 'win32') {
    const [, folder, name] = /^(.*[\\/])?([^\\/]*?)(?:\.exe)?$/i.exec(exe);
    return exists(`${folder ?? ''}Uninstall ${name}.exe`) ? 'win-setup' : 'win-zip';
  }
  if (platform === 'darwin') return arch === 'arm64' ? 'mac-arm64' : 'mac-x64';
  /* An AppImage's children inherit APPIMAGE, so a deb started from another
     program's AppImage has that one's. Ours is the one this program runs from. */
  return env.APPIMAGE && env.APPDIR && exe.startsWith(`${env.APPDIR.replace(/\/+$/, '')}/`) ? 'appimage' : 'deb';
}

/** The signed note's entry for this kind of copy, or null when it is missing, for another system, or not a size and SHA-256. */
export function updateFile({ version, files = [] } = {}, kind) {
  if (!VERSION.test(String(version)) || !Object.hasOwn(INSTALLERS, kind)) return null;
  const [suffix, platform, arch] = INSTALLERS[kind];
  const name = `Bunnyhop-${version}-${suffix}`;
  const file = files.find((entry) => entry.name === name);
  if (!file || file.platform !== platform || file.arch !== arch) return null;
  if (!Number.isSafeInteger(file.size) || file.size <= 0 || file.size > MAX_FILE_BYTES || !/^[a-f0-9]{64}$/.test(file.sha256)) return null;
  return file;
}

/** The direct download of the update's file of that kind, or null when the signed note doesn't list it. */
export function installerUrl(update, kind, base = DOWNLOAD_BASE) {
  const file = updateFile(update, kind);
  return file ? `${base}/v${update.version}/${file.name}` : null;
}

/* A build made to try updating (docs/releases.md) carries its own feed and key
   in package.json, so it can never meet a real release and no real copy ever
   meets it. Only this computer or a home network can serve one. */
export function updateSource(test) {
  if (!test) return {};
  try {
    const u = new URL(test.origin);
    const local = u.hostname === 'localhost' || /^(127|10|192\.168|172\.(1[6-9]|2\d|3[01]))(\.\d{1,3}){2,3}$/.test(u.hostname);
    if (u.protocol !== 'http:' || !local || u.origin !== test.origin || !String(test.key).includes('BEGIN PUBLIC KEY')) return null;
    return { feedUrl: `${u.origin}/bunnyhop-update.json`, holdUrl: `${u.origin}/hold`, downloadBase: u.origin, publicKeys: [test.key] };
  } catch {
    return null;
  }
}

/** Why a request failed, in words a player can use. */
const reason = (error, name) => error.name === 'TimeoutError' ? `${name} did not answer` : /^net::/.test(error.message) ? 'no connection' : error.message;

/** The signed release note's fields, or null for anything unsigned or malformed. */
export function readSignedFeed(text, publicKeys = RELEASE_PUBLIC_KEYS) {
  try {
    if (typeof text !== 'string' || text.length > MAX_FEED_BYTES) return null;
    const envelope = JSON.parse(text);
    if (typeof envelope?.manifest !== 'string' || typeof envelope.signature !== 'string') return null;
    const signature = Buffer.from(envelope.signature, 'base64');
    const signed = Buffer.from(envelope.manifest, 'utf8');
    if (signature.length !== 64 || ![publicKeys].flat().some((key) => verify(null, signed, createPublicKey(key), signature))) return null;
    const m = JSON.parse(envelope.manifest);
    if (m?.schema !== 1 || m.product !== 'bunnyhop-client' || compareVersions(m.version, '0.0.0') === null || !isReleasePage(m.page)) return null;
    return {
      version: m.version,
      page: m.page,
      notes: typeof m.notes === 'string' ? m.notes.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').slice(0, 500) : '',
      files: Array.isArray(m.files) ? m.files.slice(0, 50).map((file) => ({ name: String(file?.name), platform: String(file?.platform), arch: String(file?.arch), size: file?.size, sha256: String(file?.sha256) })) : [],
    };
  } catch {
    return null;
  }
}

/** The note of the latest release: { state: 'available', envelope, ...fields }, 'current' or 'error'. `envelope` is the signed text, checked again before anything runs. */
export async function checkForUpdate({ fetch, currentVersion, publicKeys = RELEASE_PUBLIC_KEYS, url = UPDATE_FEED_URL, timeoutMs = 15_000 }) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), cache: 'no-store', credentials: 'omit' });
    if (response.status === 404) return { state: 'current' };
    if (!response.ok) return { state: 'error', message: `GitHub answered with an error (${response.status})` };
    const length = Number(response.headers.get('content-length'));
    if (length > MAX_FEED_BYTES) return { state: 'error', message: 'the release note is not valid' };
    const envelope = await response.text();
    const feed = readSignedFeed(envelope, publicKeys);
    if (!feed) return { state: 'error', message: 'the release note is not signed by us' };
    return compareVersions(feed.version, currentVersion) > 0 ? { state: 'available', envelope, ...feed } : { state: 'current' };
  } catch (error) {
    return { state: 'error', message: reason(error, 'GitHub') };
  }
}

/* The site's switch: { version, paused, rollout }. Only the version it names
   may be installed, only while it isn't paused, and by itself only on
   `rollout` percent of computers. It is not signed, because it can only hold
   an update back: what gets installed is still what the note says. */
export function readHold(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (raw.version !== null && !VERSION.test(String(raw.version))) return null;
  if (typeof raw.paused !== 'boolean' || !Number.isInteger(raw.rollout) || raw.rollout < 0 || raw.rollout > 100) return null;
  return { version: raw.version, paused: raw.paused, rollout: raw.rollout };
}

/** The switch as it is now, or null when the site can't say. Null holds updates back. */
export async function fetchHold({ fetch, url = UPDATE_HOLD_URL, timeoutMs = 10_000 }) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), cache: 'no-store', credentials: 'omit' });
    return response.ok ? readHold(JSON.parse((await response.text()).slice(0, 4096))) : null;
  } catch {
    return null;
  }
}

/** Whether the switch lets `version` be installed. */
export const holdAllows = (hold, version) => Boolean(hold) && !hold.paused && hold.version === version;
