import { existsSync, promises as fs, renameSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { BrowserWindow, dialog, ipcMain, shell } from 'electron';

import { isGameUrl } from './policy.mjs';

/* Automated launch checks (npm run electron:smoke and
   electron:packaged-smoke). main.mjs runs them only when BUNNYHOP_SMOKE is
   set in a build without the release stamp, so a release never serves the
   fixture page below or runs these scripts. */

/* The game's writes the fixture received (POST paths), for the quit check. */
const fixtureWrites = [];
/* The fixture answers 503 while this is on: the site is down. */
let fixtureDown = false;

/** The fixture answers every game URL, so no smoke run touches the live site unless mode is 'live' or 'hold'. */
export function installSmokeFixture(protocol) {
  protocol.handle('https', request => {
    if (!isGameUrl(request.url)) return new Response('Refused',{status:403});
    if (fixtureDown) return new Response('down',{status:503});
    if (request.method !== 'GET' && request.method !== 'HEAD') { fixtureWrites.push(new URL(request.url).pathname); return new Response(null,{status:204}); }
    return new Response('<!doctype html><title>Bunnyhop integration fixture</title><h1>Bunnyhop</h1>',{headers:{'Content-Type':'text/html'}});
  });
}

/* run-smoke.mjs chooses this file before launch; the packaged smoke test has none. */
function smokeCustomCss() {
  const file = path.join(path.dirname(process.env.BUNNYHOP_SETTINGS_FILE || ''), 'smoke.css');
  return process.env.BUNNYHOP_SETTINGS_FILE && existsSync(file) ? file : null;
}

async function waitFor(win, expression, what) {
  for (let i = 0; i < 50; i++) {
    if (await win.webContents.executeJavaScript(expression)) return;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(what);
}

/* Chromium drops key presses until a page's first frame is up, and every load
   starts that wait again. dom-ready comes before the frame, so a key sent then
   is sometimes lost, on a loaded machine most of the time. A Shift press goes
   in until the page itself sees one. The debugger must be attached. */
async function waitForInput(win) {
  await win.webContents.executeJavaScript(`window.__smokeInput=false; window.addEventListener('keydown', e => { if (e.key === 'Shift') window.__smokeInput=true; }, true); true`);
  for (let i = 0; i < 100; i++) {
    for (const type of ['keyDown', 'keyUp']) await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type, key: 'Shift', code: 'ShiftLeft' });
    if (await win.webContents.executeJavaScript('window.__smokeInput')) return;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('the page took no key press in 10 seconds');
}

async function checkCustomSkies(app, win) {
  const folder = path.join(app.getPath('userData'), 'Skies');
  await fs.mkdir(folder, { recursive: true });
  await fs.writeFile(path.join(folder, 'smoke.hdr'), '#?RADIANCE\n');
  await win.webContents.executeJavaScript(`
    window.__smokeSkies=[];
    window.__stopSkies=window.bunnyhopClient.onCustomSkies(v=>window.__smokeSkies.push(v));
    true
  `);
  await waitFor(win, 'window.__smokeSkies.length === 1', 'skies initial list missing');
  await win.webContents.executeJavaScript(`
    (()=>{
      const sky=window.__smokeSkies[0][0];
      if(window.__smokeSkies[0].length!==1 || sky.name!=='smoke.hdr' || sky.kind!=='hdr'
        || sky.size!==11 || !Number.isFinite(sky.mtime) || !(sky.bytes instanceof ArrayBuffer)
        || new TextDecoder().decode(sky.bytes)!=='#?RADIANCE\\n'
        || Object.keys(sky).sort().join(',')!=='bytes,kind,mtime,name,size') throw new Error('skies ArrayBuffer payload wrong');
      // Mutating the page copy must not corrupt the main-process cache.
      new Uint8Array(sky.bytes).fill(0);
      window.__secondSkies=[];
      window.__stopSecondSkies=window.bunnyhopClient.onCustomSkies(v=>window.__secondSkies.push(v));
    })()
  `);
  await waitFor(win, 'window.__secondSkies.length === 1', 'second skies subscriber missing');
  await win.webContents.executeJavaScript(`
    if(window.__smokeSkies.length!==1 || new TextDecoder().decode(window.__secondSkies[0][0].bytes)!=='#?RADIANCE\\n') throw new Error('skies subscription/cache isolation failed');
    window.__stopSecondSkies(); true
  `);
  await fs.writeFile(path.join(folder, '.sky.tmp'), '{}');
  await fs.rename(path.join(folder, '.sky.tmp'), path.join(folder, 'smoke.bhsky.json'));
  await waitFor(win, `window.__smokeSkies.at(-1)?.some(s=>s.kind==='bhsky' && s.bytes instanceof ArrayBuffer && s.size===2)`, 'skies rename update missing');
  await fs.unlink(path.join(folder, 'smoke.hdr'));
  await waitFor(win, `window.__smokeSkies.at(-1)?.length===1 && window.__smokeSkies.at(-1)[0].kind==='bhsky'`, 'skies deletion missing');
  await win.webContents.executeJavaScript('window.__stopSkies(); window.__skyCount=window.__smokeSkies.length; true');
  await fs.unlink(path.join(folder, 'smoke.bhsky.json'));
  await win.webContents.executeJavaScript(`window.__emptySkies=null; window.bunnyhopClient.onCustomSkies(v=>window.__emptySkies=v); true`);
  await waitFor(win, 'window.__emptySkies?.length===0', 'empty skies list missing');
  if (!await win.webContents.executeJavaScript('window.__smokeSkies.length===window.__skyCount && window.__secondSkies.length===1')) throw new Error('skies unsubscribe failed');
  const originalOpenPath = shell.openPath;
  let opened = null;
  try {
    shell.openPath = async file => { opened = file; return ''; };
    const result = await win.webContents.executeJavaScript('window.bunnyhopClient.openSkiesFolder()');
    if (opened !== await fs.realpath(folder) || result?.opened !== true) throw new Error('skies folder reveal failed');
  } finally { shell.openPath = originalOpenPath; }
}

/* Voice chat: the game page may open the microphone (Chromium's synthetic one
   in smoke runs), name it in enumerateDevices and hear it; the camera and
   screen capture stay refused. */
async function checkMicrophone(win) {
  const result = await win.webContents.executeJavaScript(`(async()=>{
    const step = (name, p) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error(name + ' hung')), 4000))]);
    const state = (await step('mic query', navigator.permissions.query({ name: 'microphone' }))).state;
    if (state !== 'granted') throw new Error('microphone permission state ' + state);
    const stream = await step('getUserMedia', navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false }));
    const track = stream.getAudioTracks()[0];
    if (!track || track.readyState !== 'live') throw new Error('no live microphone track');
    const inputs = (await step('enumerate', navigator.mediaDevices.enumerateDevices())).filter(d => d.kind === 'audioinput');
    if (!inputs.length || inputs.some(d => !d.label)) throw new Error('microphones listed without names');
    const ctx = new AudioContext();
    await step('resume', ctx.resume());
    const analyser = ctx.createAnalyser();
    ctx.createMediaStreamSource(stream).connect(analyser);
    const buf = new Float32Array(analyser.fftSize);
    let peak = 0;
    for (let i = 0; i < 40 && peak < 0.01; i++) {
      await new Promise(r => setTimeout(r, 50));
      analyser.getFloatTimeDomainData(buf);
      for (const v of buf) peak = Math.max(peak, Math.abs(v));
    }
    for (const t of stream.getTracks()) t.stop();
    await step('close', ctx.close());
    if (peak < 0.01) throw new Error('microphone captured silence');
    const refused = async open => { try { const s = await step('refusal', open()); for (const t of s.getTracks()) t.stop(); return false; } catch (e) { return e.name === 'NotAllowedError'; } };
    if (!await refused(() => navigator.mediaDevices.getUserMedia({ video: true }))) throw new Error('camera allowed');
    if (!await refused(() => navigator.mediaDevices.getUserMedia({ audio: true, video: true }))) throw new Error('camera allowed with audio');
    if (!await refused(() => navigator.mediaDevices.getDisplayMedia({ video: true, audio: true }))) throw new Error('screen capture allowed');
    const camera = (await step('camera query', navigator.permissions.query({ name: 'camera' }))).state;
    if (camera === 'granted') throw new Error('camera permission granted');
    return inputs.length;
  })()`);
  return result;
}

/* Real trusted input crosses the isolated-world listener. Stub only the native
   screenshot dialog and fullscreen transition, so this stays hidden/headless. */
async function checkGameHotkeys(win, { launch, refused = false, settingsOnly = false } = {}) {
  if (win.webContents.listenerCount('before-input-event')) throw new Error('game has a main-process keyboard hook');
  const keys = [];
  const received = (_event, key) => keys.push(key);
  const originalCapture = win.capturePage;
  const originalDialog = dialog.showSaveDialog;
  const originalFullscreen = win.setFullScreen;
  const originalIsFullscreen = win.isFullScreen;
  const originalIsKiosk = win.isKiosk;
  let captures = 0;
  let fullscreen = false;
  let transitions = 0;
  const launchMode = launch.windowMode;
  win.capturePage = async () => { captures++; return {}; };
  dialog.showSaveDialog = async () => ({ canceled: true });
  win.setFullScreen = value => { fullscreen = value; transitions++; };
  win.isFullScreen = () => fullscreen;
  // What Electron answers on Windows and Linux: kiosk whenever fullscreen.
  win.isKiosk = () => fullscreen;
  ipcMain.on('client:hotkey', received);
  const settingsWindows = () => BrowserWindow.getAllWindows().filter(w => w !== win && w.webContents.getURL().startsWith('bunnyhop-settings:'));
  const closeSettings = async () => {
    for (const settings of settingsWindows()) {
      await new Promise(resolve => { settings.once('closed', resolve); settings.close(); });
    }
  };
  try {
    win.webContents.debugger.attach('1.3');
    await waitForInput(win);
    await win.webContents.executeJavaScript(`window.__smokeKeys=[]; window.addEventListener('keydown', e => window.__smokeKeys.push(e.key), true); true`);
    const press = async key => {
      await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key.length === 1 ? 'Key' + key.toUpperCase() : key });
      await win.webContents.debugger.sendCommand('Input.dispatchKeyEvent', { type: 'keyUp', key });
      // A renderer/main IPC round trip drains the preceding hotkey send.
      await win.webContents.executeJavaScript('window.bunnyhopClient.getSettings().catch(() => null)');
    };
    await press('a');
    await press('d');
    if (!settingsOnly) {
      await press('F9');
      await press('F11');
      if (captures !== (refused ? 0 : 1) || transitions !== (refused ? 0 : 1)) throw new Error('screenshot/fullscreen hotkey routing failed');
      await press('F11');
      if (transitions !== (refused ? 0 : 2) || fullscreen) throw new Error('F11 did not leave fullscreen');
      launch.windowMode = 'kiosk';
      await press('F11');
      if (transitions !== (refused ? 0 : 2)) throw new Error('F11 escaped kiosk');
    }
    await press('F10');
    // The settings navigation can still be pending when the hotkey IPC returns.
    const settings = BrowserWindow.getAllWindows().find(w => w !== win);
    if (Boolean(settings) !== !refused) throw new Error('F10 sender validation failed');
    if (settings && settings.webContents.isLoading()) await new Promise(resolve => settings.webContents.once('did-finish-load', resolve));
    if (JSON.stringify(await win.webContents.executeJavaScript('window.__smokeKeys')) !== '["a","d"]') throw new Error('gameplay keys blocked or hotkeys leaked to the page');
    if (JSON.stringify(keys) !== JSON.stringify(settingsOnly ? ['F10'] : ['F9', 'F11', 'F11', 'F11', 'F10'])) throw new Error('unexpected hotkey IPC');
    await closeSettings();
  } finally {
    if (win.webContents.debugger.isAttached()) win.webContents.debugger.detach();
    ipcMain.removeListener('client:hotkey', received);
    win.capturePage = originalCapture;
    dialog.showSaveDialog = originalDialog;
    win.setFullScreen = originalFullscreen;
    win.isFullScreen = originalIsFullscreen;
    win.isKiosk = originalIsKiosk;
    launch.windowMode = launchMode;
  }
}

