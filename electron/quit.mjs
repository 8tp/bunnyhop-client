/* Quitting without cutting off what the game sends on its way out.

   Closing the game window unloads the page, and the page's pagehide work
   sends beacons then (presence leave, play time). Those requests leave from
   this process's network service, which the app takes down as it quits, so
   quitting at the moment the last window closes drops them. The writes the
   game makes to its own origins are counted here (webRequest), and the quit
   waits until none is in flight: at least MIN_MS, so a beacon sent during
   unload has been seen, and at most MAX_MS. Reads (GET, HEAD) are not
   waited for. */

export const QUIT_WAIT = Object.freeze({ MIN_MS: 150, MAX_MS: 1000, POLL_MS: 25 });

export class WriteTracker {
  #ids = new Set();

  /** A request to a game origin is about to go out (onBeforeSendHeaders). */
  start(details) {
    if (details && details.method !== 'GET' && details.method !== 'HEAD') this.#ids.add(details.id);
  }

  /** It finished or failed (onCompleted, onErrorOccurred). */
  end(details) {
    if (details) this.#ids.delete(details.id);
  }

  get pending() {
    return this.#ids.size;
  }
}

/** Resolves once nothing has been in flight since MIN_MS, or at MAX_MS. */
export async function settleWrites(tracker, { min = QUIT_WAIT.MIN_MS, max = QUIT_WAIT.MAX_MS, poll = QUIT_WAIT.POLL_MS, now = Date.now, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) } = {}) {
  const start = now();
  for (;;) {
    const waited = now() - start;
    if (waited >= max || (waited >= min && tracker.pending === 0)) return { waited, pending: tracker.pending };
    await sleep(poll);
  }
}
