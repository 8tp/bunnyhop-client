import { randomUUID, webcrypto } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, stat, statfs, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const MAX_CACHE_FILE = 512 * 1024 * 1024;
const RESERVE = 512 * 1024 * 1024;
/* About a thousand ordinary maps. Without a limit every map ever opened stayed. */
export const MAX_CACHE_TOTAL = 10 * 1024 ** 3;
const validHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
/* Web Crypto hashes on libuv's thread pool; only copying the bytes happens
   here. The main process routes input to the game, and hashing a large map on
   its thread stalled it about four times longer (83 ms against 21 ms for
   256 MiB). */
const digest = async bytes => Buffer.from(await webcrypto.subtle.digest('SHA-256', bytes)).toString('hex');

/** Persistent, content-addressed bytes only. No URLs, accounts, or manifests. */
export class ContentCache {
  constructor(root, { maxTotal = MAX_CACHE_TOTAL } = {}) { this.root = root; this.maxTotal = maxTotal; }
  file(hash) { return path.join(this.root, hash.slice(0, 2), hash); }
  async get(hash) {
    if (!validHash(hash)) return null;
    const file = this.file(hash);
    try {
      const info = await stat(file);
      if (!info.isFile() || info.size > MAX_CACHE_FILE) return null;
      const bytes = await readFile(file);
      if (await digest(bytes) === hash) {
        // The time of last use, for trim().
        await utimes(file, new Date(), new Date()).catch(() => {});
        return bytes;
      }
      await rm(file, { force: true });
    } catch { /* Missing, unreadable, or corrupt entries are ordinary misses. */ }
    return null;
  }
  async put(hash, bytes) {
    if (!validHash(hash) || !(bytes instanceof Uint8Array) || !bytes.byteLength || bytes.byteLength > MAX_CACHE_FILE) return false;
    if (await digest(bytes) !== hash) return false;
    const file = this.file(hash);
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      await mkdir(path.dirname(file), { recursive: true });
      const space = await statfs(this.root);
      if (space.bavail * space.bsize < bytes.byteLength + RESERVE) return false;
      await writeFile(temporary, bytes, { flag: 'wx', mode: 0o600 });
      await rename(temporary, file);
      await this.trim(hash);
      return true;
    } catch { return false; }
    finally { await rm(temporary, { force: true }).catch(() => {}); }
  }

  /** Every stored file with its size and time of last use. Only names this cache writes, so nothing else is ever deleted. */
  async entries() {
    const found = [];
    for (const folder of await readdir(this.root).catch(() => [])) {
      if (!/^[a-f0-9]{2}$/.test(folder)) continue;
      for (const name of await readdir(path.join(this.root, folder)).catch(() => [])) {
        if (!/^[a-f0-9]{64}(\.[\w-]+\.tmp)?$/.test(name)) continue;
        const file = path.join(this.root, folder, name);
        const info = await stat(file).catch(() => null);
        if (info?.isFile()) found.push({ name, file, size: info.size, usedAt: info.mtimeMs });
      }
    }
    return found;
  }
  /** Bytes on disk. */
  async size() { return (await this.entries()).reduce((total, entry) => total + entry.size, 0); }
  /** Deletes the files unused for longest until the rest fits, never the one just saved. */
  async trim(keep = null) {
    const entries = await this.entries();
    let total = entries.reduce((sum, entry) => sum + entry.size, 0);
    if (total <= this.maxTotal) return;
    entries.sort((a, b) => a.usedAt - b.usedAt);
    for (const entry of entries) {
      if (total <= this.maxTotal) return;
      if (entry.name === keep) continue;
      await rm(entry.file, { force: true }).catch(() => {});
      total -= entry.size;
    }
  }
  async clear() {
    for (const entry of await this.entries()) await rm(entry.file, { force: true }).catch(() => {});
  }
}
