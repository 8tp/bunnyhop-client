# Changelog

## 0.2.8

- Electron 45.8.3 instead of 45.8.2, for the Chromium security fixes released since: page layout, drawing, animations and stylesheets. Chromium (156.0.8078.159) and Node.js (24.24.0) keep their version numbers.
- Works the same with the game's v0.1.2 update: medals, likes, and the Slow-Mo and TAS styles. Nothing else changes.
- The first version 0.2.7 can get by itself. With the Windows installer or the AppImage it downloads while you're in the menus and installs when you quit. With the Windows zip, the Mac app or the `.deb`, press **Download** in F10 → Client, then **Open**.

## 0.2.7

- **The client updates itself.** With the Windows installer or the AppImage, a new version downloads while you're in the menus and installs when you quit, or at once from **Restart to update** in F10 or on the home screen. It never downloads during a map, and the client never restarts by itself. Your settings, sign-in, vault and saved maps stay. F10 → Client → **Update automatically** turns it off. 0.2.7 itself is one more download by hand.
- **Check for updates** in F10 → Client looks right away and says what it found. The Windows zip, the Mac app and the `.deb` can't replace themselves: there it downloads the right file, checks it, and leaves the last step to you.
- Every update is checked against the release signature when it's downloaded and again right before it's installed. A file that doesn't match is deleted.
- **Closing the window mid-run asks first.** During a timed run, the window's close button, Alt+F4 and Cmd+W used to do nothing at all. Now they ask "Leave the run?", as a browser tab asks "Leave site?". Stay keeps you in the run; Leave closes the client and the run isn't saved. Cmd+Q and Restart in F10 ask the same way, and Stay leaves everything as it was.
- **Exit game closes the client cleanly.** Exit game in the game's menus now closes the client itself, without a second question, and waits a moment for your play time and leaving the server to reach the site.
- **F11 leaves fullscreen again.** On Windows and Linux, F11 and the game's own fullscreen switch did nothing after a fullscreen launch, which is the default. They now give you a window with its own size and place, and the client remembers it.
- **Starting Bunnyhop twice** no longer flashes a second window: the running game comes to the front, also when it was minimized. A `bunnyhop://` link that starts the client opens the game right there, instead of the home page first. Closing the game closes its settings window too.
- **One game at a time.** Play on a page that opened in its own window, such as About or a replay, now goes to the game you already have open and closes that window. It used to start a second game there.
- **When bunnyhop.lol can't be reached** the client says so and keeps trying by itself, then opens the map or server you were going to. A site that didn't answer used to leave a black window.
- **When the page crashes,** Reload opens it where you were, not on the home page. When it hangs for 30 seconds you can wait or reload, and F10 → Client → Reload the game loads it again whenever you like.
- **Discord sign-in has a way back.** Escape asks to return to the game, Alt+Left goes back, and F10 and F11 work there. Links to Discord servers open in your own browser.
- **Saved maps** stay under 10 GB; the ones you haven't played for longest go first. F10 → Client shows their size and can clear them.
- A GPU backend that can't run the game on your computer now offers to go back to Automatic. Direct3D 11 is offered on Windows only.
- On a first launch the client now opens on your highest-refresh display, as the Balanced profile always said it did. Settings you already have stay as they are.
- **Restart in F10** works in the AppImage. It used to close the client and not open it again.
- A blocked run vault folder or a full disk no longer stops the client from starting or loses your settings.
- F10's support report now includes the client's own log of errors, without account details.
- Electron 45.8.2 (Chromium 156.0.8078.159, Node.js 24.24.0) instead of 45.5.0, for the Chromium security fixes released since, including a critical one.
- **New app icon,** the logo bunnyhop.lol got with v0.1.0.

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