/* The site down, the page crashed, the page hung: each ends back on the map
   the player was going to. The dialogs answer Reload. */
async function checkRecovery(win, launch) {
  const target = 'https://bunnyhop.lol/?map=bhop_smoke';
  const until = async (test, what) => {
    for (let i = 0; i < 150; i++) { if (test()) return; await new Promise(resolve => setTimeout(resolve, 100)); }
    throw new Error(what);
  };
  const at = url => () => !win.webContents.isLoading() && win.webContents.getURL().startsWith(url);
  fixtureDown = true;
  await win.loadURL(target).catch(() => {});
  await until(at('data:text/html'), 'no page while the site is down');
  // The client's own page still offers F10, but no game IPC.
  await checkGameHotkeys(win, { launch, settingsOnly: true });
  fixtureDown = false;
  await until(at(target), 'the game did not open again once the site was back');
  const asked = [];
  const originalMessageBox = dialog.showMessageBox;
  dialog.showMessageBox = async (_parent, options) => { asked.push(options.message); return { response: options.buttons.indexOf('Reload game') }; };
  const reloaded = async (start, what) => {
    const pid = win.webContents.getOSProcessId();
    start();
    await until(() => win.webContents.getOSProcessId() !== pid && win.webContents.getOSProcessId() > 0 && at(target)(), what);
  };
  try {
    await reloaded(() => win.emit('unresponsive'), 'the page that hung was not opened again');
    await reloaded(() => win.webContents.forcefullyCrashRenderer(), 'the crashed page was not opened again');
    if (asked.join('|') !== 'The game isn’t responding.|The game stopped unexpectedly.') throw new Error(`wrong questions: ${asked}`);
  } finally { dialog.showMessageBox = originalMessageBox; }
}

