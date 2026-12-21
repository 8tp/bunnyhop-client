import {
  app,
  BrowserWindow,
  Menu,
  Notification,
  dialog,
  ipcMain,
  net,
  protocol,
  screen,
  session,
  shell,
} from 'electron';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

import {
  CLIENT_HEADER,
  CLIENT_NAME,
  GAME_ORIGINS,
  buildFlags,
  gameUrl,
  isAllowedNavigation,
  isAllowedSubframe,
  isGameUrl,
  isSafeExternal,
  isSignInUrl,
  newWindowTarget,
  signInKey,
} from './policy.mjs';
import {
  BUNNYHOP_DISCORD_APPLICATION_ID,
  applyPreset,
  defaultSettingsPath,
  loadSettings,
  resolveLaunchSettings,
  sanitizeSettings,
  saveSettings,
} from './settings.mjs';
import { ContentCache } from './content-cache.mjs';
import { coalescedWriter } from './coalesced-writer.mjs';
import { fullscreenSwitchAllowed, settingsAfterWindowClose, settingsAfterFullscreenAction, windowedBounds } from './window-state.mjs';
import { chooseDisplay, collectDiagnostics, publicDisplays } from './diagnostics.mjs';
import { DiscordPresence, PRESENCE_KINDS, PRESENCE_MODES, buildPresenceActivity } from './discord-rpc.mjs';
import { applyWindowsAppIdentity } from './branding.mjs';
import {
  deepLinkFrom,
  deepLinkTarget,
  downloadDecision,
  isArchivableRun,
  permissionCheckAllowed,
  permissionRequestAllowed,
  sanitizeRunSummary,
  settingsAssetName,
  SETTINGS_ASSET_TYPES,
} from './security.mjs';
import { PersonalBestCapture, RunVault } from './run-vault.mjs';
import { BENCHMARK_SECONDS, BenchmarkStore, sanitizeBenchmark } from './benchmark.mjs';
import { applyPriority } from './process-priority.mjs';
import { checkForUpdate, installerUrl, isReleasePage, packageKind } from './update-check.mjs';
import { installSmokeFixture, runSmoke } from './smoke.mjs';
import { allowUnload, settleWrites, WriteTracker } from './quit.mjs';
import { ClientLog } from './client-log.mjs';
import { loadErrorUrl, SiteRetry, SLOW_LOAD_MS } from './load-error.mjs';
import { backendPrompt, CrashRecovery, HANG_PROMPT } from './recovery.mjs';
import { CUSTOM_CSS_STARTER, CustomCssWatcher, customCssName, sanitizeCustomCssPath } from './custom-css.mjs';
import { CustomSkiesWatcher, ensureSkiesFolder } from './custom-skies.mjs';

/* Only release builds (npm run release:build) carry bunnyhopReleaseBuild in
   their packaged package.json. They check for new versions and never run
   the smoke harness, whatever the environment says. */
function isReleaseBuild() {
  try {
    return JSON.parse(readFileSync(path.join(app.getAppPath(), 'package.json'), 'utf8')).bunnyhopReleaseBuild === true;
  } catch {
    return false;
  }
}
const releaseBuild = isReleaseBuild();
const smoke = !releaseBuild && process.env.BUNNYHOP_SMOKE ? process.env.BUNNYHOP_SMOKE : null;
app.setName('Bunnyhop');
app.setPath('userData', smoke && process.env.BUNNYHOP_SETTINGS_FILE ? path.join(path.dirname(process.env.BUNNYHOP_SETTINGS_FILE), 'profile') : path.join(app.getPath('appData'), 'Bunnyhop'));
/* Warnings go to a small file too (client-log.mjs): a packaged Windows app has no console. */
const clientLog = new ClientLog(path.join(app.getPath('userData'), 'logs', 'client.log'));
const warnToConsole = console.warn;
console.warn = (...args) => { warnToConsole(...args); clientLog.write(...args); };
const here = path.dirname(fileURLToPath(import.meta.url));
const settingsRoot = path.join(here, 'settings');
const settingsUrl = 'bunnyhop-settings://app/index.html';
const settingsFile = process.env.BUNNYHOP_SETTINGS_FILE || defaultSettingsPath();
const vaultRoot = path.join(path.dirname(settingsFile), 'vault');
const captureVault = path.join(vaultRoot, 'captures');
const reportVault = path.join(vaultRoot, 'reports');
const runVault = new RunVault(vaultRoot);
const benchmarks = new BenchmarkStore(path.join(vaultRoot, 'benchmarks.json'));
const contentCache = new ContentCache(path.join(app.getPath('userData'), 'content-cache'));
const skiesFolder = path.join(app.getPath('userData'), 'Skies');
/* The web app's page ground (index.html theme-color, --ground in its
   tokens), so a window never flashes a different black before the first
   paint. The settings sheet is drawn on the same ground. */
const GAME_BACKGROUND = '#101318';
const RESTART_KEYS = Object.freeze([
  'windowMode', 'uncap', 'preferDiscreteGpu', 'gpuBackend', 'pinDeviceScale',
  'processPriority', 'preferredDisplay', 'preferHighestRefresh',
]);
const DISCORD_KEYS = Object.freeze(['discordRichPresence', 'privacyMode', 'discordApplicationId', 'discordJoin']);
/* Settings that change only what the activity says: pushed again at once. */
const ACTIVITY_KEYS = Object.freeze(['discordShowMap', 'discordJoinLobbies']);
const UPDATE_CHECK_DELAY = 20_000;
const UPDATE_CHECK_INTERVAL = 6 * 60 * 60 * 1000;

protocol.registerSchemesAsPrivileged([{
  scheme: 'bunnyhop-settings',
  privileges: { standard: true, secure: true },
}]);

function cliOverrides(argv = process.argv.slice(1)) {
  const has = (value) => argv.includes(value);
  let windowMode = null;
  if (has('--windowed')) windowMode = 'windowed';
  else if (has('--kiosk')) windowMode = 'kiosk';
  else if (has('--fullscreen')) windowMode = 'fullscreen';
  return {
    windowMode,
    uncap: has('--no-uncap') ? false : (has('--uncap') ? true : null),
    preferDiscreteGpu: has('--no-discrete-gpu') ? false : (has('--discrete-gpu') ? true : null),
  };
}

const environmentDiscordId = String(process.env.BUNNYHOP_DISCORD_APP_ID || '');
const runtimeDiscordId = /^\d{17,20}$/.test(environmentDiscordId) ? environmentDiscordId : null;
const withRuntimeOverrides = (settings) => runtimeDiscordId
  ? { ...settings, discordApplicationId: runtimeDiscordId }
  : settings;
