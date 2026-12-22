/* The client updating itself.

   check() reads the signed release note and the site's switch
   (update-check.mjs). The file is fetched only while the player is in the
   menus (setQuiet), slowly, and picks up where it stopped. It is kept only if
   its size and SHA-256 are the signed ones. install() runs as the app quits:
   it asks the site's switch again, reads the signature and the whole file
   again, and only then hands over to the system's own step for this kind of
   copy (install-update.mjs).

   Nothing in here opens a window, takes focus or ends the app. Every refusal
   leaves the installed version alone, and the player keeps the Download
   button. */
import { createHash, randomInt, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { chmod, lstat, mkdir, open, readdir, readFile, rename, rm, statfs, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { checkForUpdate, compareVersions, fetchHold, holdAllows, installerUrl, isReleasePage, readSignedFeed, RELEASE_PUBLIC_KEYS, updateFile, UPDATE_FEED_URL, UPDATE_HOLD_URL } from './update-check.mjs';

/* 4 MB/s: about half a minute for a release, and room left on most lines. */
export const DOWNLOAD_BYTES_PER_SECOND = 4 * 1024 * 1024;
/* The new version unpacked, beside the old one. */
export const FREE_SPACE = 1024 ** 3;
/* An installer that didn't leave the new version behind twice won't the third time. */
export const MAX_ATTEMPTS = 2;
/* How long a started installer is given before a start stops waiting for it. */
const INSTALL_WINDOW = 3 * 60 * 1000;
const STALLED = 60_000;
const NOT_SIGNED = 'the download is not the signed file; deleted';

/** SHA-256 of a file, read in pieces. */
export async function fileHash(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file, { highWaterMark: 1024 * 1024 })) hash.update(chunk);
  return hash.digest('hex');
}

/** Whether `file` is an ordinary file with exactly the signed size and hash. */
export async function matches(file, { size, sha256 }) {
  try {
    const info = await lstat(file);
    return info.isFile() && info.size === size && await fileHash(file) === sha256;
  } catch {
    return false;
  }
}

/** Makes `folder` one that only this user can write, or throws. Windows gives the user's own data folder such rights already. */
export async function privateFolder(folder, uid = process.getuid?.()) {
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const info = await lstat(folder);
  if (!info.isDirectory()) throw new Error('the update folder is not a folder');
  if (uid === undefined) return;
  if (info.uid !== uid) throw new Error('the update folder belongs to someone else');
  if (info.mode & 0o077) await chmod(folder, 0o700);
}

export class Updater {
  #root; #version; #kind; #self; #fetch; #log; #onStatus; #install; #now; #space; #sleep; #speed; #alive; #mark;
  #keys; #feedUrl; #holdUrl; #base;
  #state = { bucketId: '', attempts: {}, ready: null, installing: null };
  #update = null;
  #status = { state: 'idle' };
  #quiet = false;
  #wanted = false;
  #checking = null;
  #downloading = null;
  #abort = null;
  #installing = false;
  /* The player asked for this download, whatever the automatic switch says. */
  #asked = false;
  /* The version whose file was not the signed one: fetched again only when the player asks, or at the next start. */
  #refused = null;