/* The leave question (main.mjs will-prevent-unload, quit.mjs). The smoke
   answers it in place of the player: dialog.showMessageBoxSync is replaced,
   and every question it is asked is kept with its parent window. */
const leaveAsks = [];
let leaveAnswer = 1;
function answerLeave(answer) {
  leaveAnswer = answer;
  dialog.showMessageBoxSync = (parent, options) => {
    leaveAsks.push({ parent, options });
    return leaveAnswer;
  };
}

const LEAVE_GUARD = `
  addEventListener('beforeunload', e => { e.preventDefault(); e.returnValue = ''; });
  addEventListener('pagehide', () => navigator.sendBeacon('/api/smoke-leave', 'bye'));
  true
`;

/* Close mid-run ('close': the window's close button; 'close-app': Cmd+Q or
   F10's Restart, app.quit()). The page holds a beforeunload guard, as the
   game does in a timed run:
   1. close the window, answer Stay: the window stays;
   2. app.quit(), answer Stay: the window stays and the app doesn't quit;
   3. reload, answer Leave: the page reloads (navigation asks the same);
   4. close (with the settings window open) or quit, answer Leave: the app
      quits, asked once more, after the page's pagehide beacon has gone; run-smoke.mjs checks the exit code. */
function runCloseSmoke({ app, win, mode, createSettingsWindow }) {
  const fail = message => { process.stderr.write(`electron smoke: ${message}\n`); app.exit(1); };
  const deadline = setTimeout(() => fail('close smoke timeout'), 30000);
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  let quit = false;
  app.on('quit', () => { quit = true; });
  const expectAsked = (count, step) => {
    if (leaveAsks.length !== count) throw new Error(`${step}: asked ${leaveAsks.length} times, expected ${count}`);
    const { parent, options } = leaveAsks.at(-1);
    if (parent !== win) throw new Error(`${step}: the question is not parented to the game window`);
    if (options.message !== 'Leave the run?' || options.detail !== "The run you're on won't be saved." || options.buttons.join() !== 'Leave,Stay' || options.defaultId !== 1 || options.cancelId !== 1) throw new Error(`${step}: wrong question`);
  };
  win.webContents.once('dom-ready', async () => {
    try {
      await win.webContents.executeJavaScript(LEAVE_GUARD, true);
      answerLeave(1);
      win.close();
      await wait(500);
      if (win.isDestroyed()) throw new Error('Stay on close: the window closed');
      expectAsked(1, 'Stay on close');
      app.quit();
      await wait(500);
      if (win.isDestroyed() || quit) throw new Error('Stay on quit: the app quit');
      expectAsked(2, 'Stay on quit');
      answerLeave(0);
      fixtureWrites.length = 0;
      await new Promise((resolve, reject) => {
        const t = setTimeout(() => reject(new Error('Leave on reload: no reload')), 5000);
        win.webContents.once('did-finish-load', () => { clearTimeout(t); resolve(); });
        win.webContents.reload();
      });
      if (win.isDestroyed()) throw new Error('Leave on reload: the window closed');
      expectAsked(3, 'Leave on reload');
      if (!fixtureWrites.includes('/api/smoke-leave')) throw new Error('Leave on reload: the page did not unload');
      await win.webContents.executeJavaScript(LEAVE_GUARD, true);
      fixtureWrites.length = 0;
      app.once('quit', () => {
        clearTimeout(deadline);
        if (BrowserWindow.getAllWindows().length) return fail('Leave: windows left open at quit');
        if (leaveAsks.length !== 4) return fail(`Leave: asked ${leaveAsks.length} times, expected 4`);
        if (!fixtureWrites.includes('/api/smoke-leave')) return fail('Leave: pagehide beacon cut off by the quit');
        process.stdout.write(`electron smoke: leave question on ${mode === 'close' ? 'window close' : 'app quit'} passed (Stay keeps the window and the app, Leave reloads and quits, beacon sent first)\n`);
      });
      if (mode !== 'close') return app.quit();
      // F10 left open must not keep the app running once the game is gone.
      const settings = createSettingsWindow();
      await new Promise(resolve => settings.webContents.once('did-finish-load', resolve));
      win.close();
    } catch (error) { fail(error.message); }
  });
}