/* currentSettings is what the settings file holds and the F10 window edits.
   startupSettings is what this launch runs with: the file plus one-off
   command-line overrides, which must never be written back to the file.
   launchSettings is the file as it was at launch, the baseline for
   "relaunch pending". */
let currentSettings = withRuntimeOverrides(loadSettings(settingsFile));
const launchSettings = currentSettings;
let windowPreferenceMode = launchSettings.windowMode;
const startupSettings = resolveLaunchSettings(currentSettings, cliOverrides());

for (const raw of buildFlags(startupSettings)) {
  const match = /^--([^=]+)(?:=(.*))?$/.exec(raw);
  if (!match) continue;
  app.commandLine.appendSwitch(match[1], match[2]);
}

// Smoke runs talk into Chromium's synthetic microphone, never a real one.
if (smoke) app.commandLine.appendSwitch('use-fake-device-for-media-stream');

applyWindowsAppIdentity(app);
app.enableSandbox();
const firstInstance = app.requestSingleInstanceLock();
if (!firstInstance) app.quit();

const version = app.getVersion();
const clientValue = `${CLIENT_NAME}/${version}`.slice(0, 32);
app.userAgentFallback = `${app.userAgentFallback} BunnyhopClient/${version}`;

let gameWindow = null;
let settingsWindow = null;
/* The game's writes in flight (quit.mjs), and a quit already under way. */
const gameWrites = new WriteTracker();
let quitRequested = false;
let quitting = false;
/* The writes have settled and the next will-quit may let the app go. */
let writesSettled = false;
/* F10's Restart: relaunch once the quit actually happens (will-quit). */
let relaunchOnQuit = false;
let discordClient = null;
let discordStatus = { state: 'disabled' };
let presenceTimer = null;
let pendingPresence = { kind: 'menu', startedAt: Math.floor(Date.now() / 1000) };
let lastPresenceAt = 0;
const localStatusWriter = coalescedWriter(raw => { try { writeLocalStatus(raw); } catch(error) {console.warn('[client] local status write failed',error.message);} });
let lastRunArchiveAt = 0;
let pendingDeepLinkTarget = null;
let updateStatus = { state: 'disabled' };
/* The game registers its benchmark (game-preload onBenchmark) on every map
   page; a navigation forgets it. */
let benchmarkReady = false;
let benchmarkRunning = false;
let notifiedUpdate = null;
/* The game asks for custom CSS (game-preload onCustomCss) on every page
   load; a navigation forgets it, and nothing is sent until it asks. */
let customCssReady = false;
const customCss = new CustomCssWatcher({
  onChange: ({ error }) => {
    if (error) console.warn('[client] custom CSS unavailable:', error);
    sendCustomCss();
    settingsWindow?.webContents.send('custom-css:status', customCssStatus());
  },
});
let customSkiesReady = false;
let customSkiesGeneration = 0;
const customSkies = new CustomSkiesWatcher(skiesFolder, {
  onChange: skies => {
    if (customSkiesReady && gameWindow && !gameWindow.isDestroyed() && isGameUrl(gameWindow.webContents.getURL())) {
      gameWindow.webContents.send('client:custom-skies', null, skies);
    }
  },
  onError: error => console.warn('[client] custom skies unavailable:', error.message),
});
const resultCapture = new PersonalBestCapture({
  capture: async () => {
    if (!gameWindow || gameWindow.isDestroyed()) return null;
    return (await gameWindow.capturePage()).toPNG();
  },
  save: (id, png) => runVault.attachScreenshot(id, png),
  onSaved: () => settingsWindow?.webContents.send('vault:changed'),
  onError: (error) => console.warn('[client] PB screenshot failed', error.message),
});

function isSettingsUrl(url) {
  return url === settingsUrl;
}

function requireSettingsSender(event) {
  if (!settingsWindow || event.sender !== settingsWindow.webContents || event.senderFrame !== event.sender.mainFrame || !isSettingsUrl(event.senderFrame?.url || event.sender.getURL())) throw new Error('settings IPC sender refused');
}

/* Only the main game window speaks for the player. A game page opened in a
   child window (a replay, the privacy page) may inherit the preload; its
   presence, stats and run summaries are refused here all the same. */
function requireGameSender(event) {
  if (!gameWindow || gameWindow.isDestroyed() || event.sender !== gameWindow.webContents) {
    throw new Error('game IPC sender refused');
  }
  if (event.senderFrame !== event.sender.mainFrame || !isGameUrl(event.senderFrame?.url || event.sender.getURL())) throw new Error('game IPC sender refused');
}

function publicClientSettings() {
  return Object.freeze({
    profile: currentSettings.profile,
    localRunVault: currentSettings.localRunVault,
    discordRichPresence: currentSettings.discordRichPresence && !currentSettings.privacyMode,
    discordShowMap: currentSettings.discordShowMap && !currentSettings.privacyMode,
    privacyMode: currentSettings.privacyMode,
    /* Chromium's own frame limit is off for this launch (the experimental
       uncap). The game can then gate its requestAnimationFrame loop on the
       GPU, as its own uncapped loop already does. */
    browserUncapped: startupSettings.uncap,
  });
}

function needsRestart(settings = currentSettings) {
  return RESTART_KEYS.some((key) => settings[key] !== launchSettings[key]);
}

function openExternal(url) {
  if (!isSafeExternal(url) || isGameUrl(url)) return;
  shell.openExternal(url).catch((error) => console.warn('[client] external open failed', error.message));
}

/* The settings page only in its own window, and nothing else there. */
function guardNavigation(event, url, contents) {
  const settings = Boolean(settingsWindow) && !settingsWindow.isDestroyed() && contents === settingsWindow.webContents;
  if (settings ? isSettingsUrl(url) : isAllowedNavigation(url)) return;
  event.preventDefault();
  openExternal(url);
  console.warn('[client] blocked navigation to', url);
}

function ensureVaults() {
  for (const directory of [vaultRoot, captureVault, reportVault]) mkdirSync(directory, { recursive: true });
  runVault.ensure();
}

function timestampName(prefix, extension) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  return `${prefix}-${stamp}.${extension}`;
}

function archiveRunSummary(raw) {
  if (!currentSettings.localRunVault) return { saved: false, reason: 'disabled' };
  const now = Date.now();
  if (now - lastRunArchiveAt < 1_000) throw new Error('run archive rate limit');
  lastRunArchiveAt = now;
  const summary = sanitizeRunSummary(raw, { client: clientValue });
  if (!summary.mapId) throw new Error('run summary is missing a map');
  if (!isArchivableRun(summary)) return { saved: false, reason: 'draft' };
  ensureVaults();
  const archived = runVault.archive(summary, { client: clientValue });
  settingsWindow?.webContents.send('vault:changed');
  if (pendingPresence.kind === 'results') schedulePersonalBestCapture(archived);
  return { saved: true, id: archived.id, screenshotPending: resultCapture.pendingId === archived.id };
}

