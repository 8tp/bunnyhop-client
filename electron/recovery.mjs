/* Getting back into the game after the page crashed, hung, or got no GPU. */

/* The page is opened again where it was. Crashing there twice within a minute
   goes to the home page instead, so a map that takes the page down can't hold
   the player in a loop. */
const LOOP_MS = 60_000;

export class CrashRecovery {
  #at = -Infinity;

  /** The dialog for a crashed page and the address Reload opens; null when there is nothing to say (the page ended normally). */
  crashed({ reason, url, home, now = Date.now() }) {
    if (reason === 'clean-exit') return null;
    const again = now - this.#at < LOOP_MS;
    this.#at = now;
    return {
      target: again || !url ? home : url,
      prompt: {
        type: 'error',
        message: 'The game stopped unexpectedly.',
        detail: reason === 'oom' || reason === 'memory-eviction'
          ? 'It ran out of memory. Closing other programs helps.'
          : again ? 'It stopped twice in a minute, so Reload goes to the home page.' : '',
        buttons: ['Reload game', 'Close'],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
      },
    };
  }
}

export const HANG_PROMPT = Object.freeze({
  type: 'warning',
  message: 'The game isn’t responding.',
  detail: 'It may come back by itself. Reloading ends the run you’re on.',
  buttons: Object.freeze(['Wait', 'Reload game']),
  defaultId: 0,
  cancelId: 0,
  noLink: true,
});

const BACKEND_NAMES = Object.freeze({ d3d11: 'Direct3D 11', vulkan: 'Vulkan', opengl: 'OpenGL' });

/**
 * A GPU backend picked in F10 that this computer can't run leaves the game
 * without WebGL, and so without a picture. The question to ask, or null when
 * the backend is Automatic or WebGL is there.
 */
export function backendPrompt({ gpuBackend, webgl }) {
  const name = BACKEND_NAMES[gpuBackend];
  if (!name || !/^(disabled|unavailable)/.test(String(webgl))) return null;
  return {
    type: 'warning',
    message: `${name} doesn’t work on this computer.`,
    detail: 'The game can’t draw with it. Automatic picks a GPU backend that works.',
    buttons: ['Restart with Automatic', 'Keep it'],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  };
}