/* Starting Bunnyhop while it runs, from a bunnyhop:// link: the second launch
   hands the link over and goes without opening a window of its own, and the
   game goes to the link. */
const SECOND_LAUNCH = 'electron smoke: a game window opened';
function runSecondLaunchSmoke({ app, win }) {
  if (process.argv.some(arg => arg.startsWith('bunnyhop://'))) return void process.stdout.write(`${SECOND_LAUNCH}\n`);
  const fail = message => { process.stderr.write(`electron smoke: ${message}\n`); app.exit(1); };
  const deadline = setTimeout(() => fail('second launch timeout'), 25000);
  win.webContents.once('dom-ready', async () => {
    try {
      const args = [...process.argv.slice(1), 'bunnyhop://map/bhop_smoke'];
      const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
      let output = '';
      child.stdout.on('data', data => { output += data; });
      const code = await new Promise(resolve => child.once('close', resolve));
      if (code !== 0) throw new Error(`second launch exited ${code}`);
      if (output.includes(SECOND_LAUNCH)) throw new Error('second launch opened a window');
      await waitFor(win, `location.search.startsWith('?map=bhop_smoke')`, 'the link did not reach the running game');
      clearTimeout(deadline);
      process.stdout.write('electron smoke: second launch passed (no window of its own, link opened in the running game)\n');
      app.quit();
    } catch (error) { fail(error.message); }
  });
}