function selectedDisplay() {
  return chooseDisplay(screen.getAllDisplays(), startupSettings, screen.getPrimaryDisplay());
}

/* The client's own page while bunnyhop.lol can't be opened (load-error.mjs).
   Only this exact address may use hotkeys without a game origin: its preload
   still runs with the network down, and other game IPC stays refused. */
let loadErrorPage = null;

function showLoadError(win, details) {
  if (win.isDestroyed()) return;
  loadErrorPage = loadErrorUrl(details);
  win.loadURL(loadErrorPage).catch(() => {});
  siteRetry.target = details.target;
  siteRetry.start();
}

/* A HEAD of the home page, past every cache: any answer but a server error will do. */
const siteRetry = new SiteRetry({
  probe: async () => (await net.fetch(gameUrl(), { method: 'HEAD', cache: 'no-store', signal: AbortSignal.timeout(8_000) })).status < 500,
  onReady: () => {
    if (gameWindow && !gameWindow.isDestroyed() && gameWindow.webContents.getURL() === loadErrorPage) gameWindow.loadURL(siteRetry.target).catch(() => {});
  },
});

function watchGameLoads(win) {
  const { webContents } = win;
  let slow = null;
  const settled = () => { clearTimeout(slow); slow = null; };
  // What the window shows. getURL() answers with the page still being loaded.
  let shown = '';
  webContents.on('did-start-navigation', ({ url, isMainFrame, isSameDocument }) => {
    if (!isMainFrame || isSameDocument || !isGameUrl(url)) return;
    settled();
    siteRetry.stop();
    /* Only with nothing on screen: a page that is up stays up while the next one loads. */
    if (shown && shown !== loadErrorPage) return;
    slow = setTimeout(() => {
      console.warn('[client] the game is slow to answer', url);
      showLoadError(win, { kind: 'slow', target: url });
    }, SLOW_LOAD_MS);
  });
  webContents.on('did-navigate', (_event, url, status) => {
    settled();
    shown = url;
    if (status < 500 || !isGameUrl(url)) return;
    console.warn('[client] the game answered with', status, url);
    showLoadError(win, { kind: 'server', status, target: url });
  });
  webContents.on('did-fail-load', (_event, code, description, url, mainFrame) => {
    if (!mainFrame) return;
    settled();
    // -3 is a load another one replaced.
    if (code === -3 || !isAllowedNavigation(url)) return;
    console.warn('[client] game load failed', code, description);
    showLoadError(win, { kind: 'offline', target: isGameUrl(url) ? url : gameUrl({ client: clientValue }) });
  });
  win.on('closed', () => { settled(); siteRetry.stop(); });
}

/* Signing in with Discord takes the whole window to discord.com, where the game's
   keys are gone: in fullscreen there was no way back and no way out but Alt+F4.
   The keys are read in this process, so only while such a page is up, never in
   the game (installAuxiliaryHotkeys). */
function watchSignIn(win) {
  const { webContents } = win;
  let game = gameUrl({ client: clientValue });
  let asking = false;
  let watching = false;
  const goBack = () => { if (!win.isDestroyed()) win.loadURL(game).catch(() => {}); };
  const onKey = async (event, input) => {
    const action = signInKey(input);
    if (!action) return;
    event.preventDefault();
    if (action === 'settings') return void createSettingsWindow();
    if (action === 'fullscreen') return setGameFullscreen(!win.isFullScreen());
    if (action === 'back') return goBack();
    if (asking) return;
    asking = true;
    const { response } = await dialog.showMessageBox(win, { type: 'question', message: 'Go back to Bunnyhop?', detail: 'You can sign in later.', buttons: ['Go back', 'Stay'], defaultId: 0, cancelId: 1, noLink: true }).catch(() => ({ response: 1 }));
    asking = false;
    if (response === 0) goBack();
  };
  const follow = (url) => {
    if (isGameUrl(url)) game = url;
    const signIn = isSignInUrl(url);
    if (signIn === watching) return;
    watching = signIn;
    if (signIn) webContents.on('before-input-event', onKey); else webContents.off('before-input-event', onKey);
  };
  webContents.on('did-navigate', (_event, url) => follow(url));
  webContents.on('did-navigate-in-page', (_event, url, mainFrame) => { if (mainFrame) follow(url); });
}

/* A page that crashed, hung or got no GPU (recovery.mjs). */
function watchGameHealth(win) {
  const { webContents } = win;
  const recovery = new CrashRecovery();
  const ask = async (prompt, options = {}) => {
    try { return (await dialog.showMessageBox(win, { ...prompt, ...options })).response; } catch { return prompt.cancelId; }
  };
  webContents.on('render-process-gone', async (_event, { reason, exitCode }) => {
    hang?.abort();
    cancelPendingResultCapture();
    queuePresence({ kind: 'menu' });
    const home = gameUrl({ client: clientValue });
    const url = isGameUrl(webContents.getURL()) ? webContents.getURL() : home;
    if (reloading) {
      reloading = false;
      win.loadURL(url).catch(() => {});
      return;
    }
    const crash = recovery.crashed({ reason, url, home });
    if (!crash) return;
    console.warn('[client] game page gone', reason, exitCode, url);
    const response = await ask(crash.prompt);
    if (win.isDestroyed()) return;
    if (response === 0) win.loadURL(crash.target).catch(() => {}); else win.close();
  });

  /* Chromium reports a page that hasn't taken an input event for 30 seconds. */
  let hang = null;
  let reloading = false;
  win.on('unresponsive', async () => {
    if (hang) return;
    hang = new AbortController();
    const { signal } = hang;
    console.warn('[client] game page not responding', webContents.getURL());
    const response = await ask(HANG_PROMPT, { signal });
    hang = null;
    if (response !== 1 || signal.aborted || win.isDestroyed()) return;
    // The page can't be asked to go; its process ends, and render-process-gone opens it again.
    reloading = true;
    webContents.forcefullyCrashRenderer();
  });
  win.on('responsive', () => {
    if (hang) console.warn('[client] game page responding again');
    hang?.abort();
  });

  webContents.once('did-finish-load', async () => {
    const prompt = backendPrompt({ gpuBackend: startupSettings.gpuBackend, webgl: app.getGPUFeatureStatus().webgl });
    if (!prompt) return;
    console.warn('[client] no WebGL with GPU backend', startupSettings.gpuBackend);
    if (await ask(prompt) !== 0) return;
    keepSettings({ ...currentSettings, gpuBackend: 'auto' });
    restartClient();
  });
}