  /**
   * root: the folder downloads go to. kind: packageKind(). self: whether install() works for it; without it a
   * download is only saved for the player to open. install(file, { restart }) and mark(file): install-update.mjs.
   */
  constructor({ root, version, kind, self, install, fetch, log = () => {}, onStatus = () => {}, publicKeys = RELEASE_PUBLIC_KEYS, feedUrl = UPDATE_FEED_URL, holdUrl = UPDATE_HOLD_URL, downloadBase = undefined, now = Date.now, space = null, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)), speed = DOWNLOAD_BYTES_PER_SECOND, alive = null, mark = async () => {} }) {
    this.#root = root; this.#version = version; this.#kind = kind; this.#self = self; this.#install = install;
    this.#fetch = fetch; this.#log = log; this.#onStatus = onStatus; this.#keys = publicKeys;
    this.#feedUrl = feedUrl; this.#holdUrl = holdUrl; this.#base = downloadBase; this.#now = now; this.#sleep = sleep; this.#speed = speed; this.#mark = mark;
    this.#space = space ?? (async (folder) => { const s = await statfs(folder); return s.bavail * s.bsize; });
    this.#alive = alive ?? ((pid) => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } });
  }

  /** What F10 and the home page show. */
  get status() { return { ...this.#status, self: this.#self }; }
  get #stateFile() { return path.join(this.#root, 'state.json'); }

  #set(state, fields = {}) {
    this.#status = { state, ...fields };
    this.#onStatus(this.status);
  }

  async #save() {
    const temporary = `${this.#stateFile}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, JSON.stringify(this.#state), { mode: 0o600, flag: 'wx' });
      await rename(temporary, this.#stateFile);
    } finally {
      await rm(temporary, { force: true }).catch(() => {});
    }
  }

  /**
   * Reads what the last session left. { installing: true }: an installer it started is still at work, and this copy
   * has to get out of its way. Files that are no use any more are deleted.
   */
  async start() {
    try {
      await privateFolder(this.#root);
    } catch (error) {
      this.#log('update folder unavailable', error.message);
      this.#self = false;
      return { installing: false };
    }
    try {
      const raw = JSON.parse(await readFile(this.#stateFile, 'utf8'));
      if (typeof raw.bucketId === 'string') this.#state.bucketId = raw.bucketId.slice(0, 64);
      if (raw.attempts && typeof raw.attempts === 'object') for (const [v, n] of Object.entries(raw.attempts).slice(0, 20)) if (compareVersions(v, this.#version) > 0 && Number.isInteger(n)) this.#state.attempts[v] = n;
      if (typeof raw.ready === 'string') this.#state.ready = raw.ready;
      if (raw.installing && typeof raw.installing === 'object') this.#state.installing = raw.installing;
    } catch { /* The first start, or a damaged file: begin again. */ }
    const { installing } = this.#state;
    if (installing) {
      const age = this.#now() - installing.at;
      if (compareVersions(installing.version, this.#version) > 0) {
        if (Number.isInteger(installing.pid) && age >= 0 && age < INSTALL_WINDOW && this.#alive(installing.pid)) return { installing: true, version: installing.version };
        this.#log('the update did not take', installing.version);
      } else {
        this.#log('updated to', this.#version);
      }
      this.#state.installing = null;
    }
    let ready = await this.#readReady();
    if (ready && this.#gaveUp(ready.version)) ready = null;
    if (!ready) this.#state.ready = null;
    await this.#sweep(ready?.file.name);
    if (!this.#state.bucketId) this.#state.bucketId = randomUUID();
    await this.#save().catch((error) => this.#log('update state not saved', error.message));
    if (ready) {
      this.#update = ready;
      this.#showReady(ready);
    }
    return { installing: false };
  }

  /** The finished download, from the signed note kept with it. Never from the state file's own word. */
  async #readReady() {
    if (!this.#state.ready) return null;
    const feed = readSignedFeed(this.#state.ready, this.#keys);
    if (!feed || !(compareVersions(feed.version, this.#version) > 0)) return null;
    const file = updateFile(feed, this.#kind);
    if (!file) return null;
    try {
      const info = await lstat(path.join(this.#root, file.name));
      return info.isFile() && info.size === file.size ? { ...feed, envelope: this.#state.ready, file } : null;
    } catch {
      return null;
    }
  }

  /** Deletes every download but `keep` and an unfinished one. Only names a release or this file writes. */
  async #sweep(keep, partFor) {
    for (const name of await readdir(this.#root).catch(() => [])) {
      if (!/^Bunnyhop-\d[\w.-]*$|^state\.json\.[\w-]+\.tmp$/.test(name)) continue;
      if (name === keep || (partFor ? name === `${partFor}.part` : name.endsWith('.part'))) continue;
      await rm(path.join(this.#root, name), { force: true }).catch(() => {});
    }
  }

  #gaveUp(version) { return (this.#state.attempts[version] ?? 0) >= MAX_ATTEMPTS; }

  #showReady({ version, notes }) {
    this.#set(this.#self ? 'ready' : 'saved', { version, notes });
  }

  /**
   * Looks for a newer version. auto: also fetch it, if this computer is in the rollout. manual: the player pressed
   * Check for updates, which skips the rollout but not a pause.
   */
  check({ auto = true, manual = false } = {}) {
    if (this.#checking) return this.#checking;
    this.#checking = this.#check({ auto, manual }).catch((error) => this.#set('error', { message: error.message })).then(() => { this.#checking = null; return this.status; });
    return this.#checking;
  }

  async #check({ auto, manual }) {
    const before = this.#status;
    if (manual) this.#set('checking');
    const found = await checkForUpdate({ fetch: this.#fetch, currentVersion: this.#version, publicKeys: this.#keys, url: this.#feedUrl });
    if (found.state === 'error') {
      this.#log('update check failed', found.message);
      if (!manual && before.state !== 'idle' && before.state !== 'error') return this.#set(before.state, before);
      return this.#set('error', { message: found.message });
    }
    if (found.state === 'current') {
      this.#stop();
      this.#update = null;
      return this.#set('current', { version: this.#version });
    }
    const hold = await fetchHold({ fetch: this.#fetch, url: this.#holdUrl });
    const { version, notes } = found;
    if (!hold) {
      this.#log('update switch did not answer');
      if (!manual && before.state === 'ready') return this.#showReady(before);
      return this.#set('error', { message: 'bunnyhop.lol did not answer', version });
    }
    if (!holdAllows(hold, version)) {
      this.#stop();
      return this.#set('held', { version, notes });
    }
    if (this.#update?.version === version && this.#state.ready && await this.#readReady()) return this.#showReady(this.#update);
    if (this.#update?.version !== version) this.#stop();
    const file = updateFile(found, this.#kind);
    this.#update = { ...found, file };
    if (!file || this.#gaveUp(version)) return this.#set('available', { version, notes, failed: true });
    if (manual) this.#refused = null;
    if (this.#refused === version) return this.#set('error', { message: NOT_SIGNED, version, notes, refused: true });
    if (this.#downloading && this.#wanted) return this.#set('downloading', { version, notes, percent: before.percent ?? 0 });
    if (this.#wanted) return this.#pump();
    if (this.#self && manual) return this.download({ asked: true });
    if (this.#self && auto && this.#bucket(version) < hold.rollout) return this.download();
    this.#set(this.#self && auto ? 'later' : 'available', { version, notes });
  }

  /** 0 to 99, different for each version, so the same computers aren't always first. Never leaves this computer. */
  #bucket(version) {
    if (!this.#state.bucketId) return randomInt(100);
    return createHash('sha256').update(`${this.#state.bucketId} ${version}`).digest().readUInt32BE(0) % 100;
  }

  /** The player is in the menus or the window is away (true), or in a map (false): downloads stop at once. */
  setQuiet(quiet) {
    if (this.#quiet === quiet) return;
    this.#quiet = quiet;
    if (!quiet) this.#abort?.abort();
    this.#pump();
  }

  /** Fetches the update that was found, now or once it is quiet. asked: the player pressed a button for it. */
  download({ asked = false } = {}) {
    if (!this.#update?.file || this.#status.state === 'ready' || this.#status.state === 'saved') return;
    if (asked) this.#asked = true;
    this.#wanted = true;
    this.#pump();
  }

  /** The switch in F10 changed: on goes and gets what was found, off stops a download nobody asked for. */
  setAuto(on) {
    const { state, version, notes, failed } = this.#status;
    if (on && state === 'available' && !failed) this.check();
    if (on || this.#asked || (state !== 'waiting' && state !== 'downloading')) return;
    this.#stop();
    this.#set('available', { version, notes });
  }

  #stop() {
    this.#wanted = false;
    this.#abort?.abort();
  }

  #pump() {
    if (!this.#wanted || this.#installing) return;
    const { version, notes } = this.#update;
    if (!this.#quiet) return this.#set('waiting', { version, notes });
    if (this.#downloading) return;
    this.#downloading = this.#download(this.#update).catch((error) => {
      if (error.name === 'AbortError') return;
      this.#log('update download failed', error.message);
      this.#wanted = false;
      this.#set('error', { message: /^net::/.test(error.message) ? 'the connection dropped' : error.message, version, notes, refused: this.#refused === version });
    }).then(() => {
      this.#downloading = null;
      // It got quiet again, or another version came, while the old download was stopping.
      if (this.#wanted && this.#quiet) this.#pump();
    });
  }

  /** Resolves when no download is running (tests). */
  async settled() { while (this.#downloading) await this.#downloading; }

  async #download(update) {
    const { version, notes, file } = update;
    const target = path.join(this.#root, file.name);
    const part = `${target}.part`;
    const abort = this.#abort = new AbortController();
    const stopped = () => { if (abort.signal.aborted) throw Object.assign(new Error('stopped'), { name: 'AbortError' }); };
    let shown = -1;
    const progress = (done) => {
      const percent = Math.floor(done / file.size * 100);
      if (percent !== shown) this.#set('downloading', { version, notes, percent: shown = percent });
    };
    await privateFolder(this.#root);
    await this.#sweep(null, file.name);
    let done = 0;
    try {
      const info = await lstat(part);
      if (info.isFile() && info.size <= file.size) done = info.size; else await rm(part, { force: true, recursive: true });
    } catch { /* Nothing yet. */ }
    if (await this.#space(this.#root) < file.size - done + FREE_SPACE) throw new Error('not enough free disk space');
    progress(done);
    if (done < file.size) {
      const url = installerUrl(update, this.#kind, this.#base);
      let timer;
      const alive = () => { clearTimeout(timer); timer = setTimeout(() => abort.abort(new Error('the download stalled')), STALLED); };
      alive();
      let handle;
      try {
        const response = await this.#fetch(url, { signal: abort.signal, cache: 'no-store', credentials: 'omit', headers: done ? { Range: `bytes=${done}-` } : {} });
        if (response.url && new URL(response.url).protocol !== new URL(url).protocol) throw new Error('the download left https');
        if (response.status !== 200 && response.status !== 206) throw new Error(`the download returned ${response.status}`);
        if (response.status === 200 || !String(response.headers.get('content-range')).startsWith(`bytes ${done}-`)) {
          if (response.status === 206) throw new Error('the download returned another part');
          done = 0;
        }
        handle = await open(part, done ? 'a' : 'w', 0o600);
        const began = this.#now(), from = done;
        for await (const chunk of response.body) {
          stopped();
          alive();
          if (done + chunk.length > file.size) { this.#refused = version; throw new Error('the download is larger than the release says'); }
          await handle.writeFile(chunk);
          done += chunk.length;
          progress(done);
          const early = (done - from) / this.#speed * 1000 - (this.#now() - began);
          if (early > 0) await this.#sleep(early);
        }
        stopped();
        await handle.sync();
      } catch (error) {
        if (error.code === 'ENOSPC' || /larger than/.test(error.message)) { await handle?.close().catch(() => {}); handle = null; await rm(part, { force: true }).catch(() => {}); }
        if (error.code === 'ENOSPC') throw new Error('not enough free disk space');
        if (abort.signal.aborted && abort.signal.reason instanceof Error && abort.signal.reason.name !== 'AbortError') throw abort.signal.reason;
        stopped();
        throw error;
      } finally {
        clearTimeout(timer);
        await handle?.close().catch(() => {});
      }
      if (done < file.size) throw new Error('the download was cut off');
    }
    if (!await matches(part, file)) {
      await rm(part, { force: true, recursive: true });
      this.#refused = version;
      throw new Error(NOT_SIGNED);
    }
    stopped();
    await rename(part, target);
    await this.#mark(target).catch((error) => this.#log('update not marked as a download', error.message));
    this.#wanted = false;
    this.#state.ready = update.envelope;
    await this.#save();
    this.#log('update ready', version);
    this.#showReady(update);
  }

  /** The finished download, checked in full now, or null. What fails is deleted. */
  async #verified() {
    const ready = await this.#readReady();
    const file = ready && path.join(this.#root, ready.file.name);
    if (ready && await matches(file, ready.file)) return { ...ready, path: file };
    this.#log('the downloaded update is not the signed file any more; deleted');
    if (this.#update?.file) await rm(path.join(this.#root, this.#update.file.name), { force: true, recursive: true }).catch(() => {});
    this.#state.ready = null;
    await this.#save().catch(() => {});
    this.#set('error', { message: 'the downloaded file changed on disk and was deleted', version: this.#update?.version });
    return null;
  }

  /** For a copy that can't replace itself: the checked file, for the player to open. */
  async savedFile() {
    return !this.#self && this.#state.ready && this.#update ? this.#verified() : null;
  }

  /**
   * The app is on its way out. Installs the finished update if every check passes again. With `auto` off, only one the
   * player asked for. { installed, reopens }: reopens when the installer opens the new version after a `restart`.
   */
  async install({ restart = false, auto = true, asked = false } = {}) {
    const no = { installed: false, reopens: false };
    if (this.#installing || !this.#self || !this.#update || !this.#state.ready || !(auto || asked || this.#asked)) return no;
    this.#installing = true;
    this.#stop();
    try {
      const { version } = this.#update;
      if (this.#gaveUp(version)) return no;
      const hold = await fetchHold({ fetch: this.#fetch, url: this.#holdUrl, timeoutMs: 2_500 });
      if (!holdAllows(hold, version)) {
        this.#log('update not installed:', hold ? 'it is paused' : 'bunnyhop.lol did not answer', version);
        return no;
      }
      const ready = await this.#verified();
      if (!ready || ready.version !== version) return no;
      if (await this.#space(this.#root) < FREE_SPACE) {
        this.#log('update not installed: not enough free disk space');
        return no;
      }
      /* Written first: an installer that takes the app down, or never comes back, still counts. */
      this.#state.attempts[version] = (this.#state.attempts[version] ?? 0) + 1;
      this.#state.installing = { version, at: this.#now(), pid: null };
      await this.#save();
      const result = await this.#install(ready.path, { restart, sha256: ready.file.sha256, size: ready.file.size });
      this.#state.installing.pid = result.pid ?? null;
      await this.#save().catch(() => {});
      this.#log('installing', version);
      return { installed: true, reopens: result.reopens === true };
    } catch (error) {
      this.#log('update not installed:', error.message);
      return no;
    }
  }

  /** The release page or this copy's file on it, for the browser: the way out when the rest fails. Never a file that was refused. */
  browserUrl() {
    if (!this.#update || this.#refused === this.#update.version || !isReleasePage(this.#update.page)) return null;
    return installerUrl(this.#update, this.#kind, this.#base) || this.#update.page;
  }
}