/* A page in its own window: reading on stays there; a link that starts the
   game closes it and goes to the game window, Home leaves the game as it is. */
function runBesideSmoke({ app, win }) {
  const fail = message => { process.stderr.write(`electron smoke: ${message}\n`); app.exit(1); };
  const deadline = setTimeout(() => fail('second window timeout'), 25000);
  const until = async (ok, message) => {
    for (let i = 0; i < 100; i++) { if (ok()) return; await new Promise(resolve => setTimeout(resolve, 50)); }
    throw new Error(message);
  };
  const open = async () => {
    const created = new Promise(resolve => win.webContents.once('did-create-window', resolve));
    await win.webContents.executeJavaScript(`void window.open('/about', '_blank', 'noopener')`, true);
    const child = await created;
    await until(() => child.webContents.getURL().endsWith('/about') && !child.webContents.isLoading(), 'the page did not open in its own window');
    return child;
  };
  const go = (child, to) => child.webContents.executeJavaScript(`void setTimeout(() => location.assign(${JSON.stringify(to)}), 0)`, true);
  win.webContents.once('did-finish-load', async () => {
    try {
      let child = await open();
      await go(child, '/privacy');
      await until(() => child.webContents.getURL().endsWith('/privacy'), 'a page to read did not open in its window');
      await go(child, '/?map=bhop_smoke');
      await until(() => child.isDestroyed(), 'Play left the second window open');
      await until(() => new URL(win.webContents.getURL()).searchParams.get('map') === 'bhop_smoke' && !win.webContents.isLoading(), 'Play did not reach the game window');
      child = await open();
      await go(child, '/');
      await until(() => child.isDestroyed(), 'Home left the second window open');
      if (new URL(win.webContents.getURL()).searchParams.get('map') !== 'bhop_smoke') throw new Error('Home moved the game window');
      if (BrowserWindow.getAllWindows().length !== 1) throw new Error('more than one window left');
      clearTimeout(deadline);
      process.stdout.write('electron smoke: links in a second window passed (Play goes to the game window, pages stay)\n');
      app.quit();
    } catch (error) { fail(error.message); }
  });
}

