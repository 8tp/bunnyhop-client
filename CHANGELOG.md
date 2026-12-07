# Changelog

## 0.2.7

- **Closing the window mid-run asks first.** During a timed run, the window's close button, Alt+F4 and Cmd+W used to do nothing at all. Now they ask "Leave the run?", as a browser tab asks "Leave site?". Stay keeps you in the run; Leave closes the client and the run isn't saved. Cmd+Q and Restart in F10 ask the same way, and Stay leaves everything as it was.
- **Exit game closes the client cleanly.** Exit game in the game's menus now closes the client itself, without a second question, and waits a moment for your play time and leaving the server to reach the site.
- Electron 45.6.1 (Chromium 156.0.8078.129, Node.js 24.23.0) instead of 45.5.0, for the Chromium, V8, ANGLE, Dawn and Skia security fixes released since (Chrome's November 23 and December 1 updates), 16 of them critical.

## 0.2.6

- Electron 45.5.0 (Chromium 156.0.8078.109, Node.js 24.22.3) instead of 45.3.1, for the Chromium, V8, ANGLE, Dawn, Skia and FFmpeg security fixes released since.
- Works the same with the game's v0.0.44 update: snow and rain, frost on players, and checkpoints that stay after you close the client. Nothing else changes.

## 0.2.5

- **Voice chat.** Hold X to talk in servers and private lobbies, as in the browser. Before, the client could only listen. Only the game page on bunnyhop.lol gets the microphone, and only sound; the camera and screen capture stay blocked. macOS asks once the first time you talk. Pick your microphone in the game's Settings → Audio → Voice chat, where your microphones now show by name.
- Electron 45.3.1 (Chromium 156.0.8078.96, Node.js 24.22.2) instead of 45.2.2, for the Chromium security fixes released since (Chrome's November 3 and 9 updates), including three critical ones.

## 0.2.4

- Electron 45.2.2 (Chromium 156.0.8078.80, Node.js 24.22.2) instead of 45.1.0, for the Chromium, V8, Skia and Dawn security fixes released since. No other changes; it works the same with the game's v0.0.36 update (Infinite, Backwards, freecam, practice in servers).

## 0.2.3

- **Custom skies folder.** F10 → Client → Open skies folder opens the client's `Skies` folder. Drop skies there (`.hdr`, `.bhsky.json`, or a 2:1 PNG, JPEG or WebP panorama) and they show up in Settings → Graphics → Sky as soon as they're saved. Changes reload automatically; the newest 24 skies are loaded, up to 16 MiB per HDR, 32 MiB per picture and 45 MiB per BHSKY file. Needs the game's v0.0.29 update.
- **Hotkeys off the input path.** F9, F10 and F11 are now caught in the game page itself instead of by the main process reading every key press, so key presses reach the game without a round trip through the main process.
- Electron 45.1.0.

## 0.2.2

- **Custom CSS.** F10 → Client → Custom CSS picks a `.css` file on your computer (or saves a starter file with New…). The game restyles itself with it and reloads it every time you save, so you can edit it in VS Code and watch the change. Only the file's text and name reach the game; files over 256 KB are refused. Needs the game's Custom CSS setting.

## 0.2.1

- Electron 45.0.0 (Chromium 156.0.8078.48, Node.js 24.22.0) instead of 44.0.0: four Chromium versions newer, the same Chromium as current Chrome stable, with every security fix released since. No other changes.

## 0.2.0

- **Discord Join.** On a public server, friends get a Join button on your Discord profile that opens the same server in their client. Private lobbies only with F10 → Discord → Include private lobbies, never in privacy mode. The invite code never appears in your status.
- **Benchmark.** F10 → Performance → Benchmark measures 30 seconds of play and keeps the last 20 results with the settings they ran with.
- With **Uncap the whole browser** on, the game now waits for the GPU before each frame, so frames can't pile up.
- **A new settings window** in the game's own style: sections on the left, switches, a help line for the row under the pointer, and every change saved at once.
- Discord reconnects only when its own settings change.

Join, the benchmark and the GPU wait need the game update from 2026-10-15; with an older game they stay off.

## 0.1.1

- Discord presence is on by default, and turned on once for settings saved by 0.1.0. Turn it off or hide the map in F10; privacy mode still hides everything.
- Smoke tests never connect to Discord.

## 0.1.0

- Competitive no longer uncaps the whole browser; on a fast Windows machine that ran worse than Balanced. It raises the browser, GPU and game processes to Above normal on Windows instead. Saved Competitive settings move over.
- The whole-browser uncap is an experimental switch no profile sets. The client tells the game about it as `browserUncapped`.
- "Prefer the discrete GPU" (on by default) replaces the old experimental GPU flags. High priority became Above normal.
- The map cache hashes files off the main thread.
- A signed update notice replaces electron-updater. Nothing is downloaded or installed for you.
- Free unsigned installers for Windows, macOS and Linux, all built from one Mac, and `scripts/release.mjs` for the key, the signed note, checksums and draft releases.

## Before 0.1.0

- The Electron shell, adapted to Bunnyhop, keeping the game's browser input.
- Settings with display and rendering profiles, diagnostics, screenshots and the run vault.
- PB screenshots tied to the visible results screen.
- Discord presence over local IPC, with map artwork, a logo badge, reconnects and privacy controls.
- The hash-checked map cache.
- Safe downloads, including `.bhr` replays, and checked map, server and replay links.
