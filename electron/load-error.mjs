/* What the game window shows when bunnyhop.lol can't be opened, and when it
   tries again. The page is the client's own: no script, nothing from the
   network, and the only link goes back to the address that failed, so a map
   or a server link isn't lost. main.mjs asks the site itself every few
   seconds and opens the game as soon as it answers. */

/* A first load with nothing on screen after this long says so. Chromium
   itself gives up on a connection that never answers after minutes. */
export const SLOW_LOAD_MS = 10_000;

const escape = (value) => String(value).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const TEXT = {
  offline: () => ['Can’t reach bunnyhop.lol', 'Check your connection. The game opens by itself once it’s back.'],
  slow: () => ['Still connecting', 'bunnyhop.lol hasn’t answered yet. The game opens by itself once it does.'],
  server: ({ status }) => ['bunnyhop.lol has a problem', `The site answered with an error (${Number(status) || 500}). The game opens by itself once it’s back.`],
};

/** The page as a data: URL. kind: 'offline', 'slow' or 'server' (with its HTTP status). */
export function loadErrorUrl({ kind = 'offline', status = 0, target }) {
  const [title, text] = (TEXT[kind] ?? TEXT.offline)({ status });
  return `data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html><meta charset=utf-8><title>Bunnyhop</title><meta http-equiv=Content-Security-Policy content="default-src 'none'; style-src 'unsafe-inline'"><style>body{background:#101318;color:#e6e9ef;font:18px system-ui;padding:12vh 12vw}a{color:#ffb43a}</style><h1>${escape(title)}</h1><p>${escape(text)}</p><p><a href="${escape(target)}">Try again now</a></p><p>F10 opens the client’s settings.</p>`)}`;
}

/** 2 s, then longer, at most 20 s between tries. */
export function retryDelay(attempt) {
  return Math.min(20_000, 2_000 * 1.5 ** Math.max(0, attempt));
}

/**
 * Asks the site until it answers, then calls onReady once. probe() resolves
 * true when the site is up. stop() ends it; start() again begins from the
 * shortest wait.
 */
export class SiteRetry {
  constructor({ probe, onReady, schedule = setTimeout, cancel = clearTimeout }) {
    Object.assign(this, { probe, onReady, schedule, cancel, timer: null, run: 0 });
  }

  start() {
    this.stop();
    this.#next(this.run, 0);
  }

  stop() {
    this.run++;
    if (this.timer !== null) this.cancel(this.timer);
    this.timer = null;
  }

  #next(run, attempt) {
    this.timer = this.schedule(async () => {
      this.timer = null;
      let up = false;
      try { up = await this.probe(); } catch { /* Still down. */ }
      if (run !== this.run) return;
      if (!up) return this.#next(run, attempt + 1);
      this.stop();
      this.onReady();
    }, retryDelay(attempt));
  }
}