/* Exit game: the game page asks the app to quit while the settings window is
   open and its own beforeunload handler would hold the page. Both windows
   close, the page's pagehide beacon reaches the game origin before the app
   quits, and the app exits 0 (run-smoke.mjs checks the code). */
async function checkQuit(app, win, mode) {
  const fail = message => { process.stderr.write(`electron smoke: ${message}\n`); app.exit(1); };
  const stuck = setTimeout(() => fail('quit did not quit'), 10000);
  answerLeave(1);
  app.once('will-quit', () => {
    clearTimeout(stuck);
    if (BrowserWindow.getAllWindows().length) return fail('windows left open at quit');
    if (leaveAsks.length) return fail('Exit game asked the leave question');
    if (mode !== 'live' && !fixtureWrites.includes('/api/smoke-leave')) return fail('pagehide beacon cut off by the quit');
    process.stdout.write(`electron smoke: quit from the game page passed${mode !== 'live' ? ' (beacon sent first)' : ''}\n`);
  });
  await win.webContents.executeJavaScript(`
    addEventListener('pagehide', () => navigator.sendBeacon('/api/smoke-leave', 'bye'));
    addEventListener('beforeunload', e => { e.preventDefault(); e.returnValue = ''; });
    window.bunnyhopClient.quit()
  `);
}

