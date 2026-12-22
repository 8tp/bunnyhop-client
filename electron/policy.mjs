// Trusted origins and optional rendering flags. Client identity is self-reported.
export const GAME_ORIGINS = Object.freeze(['https://bunnyhop.lol', 'https://www.bunnyhop.lol']);
export const CLIENT_NAME = 'bunnyhop-client';
export const CLIENT_HEADER = 'X-Bunnyhop-Client';
export const AUTH_NAV_ORIGINS = Object.freeze(['https://discord.com']);
const AUTH_ASSET_HOSTS = ['discord.com', '*.discord.com', '*.discordapp.com', '*.hcaptcha.com', 'hcaptcha.com', 'challenges.cloudflare.com'];

export function hostMatches(host, pattern) {
  return pattern.startsWith('*.') ? host.endsWith(pattern.slice(1)) : host === pattern;
}

const parse = (value) => {
  try { return new URL(value); } catch { return null; }
};

export function isGameUrl(value) {
  const u = parse(value);
  return Boolean(u && !u.username && !u.password && GAME_ORIGINS.includes(u.origin));
}

export function isAllowedNavigation(value) {
  const u = parse(value);
  return Boolean(u && !u.username && !u.password && u.protocol === 'https:' && (isGameUrl(value) || AUTH_NAV_ORIGINS.includes(u.origin)));
}

/** A page of the site with nothing being played on it: maps, rooms and replays are all in the address's ?. */
export function isMenuUrl(value) {
  const u = parse(value);
  return isGameUrl(value) && [...u.searchParams.keys()].every((key) => key === 'client');
}

/** Discord's pages, in the game window only to sign in. */
export function isSignInUrl(value) {
  const u = parse(value);
  return Boolean(u && !u.username && !u.password && AUTH_NAV_ORIGINS.includes(u.origin));
}

/** A link that asks for a new tab: 'window' for the game's own pages, 'external' (the player's browser) for any other web page, or null. */
export function newWindowTarget(url, openerUrl) {
  if (isGameUrl(url) && isGameUrl(openerUrl)) return 'window';
  return isSafeExternal(url) && !isGameUrl(url) ? 'external' : null;
}

/* The site's addresses that start the game (its ui/nav.ts). Not here: pages to read, the avatar maker, replays. */
const GAME_PAGE = /^\/(?:(?:maps|u|g|daily|recap)(?:\/[^/]+)?|ranks|stats|servers|gauntlets)?\/?$/;

/**
 * What a window opened beside the game does with a link in it: 'game' for one that starts the game, which the game
 * window opens instead; 'focus' for the bare home page, where the game window as it is will do; null to follow it.
 */
export function childLink(url) {
  const u = parse(url);
  if (!isGameUrl(url) || !GAME_PAGE.test(u.pathname) || u.searchParams.has('replay')) return null;
  return u.pathname === '/' && isMenuUrl(url) ? 'focus' : 'game';
}

/**
 * What a key press does while the game window shows a sign-in page: 'back'
 * (Alt+Left), 'ask' (Escape, which Discord's own dialogs use too), 'settings',
 * 'fullscreen', or null for a key that is the page's.
 */
export function signInKey({ type, key, alt, control, meta, shift, isAutoRepeat } = {}) {
  if (type !== 'keyDown' || isAutoRepeat || control || meta || shift) return null;
  if (alt) return key === 'ArrowLeft' ? 'back' : null;
  return { Escape: 'ask', F10: 'settings', F11: 'fullscreen' }[key] ?? null;
}

export function isAllowedSubframe(value) {
  const u = parse(value);
  return Boolean(u && u.protocol === 'https:' && (isGameUrl(value) || AUTH_ASSET_HOSTS.some((p) => hostMatches(u.hostname, p))));
}

export function isSafeExternal(value) {
  const u = parse(value);
  return Boolean(u && u.protocol === 'https:' && !u.username && !u.password);
}

export function gameUrl({ url = 'https://bunnyhop.lol/', client = null } = {}) {
  if (!isGameUrl(url)) throw new Error('Untrusted game URL');
  const u = new URL(url);
  if (client) u.searchParams.set('client', String(client).slice(0, 32));
  return u.toString();
}

/* Chromium switches for a launch. The game paces its own frames: Settings →
   Graphics → Exceed monitor FPS and the low-latency canvas draw past the
   refresh rate with GPU back-pressure (frame-loop.ts in the game). `uncap`
   lifts the limit for the whole browser instead, page, HUD and compositor
   included, with nothing holding frames back, so it stays an experiment and
   no profile turns it on. */
export function buildFlags({ uncap = false, preferDiscreteGpu = false, gpuBackend = 'auto', pinDeviceScale = false } = {}, platform = process.platform) {
  const flags = [];
  if (uncap) flags.push('--disable-frame-rate-limit', '--disable-gpu-vsync');
  // Laptops with two GPUs otherwise may run the game on the integrated one.
  if (preferDiscreteGpu) flags.push('--force_high_performance_gpu');
  const backend = { d3d11: 'd3d11', vulkan: 'vulkan', opengl: 'gl' }[gpuBackend];
  // One the system doesn't have would leave the game without WebGL.
  const missing = gpuBackend === 'd3d11' && platform !== 'win32';
  if (backend && !missing) flags.push(`--use-angle=${backend}`);
  if (pinDeviceScale) flags.push('--force-device-scale-factor=1');
  return flags;
}