/** Opens the game, on target when a link started the app. */
function createGameWindow(target = undefined) {
  const display = selectedDisplay();
  const windowMode = startupSettings.windowMode;
  const win = new BrowserWindow({
    ...windowedBounds({ windowMode, saved: currentSettings.windowBounds, displays: screen.getAllDisplays(), display }),
    backgroundColor: GAME_BACKGROUND,
    autoHideMenuBar: true,
    fullscreen: windowMode === 'fullscreen',
    kiosk: windowMode === 'kiosk',
    title: 'Bunnyhop',
    show: !smoke,
    webPreferences: {
      preload: path.join(here, 'game-preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      backgroundThrottling: true,
      webviewTag: false,
      spellcheck: false,
      safeDialogs: true,
    },
  });
  gameWindow = win;
  win.on('close', () => rememberWindow(win));
  win.webContents.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) { cancelPendingResultCapture(); queuePresence({kind:'menu'}); setBenchmark(false, false); customCssReady = false; customSkiesReady = false; customSkiesGeneration++; }
  });
  if (smoke) runSmoke({ app, win, mode: smoke, launch: startupSettings, createSettingsWindow, showLoadError: details => showLoadError(win, details) });
  watchGameLoads(win);
  watchGameHealth(win);
  watchSignIn(win);
  win.webContents.on('did-finish-load', raiseProcessPriority);
  /* The game's window is the app: settings and pages opened beside it go with
     it. One left behind kept the app running with no game, and starting
     Bunnyhop again only woke that. */
  win.on('closed', () => {
    if (gameWindow === win) gameWindow = null;
    for (const other of BrowserWindow.getAllWindows()) if (!other.isDestroyed()) other.close();
  });
  win.loadURL(gameUrl({ url: target, client: clientValue })).catch(() => {});
  return win;
}

/* Settings the client saves by itself, as the window closes or changes. A disk
   that takes no writes must not stop that with an error; F10 says so when a
   change there can't be saved. */
function keepSettings(next) {
  try { saveSettings(settingsFile, next); } catch (error) { console.warn('[client] settings not saved', error.message); }
  currentSettings = withRuntimeOverrides(sanitizeSettings(next));
}

/* The window's own place, never the fullscreen one. */
function rememberWindow(win) {
  if (smoke || win.isDestroyed()) return;
  const bounds = win.isFullScreen() ? null : win.getNormalBounds();
  keepSettings(settingsAfterWindowClose(currentSettings, bounds));
}

function setGameFullscreen(fullscreen) {
  if (!gameWindow || gameWindow.isDestroyed() || !fullscreenSwitchAllowed(startupSettings)) return;
  if (fullscreen) rememberWindow(gameWindow);
  if (!smoke) {
    const next = settingsAfterFullscreenAction(currentSettings,{fullscreen,launchMode:windowPreferenceMode,cliMode:cliOverrides().windowMode});
    if (next !== currentSettings) { keepSettings(next); windowPreferenceMode = next.windowMode; }
  }
  gameWindow.setFullScreen(fullscreen);
}

function createSettingsWindow() {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.show();
    settingsWindow.focus();
    return settingsWindow;
  }
  settingsWindow = new BrowserWindow({
    width: 1040,
    height: 860,
    minWidth: 700,
    minHeight: 640,
    /* --ground in electron/settings/settings.css, the game's ground. */
    backgroundColor: GAME_BACKGROUND,
    title: 'Bunnyhop Client Settings',
    autoHideMenuBar: true,
    show: !smoke,
    webPreferences: {
      preload: path.join(here, 'settings-preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      spellcheck: false,
    },
  });
  installAuxiliaryHotkeys(settingsWindow.webContents);
  settingsWindow.on('closed', () => { settingsWindow = null; });
  settingsWindow.loadURL(settingsUrl).catch((error) => {
    console.warn('[client] settings page failed to load', error.message);
  });
  return settingsWindow;
}

/* Auxiliary windows retain their shortcuts in main. Never install this on the
   game: even a fast non-F-key return puts main back on its keyboard input path.
   F11 is the window's own fullscreen (a replay in its own window). */
function installAuxiliaryHotkeys(contents, win = null) {
  contents.on('before-input-event', (event, input) => {
    if (input.key !== 'F9' && input.key !== 'F10' && input.key !== 'F11') return;
    if (input.type !== 'keyDown' || input.isAutoRepeat) return event.preventDefault();
    if (input.key === 'F11' && win && !win.isDestroyed()) win.setFullScreen(!win.isFullScreen());
    if (input.key === 'F10') createSettingsWindow();
    if (input.key === 'F9') {
      if (!gameWindow) return;
      captureGameWindow().catch((error) => console.warn('[client] capture failed', error.message));
    }
    event.preventDefault();
  });
}

app.on('web-contents-created', (_event, contents) => {
  contents.on('will-navigate', (event, url) => guardNavigation(event, url, contents));
  contents.on('will-redirect', (event, url) => guardNavigation(event, url, contents));
  contents.setWindowOpenHandler(({ url }) => {
    /* A game link that asks for a new tab (watch a duel replay, a share
       link, the privacy page) opens in a sandboxed child window, so a live
       game in the main window is never navigated away. Everything else, a
       Discord link included, belongs in the player's own browser. */
    if (newWindowTarget(url, contents.getURL()) === 'window') {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 1280,
          height: 800,
          backgroundColor: GAME_BACKGROUND,
          autoHideMenuBar: true,
          title: 'Bunnyhop',
          webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true },
        },
      };
    }
    openExternal(url);
    return { action: 'deny' };
  });
  /* The page's beforeunload guard (a timed run) held a close, a quit or a
     navigation. Ask (quit.mjs); preventDefault lets the unload go ahead.
     Exit game never asks: the page asked first and dropped its guard. Stay
     cancels everything the unload was part of, a quit and a restart too. A
     game page in its own window asks the same way. */
  contents.on('will-prevent-unload', (event) => {
    const win = BrowserWindow.fromWebContents(contents);
    if (allowUnload({ quitRequested, ask: prompt => dialog.showMessageBoxSync(win, prompt) })) event.preventDefault();
    else relaunchOnQuit = false;
  });
  contents.on('did-create-window', win => installAuxiliaryHotkeys(win.webContents, win));
  contents.on('will-attach-webview', (event) => event.preventDefault());
});

function configureDownloads(ses) {
  ses.on('will-download', (event, item, contents) => {
    const decision = downloadDecision({
      pageUrl: contents?.getURL?.() || '',
      downloadUrl: item.getURL(),
      filename: item.getFilename(),
    });
    if (!decision) {
      event.preventDefault();
      console.warn('[client] blocked download', item.getFilename());
      return;
    }
    /* No save path: Chromium shows the save dialog, so the player chooses
       every file that lands on disk. */
    item.setSaveDialogOptions({
      title: 'Save from Bunnyhop',
      defaultPath: path.join(app.getPath('downloads'), decision.filename),
      filters: [decision.filter],
    });
  });
}