export function runSmoke({ app, win, mode, launch, createSettingsWindow }) {
  // 'hold': the live site in hidden windows with the synthetic microphone, no checks, for a harness on the DevTools port.
  if (mode === 'hold') return;
  if (mode === 'close' || mode === 'close-app') return runCloseSmoke({ app, win, mode, createSettingsWindow });
  if (mode === 'second') return runSecondLaunchSmoke({ app, win });
  if (mode === 'beside') return runBesideSmoke({ app, win });
  const cssFile = smokeCustomCss();
  const deadline = setTimeout(() => { process.stderr.write('electron smoke: timeout\n'); app.exit(1); }, 45000);
  win.webContents.once('dom-ready', async () => {
    try {
      if (mode !== 'live') await checkGameHotkeys(win, { launch });
      const bridge = await win.webContents.executeJavaScript(`(async()=>{
        if (window.bunnyhopClient?.version !== 1) throw new Error('missing game bridge');
        const settings=await window.bunnyhopClient.getSettings();
        if (settings.discordRichPresence !== true || settings.privacyMode !== false) throw new Error('unexpected public settings');
        const cacheBytes = new Uint8Array([1,2,3]);
        const cacheHash = '039058c6f2c0cb492c533b0a4d14ef77cc0f78abccced5287d84a1a2011cfb81';
        if (!await window.bunnyhopClient.cacheContent(cacheHash, cacheBytes)) throw new Error('cache write failed');
        const cacheHit = await window.bunnyhopClient.getCachedContent(cacheHash);
        if (cacheHit?.length !== 3 || cacheHit[2] !== 3) throw new Error('cache IPC read failed');
        window.bunnyhopClient.setPresence({kind:'results',mapId:'bhop_smoke',mapName:'Smoke',mode:'solo'});
        const run=await window.bunnyhopClient.saveRunSummary({mapId:'bhop_smoke',mapName:'Smoke',timeMs:1234,ticks:158,tickRate:128,personalBest:true,verified:false,mode:'solo'});
        if (!run.saved || !run.id) throw new Error('vault archive failed');
        window.bunnyhopClient.resultSettled(run.id);
        if (${Boolean(cssFile)}) {
          window.__smokeCss = [];
          window.bunnyhopClient.onCustomCss(v => window.__smokeCss.push(v));
        }
        return true;
      })()`);
      if (!bridge) throw new Error('game bridge failed');
      await checkMicrophone(win);
      await checkCustomSkies(app, win);
      if (cssFile) {
        await waitFor(win, `window.__smokeCss.length > 0`, 'custom CSS not sent on registration');
        const first = await win.webContents.executeJavaScript(`window.__smokeCss[0]`);
        if (first?.name !== 'smoke.css' || first?.css !== '.smoke{}' || Object.keys(first).length !== 2) throw new Error('custom CSS first value wrong');
        // An editor-style save: a temporary file renamed over the chosen one.
        writeFileSync(`${cssFile}.tmp`, '.smoke{color:red}');
        renameSync(`${cssFile}.tmp`, cssFile);
        await waitFor(win, `window.__smokeCss.at(-1)?.css === '.smoke{color:red}'`, 'custom CSS save not followed');
      }
      if (process.env.BUNNYHOP_SMOKE_GAME_SCREENSHOT) {
        await new Promise(resolve => setTimeout(resolve,3000));
        writeFileSync(process.env.BUNNYHOP_SMOKE_GAME_SCREENSHOT,(await win.capturePage()).toPNG());
      }
      if (mode !== 'live') {
        await win.loadURL('about:blank');
        await checkGameHotkeys(win, { launch, refused: true });
        const refused=await win.webContents.executeJavaScript(`window.bunnyhopClient.getSettings().then(()=>false,()=>true)`);
        if (!refused) throw new Error('untrusted origin gained IPC');
        const cacheRefused = await win.webContents.executeJavaScript(`window.bunnyhopClient.getCachedContent('a'.repeat(64)).then(()=>false,()=>true)`);
        if (!cacheRefused) throw new Error('untrusted origin gained cache access');
        if (!await win.webContents.executeJavaScript(`window.bunnyhopClient.openSkiesFolder().then(()=>false,()=>true)`)) throw new Error('untrusted origin opened skies folder');
        if (!await win.webContents.executeJavaScript(`window.bunnyhopClient.quit().then(()=>false,()=>true)`) || win.isDestroyed()) throw new Error('untrusted origin quit the app');
        await win.webContents.executeJavaScript(`window.__untrustedSkies=[]; window.bunnyhopClient.onCustomSkies(v=>window.__untrustedSkies.push(v)); true`);
        await new Promise(resolve => setTimeout(resolve, 500));
        if (await win.webContents.executeJavaScript('window.__untrustedSkies.length')) throw new Error('untrusted origin got skies');
        if (cssFile) {
          await win.webContents.executeJavaScript(`window.__smokeCss=[]; window.bunnyhopClient.onCustomCss(v => window.__smokeCss.push(v)); true`);
          await new Promise(resolve => setTimeout(resolve, 500));
          if (await win.webContents.executeJavaScript(`window.__smokeCss.length`)) throw new Error('untrusted origin got custom CSS');
        }
        await checkRecovery(win, launch);
        // Back on the game, which registers a benchmark that answers at once (the real one measures 30 s of play).
        await win.loadURL('https://bunnyhop.lol/');
        await win.webContents.executeJavaScript(`window.bunnyhopClient.onBenchmark(r => window.bunnyhopClient.benchmarkResult({map:'bhop_smoke',seconds:r.seconds,frames:900,interval:{avg:3.3,p50:3.2,p99:6.1,max:20},work:{p50:1,p99:2,max:3},hitches:2,graphics:{width:1280,height:720}})); true`);
      }
      const settings = createSettingsWindow();
      settings.webContents.once('dom-ready', async () => {
        try {
          await settings.webContents.executeJavaScript(`(async()=>{
            if (!Object.isFrozen(window.bunnyhopSettings)) throw new Error('missing settings bridge');
            const b=await window.bunnyhopSettings.bootstrap();
            if(b.settings.profile!=='balanced') throw new Error('bad default profile');
            if(${Boolean(cssFile)} && (b.customCss?.name!=='smoke.css' || b.customCss?.error!==null || document.querySelector('#css-file')===null)) throw new Error('custom CSS status missing');
            const runs=await window.bunnyhopSettings.listVault();
            if(!runs.some(r=>r.mapId==='bhop_smoke' && r.timeMs===1234 && r.verified===false)) throw new Error('archive not visible');
            if(!document.querySelector('#settings-form')) throw new Error('settings form absent');
            if(!document.querySelector('#cache-clear') || document.querySelector('#cache-size')?.textContent!=='1 MB') throw new Error('saved maps size missing');
            if(!document.querySelector('#skies-open') || typeof window.bunnyhopSettings.openSkiesFolder!=='function') throw new Error('skies folder action absent');
            if(${mode !== 'live'}) {
              if(!b.benchmark?.ready) throw new Error('benchmark not offered');
              const results=new Promise((resolve,reject)=>{window.bunnyhopSettings.onBenchmarkResults(resolve);setTimeout(()=>reject(new Error('benchmark result missing')),5000);});
              await window.bunnyhopSettings.startBenchmark();
              const list=await results;
              if(list[0]?.frames!==900 || list[0]?.map!=='bhop_smoke' || list[0]?.launch?.profile!=='balanced') throw new Error('benchmark result not saved');
            }
          })()`);
          if (mode !== 'live') {
            const loaded = new Promise((resolve, reject) => { win.webContents.once('did-finish-load', resolve); setTimeout(() => reject(new Error('F10 did not reload the game')), 5000); });
            await settings.webContents.executeJavaScript(`document.querySelector('#reload-game').click()`);
            await loaded;
          }
          if (process.env.BUNNYHOP_SMOKE_SCREENSHOT) {
            await settings.webContents.executeJavaScript(`document.querySelector('#${/^[a-z]+$/.test(process.env.BUNNYHOP_SMOKE_SECTION || '') ? process.env.BUNNYHOP_SMOKE_SECTION : 'performance'}').scrollIntoView()`);
            await new Promise(resolve => setTimeout(resolve,500));
            writeFileSync(process.env.BUNNYHOP_SMOKE_SCREENSHOT,(await settings.capturePage()).toPNG());
          }
          clearTimeout(deadline);
          process.stdout.write(`electron smoke: ${mode !== 'live' ? 'isolated hotkeys, kiosk, sender validation, ' : ''}trusted game IPC, microphone (audio only), run archive, settings bootstrap, vault${cssFile ? ', custom CSS' : ''}, custom skies (ArrayBuffers, updates, unsubscribe, folder reveal) and benchmark passed\n`);
          await checkQuit(app, win, mode);
        } catch(error) { process.stderr.write(`electron smoke: ${error.message}\n`); app.exit(1); }
      });
    } catch(error) { process.stderr.write(`electron smoke: ${error.message}\n`); app.exit(1); }
  });
}
