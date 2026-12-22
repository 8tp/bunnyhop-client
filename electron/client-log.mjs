import { appendFileSync, mkdirSync, readFileSync, renameSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { format } from 'node:util';

/* What went wrong in the client, on disk. A packaged Windows app has no
   console, so without this a crash, a failed load or a refused setting left
   nothing to send with a bug report. The file stays on this computer; the
   support report (F10) carries the end of it. */

const MAX_BYTES = 256 * 1024;

/** One line, without line breaks, the home folder (it holds the account name) or anything after ? or # in an address. */
export function cleanLogText(value, home = os.homedir()) {
  let text = String(value).replace(/((?:https?|bunnyhop|discord-\d+):\/\/[^\s?#'"]*)[?#][^\s'"]*/g, '$1');
  text = text.replace(/data:[^\s'"]{40,}/g, 'data:…');
  if (home && home.length > 3) for (const form of new Set([home, home.replaceAll('\\', '/'), home.replaceAll('\\', '\\\\')])) text = text.replaceAll(form, '~');
  return text.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 500);
}

export class ClientLog {
  #last = '';
  #repeats = 0;

  constructor(file, { maxBytes = MAX_BYTES, now = () => new Date() } = {}) {
    Object.assign(this, { file, maxBytes, now });
  }

  /** Never throws: a full disk or a read-only folder must not stop the game. The same line again only counts. */
  write(...args) {
    const text = cleanLogText(format(...args));
    if (!text) return;
    if (text === this.#last) { this.#repeats++; return; }
    const repeats = this.#repeats;
    this.#last = text;
    this.#repeats = 0;
    this.#append(`${repeats ? `  (${repeats} more times)\n` : ''}${this.now().toISOString()} ${text}\n`);
  }

  #append(lines) {
    try {
      mkdirSync(path.dirname(this.file), { recursive: true });
      let size = 0;
      try { size = statSync(this.file).size; } catch { /* The first line. */ }
      if (size + lines.length > this.maxBytes) renameSync(this.file, `${this.file}.old`);
      appendFileSync(this.file, lines, { mode: 0o600 });
    } catch { /* Nowhere to write it. */ }
  }

  /** The newest lines, oldest first. */
  tail(count = 200) {
    let text = '';
    for (const file of [`${this.file}.old`, this.file]) try { text += readFileSync(file, 'utf8'); } catch { /* None yet. */ }
    return text.split('\n').filter(Boolean).slice(-count);
  }
}