function configureSession(ses) {
  configureDownloads(ses);
  ses.setPermissionRequestHandler((contents, permission, callback, details) => {
    callback(permissionRequestAllowed({
      permission,
      requestingUrl: details?.requestingUrl || details?.securityOrigin || contents?.getURL(),
      pageUrl: contents?.getURL(),
      mediaTypes: details?.mediaTypes,
    }));
  });
  ses.setPermissionCheckHandler((contents, permission, requestingOrigin, details) => permissionCheckAllowed({
    permission,
    requestingOrigin,
    pageUrl: contents?.getURL(),
    mediaType: details?.mediaType,
  }));
  ses.webRequest.onBeforeRequest({ urls: ['*://*/*'] }, (details, callback) => {
    if (settingsAssetName(details.url)) return callback({});
    if (details.url.startsWith('file:')) return callback({ cancel: true });
    if (details.resourceType === 'mainFrame' && !isAllowedNavigation(details.url)) return callback({ cancel: true });
    if (details.resourceType === 'subFrame' && !isAllowedSubframe(details.url)) return callback({ cancel: true });
    callback({});
  });
  const gameUrls = { urls: GAME_ORIGINS.map((origin) => `${origin}/*`) };
  ses.webRequest.onBeforeSendHeaders(gameUrls, (details, callback) => {
    gameWrites.start(details);
    details.requestHeaders[CLIENT_HEADER] = version;
    callback({ requestHeaders: details.requestHeaders });
  });
  ses.webRequest.onCompleted(gameUrls, (details) => gameWrites.end(details));
  ses.webRequest.onErrorOccurred(gameUrls, (details) => gameWrites.end(details));
}

/* Exit game in the game's menus (game-preload quit): the windows close as
   their close buttons would close them, so the page unloads as usual (the
   page has dropped its own leave guard; a leftover one can't hold the quit),
   and window-all-closed quits once what the page sent on its way out has
   gone. */
function requestQuit() {
  if (quitRequested) return;
  quitRequested = true;
  if (settingsWindow && !settingsWindow.isDestroyed()) settingsWindow.close();
  if (gameWindow && !gameWindow.isDestroyed()) gameWindow.close();
  else quitWhenSent();
}

/* app.relaunch() waits for will-quit: Stay on the leave question cancels the quit, and must cancel the restart too. */
function restartClient() {
  relaunchOnQuit = true;
  app.quit();
}

/* The last window closed: quit once the game's writes in flight are done (quit.mjs, a second at most). */
async function quitWhenSent() {
  if (quitting) return;
  quitting = true;
  await settleWrites(gameWrites);
  writesSettled = true;
  app.quit();
}

function configureSettingsProtocol() {
  protocol.handle('bunnyhop-settings', (request) => {
    const name = settingsAssetName(request.url);
    if (!name) return new Response('Not found', { status: 404 });
    try {
      return new Response(readFileSync(path.join(settingsRoot, name)), {
        status: 200,
        headers: {
          'Content-Type': SETTINGS_ASSET_TYPES[name],
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        },
      });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
}

/* The browser, GPU and game renderer processes, each by pid (Windows only).
   Rerun after every game load and GPU restart: a new process starts at
   Normal. */
function raiseProcessPriority() {
  const gamePid = gameWindow && !gameWindow.isDestroyed() ? gameWindow.webContents.getOSProcessId() : 0;
  applyPriority({ priority: startupSettings.processPriority, metrics: app.getAppMetrics(), gamePid });
}

/* A notice, not an installer (update-check.mjs). The setting is read at
   each check, so turning it off in F10 applies at once. */
function configureUpdates() {
  if (!app.isPackaged || !releaseBuild || process.env.BUNNYHOP_DISABLE_UPDATES === '1') return;
  const run = async () => {
    if (!currentSettings.updates) return;
    updateStatus = await checkForUpdate({ fetch: net.fetch, currentVersion: version });
    if (updateStatus.state === 'error') console.warn('[client] update check failed', updateStatus.message);
    settingsWindow?.webContents.send('update:status', updateStatus);
    notifyUpdate();
  };
  setTimeout(run, UPDATE_CHECK_DELAY);
  setInterval(run, UPDATE_CHECK_INTERVAL);
}

function openUpdatePage() {
  if (updateStatus.state !== 'available' || !isReleasePage(updateStatus.page)) return { opened: false };
  /* The file this copy was installed from, so nobody has to pick one of six on the release page. */
  const kind = packageKind({ platform: process.platform, arch: app.runningUnderARM64Translation ? 'arm64' : process.arch, env: process.env, exe: app.getPath('exe'), exists: existsSync });
  shell.openExternal(installerUrl(updateStatus, kind) || updateStatus.page).catch((error) => console.warn('[client] external open failed', error.message));
  return { opened: true };
}

/* Once per version, and never during a run: it waits for the next menu or
   results screen. */
function notifyUpdate() {
  if (updateStatus.state !== 'available' || notifiedUpdate === updateStatus.version || pendingPresence.kind === 'playing') return;
  if (!Notification.isSupported()) return;
  notifiedUpdate = updateStatus.version;
  const notice = new Notification({ title: `Bunnyhop ${updateStatus.version} is available`, body: 'Click to download it. F10 → Client has it too.' });
  notice.on('click', openUpdatePage);
  notice.show();
}

function stopDiscord() {
  clearTimeout(presenceTimer);
  presenceTimer = null;
  const oldClient = discordClient;
  discordClient = null;
  oldClient?.stop();
  discordStatus = { state: 'disabled' };
  settingsWindow?.webContents.send('discord:status', discordStatus);
}

function cancelPendingResultCapture() {
  resultCapture.cancel();
}

function schedulePersonalBestCapture(summary) {
  resultCapture.schedule(summary, {
    enabled: currentSettings.localRunVault && currentSettings.capturePersonalBests,
  });
}

function writeLocalStatus(raw) {
  ensureVaults();
  const activity = buildPresenceActivity(raw, currentSettings);
  const status = {
    version: 1,
    updatedAt: new Date().toISOString(),
    kind: PRESENCE_KINDS.includes(raw?.kind) ? raw.kind : 'menu',
    mode: PRESENCE_MODES.includes(raw?.mode) ? raw.mode : 'solo',
    details: activity.details,
    state: activity.state,
  };
  const target = path.join(vaultRoot, 'status.json');
  const temporary = path.join(vaultRoot, '.status.json.tmp');
  writeFileSync(temporary, `${JSON.stringify(status, null, 2)}\n`, { mode: 0o600 });
  renameSync(temporary, target);
}

async function configureDiscord() {
  stopDiscord();
  // A smoke run never shows up on the developer's own Discord.
  if (smoke || !currentSettings.discordRichPresence || currentSettings.privacyMode) return;
  if (!currentSettings.discordApplicationId) {
    discordStatus = { state: 'missing-application-id' };
    settingsWindow?.webContents.send('discord:status', discordStatus);
    return;
  }
  const client = new DiscordPresence(currentSettings.discordApplicationId, { join: currentSettings.discordJoin });
  discordClient = client;
  client.on('status', (status) => {
    if (discordClient !== client) return;
    discordStatus = status;
    settingsWindow?.webContents.send('discord:status', status);
  });
  client.on('error', (error) => {
    if (discordClient !== client) return;
    discordStatus = { state: 'error', message: error.message };
    settingsWindow?.webContents.send('discord:status', discordStatus);
    console.warn('[client] Discord Rich Presence unavailable', error.message);
  });
  /* A friend's Join: the secret is checked in discord-rpc.mjs joinTarget and
     only ever opens a game room. */
  client.on('join', (target) => {
    if (discordClient === client && navigateDeepLink(target)) console.info('[client] joining from Discord');
  });
  client.on('join-unavailable', (message) => console.warn('[client] Discord Join unavailable', message));
  await client.start();
  queuePresence(pendingPresence, true);
}

function queuePresence(raw, immediate = false) {
  pendingPresence = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : { kind: 'menu' };
  if (pendingPresence.kind !== 'results') cancelPendingResultCapture();
  localStatusWriter.update(pendingPresence);
  notifyUpdate();
  if (!discordClient) return;
  clearTimeout(presenceTimer);
  const wait = immediate ? 0 : Math.max(0, 15_000 - (Date.now() - lastPresenceAt));
  presenceTimer = setTimeout(() => {
    lastPresenceAt = Date.now();
    discordClient?.setActivity(buildPresenceActivity(pendingPresence, currentSettings));
  }, wait);
}

async function diagnostics() {
  /* The CSS file's name only: a full path would carry the account name. */
  const settings = { ...currentSettings, customCssPath: currentSettings.customCssPath ? customCssName(currentSettings.customCssPath) : null };
  const report = await collectDiagnostics({ app, screen, settings });
  return { ...report, discord: discordStatus, requiresRestart: needsRestart(), log: clientLog.tail() };
}

async function exportReport() {
  ensureVaults();
  const suggested = path.join(reportVault, timestampName('bunnyhop-support', 'json'));
  const result = await dialog.showSaveDialog(settingsWindow || gameWindow, {
    title: 'Export Bunnyhop support report',
    defaultPath: suggested,
    filters: [{ name: 'JSON', extensions: ['json'] }],
  });
  if (result.canceled || !result.filePath) return { saved: false };
  writeFileSync(result.filePath, `${JSON.stringify(await diagnostics(), null, 2)}\n`, { mode: 0o600 });
  return { saved: true };
}

async function captureGameWindow() {
  if (!gameWindow || gameWindow.isDestroyed()) return { saved: false, reason: 'game-window-unavailable' };
  ensureVaults();
  const image = await gameWindow.capturePage();
  const suggested = path.join(captureVault, timestampName('bunnyhop', 'png'));
  const result = await dialog.showSaveDialog(settingsWindow || gameWindow, {
    title: 'Save Bunnyhop screenshot',
    defaultPath: suggested,
    filters: [{ name: 'PNG image', extensions: ['png'] }],
  });
  if (result.canceled || !result.filePath) return { saved: false };
  writeFileSync(result.filePath, image.toPNG(), { mode: 0o600 });
  return { saved: true };
}

function listVaultRuns() {
  return runVault.list({ limit: 250 });
}

function loadVaultScreenshot(id) {
  const png = runVault.screenshot(id);
  if (!png) return { found: false };
  return { found: true, mime: 'image/png', data: png.toString('base64') };
}

function setBenchmark(ready, running) {
  benchmarkReady = ready;
  benchmarkRunning = running;
  settingsWindow?.webContents.send('benchmark:state', { ready, running });
}

function startBenchmark() {
  if (!benchmarkReady || !gameWindow || gameWindow.isDestroyed()) throw new Error('Open a map first.');
  setBenchmark(true, true);
  gameWindow.webContents.send('client:benchmark', { seconds: BENCHMARK_SECONDS });
  gameWindow.show();
  gameWindow.focus();
  return { started: true };
}

function saveBenchmark(raw) {
  if (!benchmarkRunning) return;
  setBenchmark(benchmarkReady, false);
  const display = selectedDisplay();
  const result = sanitizeBenchmark(raw, {
    ...startupSettings,
    display: display?.label || '',
    refreshHz: display?.displayFrequency || null,
  });
  if (!result) return;
  ensureVaults();
  settingsWindow?.webContents.send('benchmark:results', benchmarks.add(result));
}

/* Only the game window on a game origin gets the text, and only the text and
   the base name: the path stays in the main process and the settings window. */
function sendCustomCss() {
  if (!customCssReady || !gameWindow || gameWindow.isDestroyed() || !isGameUrl(gameWindow.webContents.getURL())) return;
  gameWindow.webContents.send('client:custom-css', customCss.value);
}

function customCssStatus() {
  const file = currentSettings.customCssPath;
  return { name: file ? customCssName(file) : '', path: file || '', error: file ? customCss.error : null };
}

function setCustomCssPath(file) {
  currentSettings = withRuntimeOverrides(saveSettings(settingsFile, { ...currentSettings, customCssPath: file }));
  customCss.watch(currentSettings.customCssPath);
  return customCssStatus();
}

async function chooseCustomCss() {
  const current = currentSettings.customCssPath;
  const result = await dialog.showOpenDialog(settingsWindow || gameWindow, {
    title: 'Choose a CSS file',
    defaultPath: current ? path.dirname(current) : app.getPath('documents'),
    properties: ['openFile'],
    filters: [{ name: 'CSS', extensions: ['css'] }],
  });
  if (result.canceled || !result.filePaths?.[0]) return { chosen: false, customCss: customCssStatus() };
  const file = sanitizeCustomCssPath(result.filePaths[0]);
  if (!file) return { chosen: false, error: 'Choose a .css file.', customCss: customCssStatus() };
  return { chosen: true, customCss: setCustomCssPath(file) };
}

/* Saves a starter file wherever the player says, then uses it. */
async function newCustomCss() {
  const result = await dialog.showSaveDialog(settingsWindow || gameWindow, {
    title: 'New CSS file',
    defaultPath: path.join(app.getPath('documents'), 'bunnyhop.css'),
    filters: [{ name: 'CSS', extensions: ['css'] }],
  });
  if (result.canceled || !result.filePath) return { chosen: false, customCss: customCssStatus() };
  /* The dialog asked before replacing the name it showed, not one with .css added. */
  const appended = !/\.css$/i.test(result.filePath);
  const file = sanitizeCustomCssPath(appended ? `${result.filePath}.css` : result.filePath);
  if (!file) return { chosen: false, error: 'Choose a .css file.', customCss: customCssStatus() };
  try {
    writeFileSync(file, CUSTOM_CSS_STARTER, { flag: appended ? 'wx' : 'w' });
  } catch (error) {
    if (error?.code !== 'EEXIST') return { chosen: false, error: 'Couldn’t save the file.', customCss: customCssStatus() };
  }
  return { chosen: true, customCss: setCustomCssPath(file) };
}

async function revealCustomCss() {
  const file = currentSettings.customCssPath;
  if (!file) return { shown: false };
  if (existsSync(file)) {
    shell.showItemInFolder(file);
    return { shown: true };
  }
  const error = await shell.openPath(path.dirname(file));
  return { shown: error === '', error: error ? 'The folder is gone too.' : undefined };
}

async function openSkiesFolder() {
  const { root } = await ensureSkiesFolder(skiesFolder);
  await customSkies.start();
  const error = await shell.openPath(root);
  return { opened: error === '', error };
}

function installIpc() {
  ipcMain.handle('settings:bootstrap', async (event) => {
    requireSettingsSender(event);
    return {
      version,
      platform: process.platform,
      settings: currentSettings,
      displays: publicDisplays(screen.getAllDisplays()),
      requiresRestart: needsRestart(),
      discord: discordStatus,
      update: updateStatus,
      benchmark: { ready: benchmarkReady, running: benchmarkRunning, results: benchmarks.list() },
      customCss: customCssStatus(),
    };
  });
  ipcMain.handle('settings:save', async (event, raw) => {
    requireSettingsSender(event);
    const before = currentSettings;
    /* The CSS file is chosen only through the dialogs below, never by a save. */
    const input = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    currentSettings = withRuntimeOverrides(saveSettings(settingsFile, { ...input, customCssPath: before.customCssPath }));
    if (!currentSettings.capturePersonalBests || !currentSettings.localRunVault) cancelPendingResultCapture();
    gameWindow?.webContents.send('client:settings', publicClientSettings());
    /* The window saves on every change, so Discord reconnects only when its
       own switches change. */
    if (DISCORD_KEYS.some((key) => before[key] !== currentSettings[key])) await configureDiscord();
    else if (ACTIVITY_KEYS.some((key) => before[key] !== currentSettings[key])) queuePresence(pendingPresence, true);
    return { settings: currentSettings, requiresRestart: needsRestart() };
  });
  ipcMain.handle('settings:apply-preset', (event, profile) => {
    requireSettingsSender(event);
    currentSettings = withRuntimeOverrides(saveSettings(settingsFile, applyPreset(currentSettings, profile)));
    gameWindow?.webContents.send('client:settings', publicClientSettings());
    return { settings: currentSettings, requiresRestart: needsRestart() };
  });
  ipcMain.handle('settings:diagnostics', (event) => { requireSettingsSender(event); return diagnostics(); });
  ipcMain.handle('settings:export-report', (event) => { requireSettingsSender(event); return exportReport(); });
  ipcMain.handle('settings:capture', (event) => { requireSettingsSender(event); return captureGameWindow(); });
  ipcMain.handle('settings:list-vault', (event) => { requireSettingsSender(event); return listVaultRuns(); });
  ipcMain.handle('settings:vault-screenshot', (event, id) => {
    requireSettingsSender(event);
    return loadVaultScreenshot(id);
  });
  ipcMain.handle('settings:open-vault', async (event) => {
    requireSettingsSender(event);
    ensureVaults();
    const error = await shell.openPath(vaultRoot);
    return { opened: error === '', error };
  });
  ipcMain.handle('settings:reload-game', (event) => {
    requireSettingsSender(event);
    if (!gameWindow || gameWindow.isDestroyed()) return { reloaded: false };
    gameWindow.focus();
    // From the client's own page (site down, slow) to the game it stands in for.
    if (loadErrorPage !== null && gameWindow.webContents.getURL() === loadErrorPage) gameWindow.loadURL(siteRetry.target).catch(() => {});
    else gameWindow.webContents.reload();
    return { reloaded: true };
  });
  ipcMain.handle('settings:cache-size', async (event) => { requireSettingsSender(event); return { bytes: await contentCache.size() }; });
  ipcMain.handle('settings:cache-clear', async (event) => { requireSettingsSender(event); await contentCache.clear(); return { bytes: await contentCache.size() }; });
  ipcMain.handle('settings:open-update', (event) => { requireSettingsSender(event); return openUpdatePage(); });
  ipcMain.handle('settings:benchmark-start', (event) => { requireSettingsSender(event); return startBenchmark(); });
  ipcMain.on('client:benchmark-ready', (event) => {
    try { requireGameSender(event); setBenchmark(true, false); } catch (error) { console.warn('[client] benchmark refused', error.message); }
  });
  ipcMain.on('client:benchmark-result', (event, raw) => {
    try { requireGameSender(event); saveBenchmark(raw); } catch (error) { console.warn('[client] benchmark result refused', error.message); }
  });
  ipcMain.handle('settings:custom-css-choose', (event) => { requireSettingsSender(event); return chooseCustomCss(); });
  ipcMain.handle('settings:custom-css-new', (event) => { requireSettingsSender(event); return newCustomCss(); });
  ipcMain.handle('settings:custom-css-clear', (event) => { requireSettingsSender(event); return { customCss: setCustomCssPath(null) }; });
  ipcMain.handle('settings:custom-css-reveal', (event) => { requireSettingsSender(event); return revealCustomCss(); });
  ipcMain.handle('settings:open-skies-folder', event => { requireSettingsSender(event); return openSkiesFolder(); });
  ipcMain.handle('client:open-skies-folder', event => { requireGameSender(event); return openSkiesFolder(); });
  ipcMain.on('client:custom-skies-ready', async (event, subscription) => {
    try {
      requireGameSender(event);
      if (!Number.isSafeInteger(subscription) || subscription < 1) return;
      const frame = event.senderFrame;
      const generation = customSkiesGeneration;
      await customSkies.start();
      // A navigation may have completed while asynchronous reads were pending.
      requireGameSender(event);
      if (generation !== customSkiesGeneration || frame.detached || frame !== event.sender.mainFrame) return;
      customSkiesReady = true;
      event.sender.send('client:custom-skies', subscription, customSkies.value);
    } catch (error) { console.warn('[client] custom skies refused', error.message); }
  });
  ipcMain.on('client:custom-css-ready', (event) => {
    try {
      requireGameSender(event);
      customCssReady = true;
      /* A reload reads the file again, in case a change slipped past the watcher. */
      if (!customCss.refresh()) sendCustomCss();
    } catch (error) { console.warn('[client] custom CSS refused', error.message); }
  });
  ipcMain.handle('settings:relaunch', (event) => {
    requireSettingsSender(event);
    restartClient();
    return { relaunching: true };
  });
  ipcMain.handle('client:fullscreen', (event, value) => { requireGameSender(event); if (typeof value !== 'boolean') throw new Error('invalid fullscreen'); setGameFullscreen(value); return gameWindow.isFullScreen(); });
  ipcMain.handle('client:open-settings', (event) => { requireGameSender(event); createSettingsWindow(); });
  ipcMain.handle('client:quit', (event) => { requireGameSender(event); requestQuit(); return true; });
  ipcMain.on('client:hotkey', (event, key) => {
    if (key !== 'F9' && key !== 'F10' && key !== 'F11') return;
    try {
      const localErrorPage = gameWindow && !gameWindow.isDestroyed()
        && event.sender === gameWindow.webContents && event.senderFrame === event.sender.mainFrame
        && loadErrorPage !== null && event.senderFrame?.url === loadErrorPage;
      if (!localErrorPage) requireGameSender(event);
      if (key === 'F10') createSettingsWindow();
      if (key === 'F9') captureGameWindow().catch((error) => console.warn('[client] capture failed', error.message));
      if (key === 'F11') setGameFullscreen(!gameWindow.isFullScreen());
    } catch (error) { console.warn('[client] hotkey refused', error.message); }
  });
  ipcMain.handle('client:cache-get', (event, hash) => { requireGameSender(event); return contentCache.get(hash); });
  ipcMain.handle('client:cache-put', (event, hash, bytes) => { requireGameSender(event); return contentCache.put(hash, bytes); });
  ipcMain.handle('client:public-settings', (event) => { requireGameSender(event); return publicClientSettings(); });
  ipcMain.on('client:presence', (event, raw) => {
    try { requireGameSender(event); queuePresence(raw); } catch (error) { console.warn('[client] presence refused', error.message); }
  });
  ipcMain.on('client:result-settled', (event, archiveId) => {
    try { requireGameSender(event); if (archiveId === resultCapture.pendingId && pendingPresence.kind === 'results') resultCapture.settle(); } catch (error) { console.warn('[client] result settle refused', error.message); }
  });
  ipcMain.handle('client:save-run-summary', (event, raw) => {
    requireGameSender(event);
    return archiveRunSummary(raw);
  });
}

function navigateDeepLink(target) {
  if (!target || !gameWindow || gameWindow.isDestroyed()) return false;
  gameWindow.loadURL(gameUrl({
    url: target,
    client: clientValue,
  })).catch(() => {});
  showGameWindow();
  return true;
}

/* show() alone leaves a minimized window minimized on Windows. */
function showGameWindow() {
  if (gameWindow.isMinimized()) gameWindow.restore();
  gameWindow.show();
  gameWindow.focus();
}

app.whenReady().then(async () => {
  /* A second launch has handed its arguments over already. app.quit() lets
     startup carry on until it takes effect, which flashed a second game
     window over the running one. */
  if (!firstInstance) return;
  if (process.platform !== 'darwin') Menu.setApplicationMenu(null);
  clientLog.write('[client] started', version, 'electron', process.versions.electron, os.platform(), os.release(), process.arch, startupSettings.profile, startupSettings.gpuBackend);
  configureSettingsProtocol();
  configureSession(session.defaultSession);
  if (smoke && smoke !== 'live' && smoke !== 'hold') installSmokeFixture(protocol);
  installIpc();
  /* The game runs without its extras: with the run vault's folder blocked, startup used to end here with no window at all. */
  try { ensureVaults(); } catch (error) { console.warn('[client] run vault unavailable', error.message); }
  customCss.watch(currentSettings.customCssPath);
  app.on('certificate-error', (_event, _contents, _url, _error, _certificate, callback) => callback(false));
  if (app.isPackaged && !smoke) {
    app.setAsDefaultProtocolClient('bunnyhop');
    /* Discord launches discord-<application id>:// when a friend presses Join
       and the client is closed; the join itself arrives over RPC once it runs. */
    app.setAsDefaultProtocolClient(`discord-${BUNNYHOP_DISCORD_APPLICATION_ID}`);
  }
  app.on('child-process-gone', (_event, details) => {
    if (details.reason === 'clean-exit') return;
    console.warn('[client] process gone', details.type, details.name || '', details.reason, details.exitCode);
    if (details.type === 'GPU') setTimeout(raiseProcessPriority, 2_000);
  });

  app.on('second-instance', (_event, argv) => {
    if (quitting || quitRequested) return;
    const target = deepLinkFrom(argv);
    if (!gameWindow) createGameWindow(target || undefined);
    else if (!navigateDeepLink(target)) showGameWindow();
  });
  createGameWindow(pendingDeepLinkTarget || deepLinkFrom(process.argv) || undefined);
  pendingDeepLinkTarget = null;
  raiseProcessPriority();
  if (!smoke) configureUpdates();
  await configureDiscord();
  queuePresence(pendingPresence, true);

  if (currentSettings.showDiagnosticsOnStart || process.argv.includes('--settings')) createSettingsWindow();
  app.on('activate', () => {
    if (!gameWindow && !quitting && !quitRequested) createGameWindow();
  });
}).catch((error) => {
  console.warn('[client] could not start', error.stack);
  // A running process without a window only blocks the next start.
  if (gameWindow) return;
  dialog.showErrorBox('Bunnyhop could not start', error.message);
  app.exit(1);
});

app.on('open-url', (event, url) => {
  event.preventDefault();
  const target = deepLinkTarget(url);
  if (!target) return;
  if (!navigateDeepLink(target)) pendingDeepLinkTarget = target;
});
/* Cmd+Q, the macOS menu's Quit and F10's Restart call app.quit(), which
   closes the windows first; the game's leave question can still cancel it.
   So nothing is torn down before will-quit, which comes only once every window
   has closed. The first will-quit waits for the game's writes in flight (as a
   window close does, window-all-closed) and quits again. */
app.on('will-quit', (event) => {
  /* A second launch only hands its arguments over and goes. */
  if (!writesSettled && firstInstance) {
    event.preventDefault();
    quitWhenSent();
    return;
  }
  localStatusWriter.stop();
  customCss.close();
  customSkies.close();
  cancelPendingResultCapture();
  stopDiscord();
  if (relaunchOnQuit) app.relaunch();
});
app.on('window-all-closed', () => { quitWhenSent(); });
