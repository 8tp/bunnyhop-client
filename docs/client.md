# How the client works

The client is a small Electron shell around [bunnyhop.lol](https://bunnyhop.lol). It loads the live site in a sandboxed window and adds a few things a browser tab can't do: pick a display and GPU, talk to Discord, keep files on disk, and open `bunnyhop://` links.

One rule shapes all of it: **the client never changes gameplay.** Input, physics, replays and run verification are the browser game's own. A run in the client counts exactly like a run in the browser.

## Settings

Press <kbd>F10</kbd> in the game to open the settings window. Every change saves at once. Changes to the window or rendering show a restart bar; restart from there when you're ready.

### Profiles

A profile sets the window and rendering options together. Change any of them by hand and the profile becomes Custom.

| | Balanced | Competitive | Compatibility |
| --- | --- | --- | --- |
| Window | Fullscreen | Fullscreen | Windowed |
| Highest-refresh display | Yes | Yes | No |
| Discrete GPU | Yes | Yes | No |
| Process priority (Windows) | Normal | Above normal | Normal |

Balanced is the default. Competitive raises the browser, GPU and game processes to Above normal on Windows, which keeps background apps from taking their time.

No profile uncaps the frame rate. To draw past your refresh rate, turn on **Exceed monitor FPS** in the game's own Graphics settings, which paces frames on the GPU.

### Other options

- **Display.** Primary, highest refresh, or a specific monitor.
- **GPU backend.** Automatic, Direct3D 11 (Windows), Vulkan or OpenGL. Leave it on Automatic unless the game fails to start or stutters. If the game can't draw with the one you picked, the client offers to restart with Automatic.
- **Force 100% scale.** Renders at 1:1 whatever the system's display scale is.
- **Uncap the whole browser.** Experimental. It lifts the frame limit for the menus and compositor as well, and often feels worse than Exceed monitor FPS. While it's on, the game waits for the GPU before drawing each frame, so frames can't pile up.

### Fullscreen

<kbd>F11</kbd> switches between fullscreen and a window, and so does the fullscreen switch in the game. The window keeps the size and place you gave it. A launch with `--kiosk` stays fullscreen.

### Launch options

These apply to one launch and are never saved:

```text
--windowed  --fullscreen  --kiosk
--uncap  --no-uncap
--discrete-gpu  --no-discrete-gpu
--settings      open the settings window at launch
```

## Discord

The client shows what you're doing on your Discord profile: the map, whether you're in a run, paused or watching a replay, and how long you've been at it. It talks to the Discord desktop app over its local connection and reconnects if Discord starts late or restarts.

- **Map name and artwork** can be turned off; then your status just says Bunnyhop.
- **Friends can join.** On a public server, your profile gets a Join button. A friend who presses it lands on the same server in their own client. If their client is closed, Discord can start it.
- **Include private lobbies** extends Join to your private lobbies. It's off by default, because anyone who can see your status could then get in. The lobby's invite code never appears in your status.
- **Privacy mode** hides all Discord activity, whatever the other switches say.

Your status never carries anything else from the game: no account details, no chat, no links other than bunnyhop.lol and its map thumbnails.

## Run vault

Every finished run is saved on your computer as a small summary: the map, style, time, whether it was a personal best, and whether the server verified it. The settings window lists the most recent ones.

- **Screenshot personal bests** saves a picture of the results screen whenever you set a PB.
- <kbd>F9</kbd> saves a picture of the game window wherever you choose.
- Replays stay in the game. Download them from the replay viewer as usual.

The vault keeps at most 5,000 summaries and 1 GB of screenshots, removing the oldest first.

## Benchmark

**F10 → Performance → Benchmark → Start** measures 30 seconds of play on the map you're on. Menus, pauses and replays don't count. The result shows the average FPS, the median and 99th-percentile frame times, and the number of hitches (frames more than twice as slow as the median), next to the profile, resolution and refresh rate it ran with.

Run it after each change you want to compare. The last 20 results are kept.

## Custom skies

**F10 → Client → Open skies folder** creates and opens the `Skies` folder inside the client's user data directory. Drop `.hdr` (Radiance HDR) or `.bhsky.json` files there; with a supporting game update, they appear in **Settings → Graphics → Sky**. The game receives the current list when it subscribes, then updates about 300 ms after folder changes.

The newest 24 files by modification time are loaded. HDR files can be at most 16 MiB and BHSKY files at most 45 MiB; unsupported HDR data, oversized files, unreadable files and files beyond the 24-sky limit show an error. Other file extensions, dot-files and symlinks are ignored. Only file names, metadata and bytes reach the game; local paths stay in the client. Unchanged files are cached in memory.

## Custom CSS

**F10 → Client → Custom CSS** restyles the game's menus and HUD with a `.css` file of your own. **Choose…** picks a file, **New…** saves a starter file and uses it. The game loads the file and reloads it each time you save, so you can keep it open in an editor and watch your changes. **Stop using** turns it off.

The client hands the game the file's text and name and nothing else: no images, no other files, never the folder it's in. The game checks the CSS itself before applying it. Files over 256 KB are refused. If the file is moved or deleted, the game goes back to its own look until it comes back.

## Map cache

Maps and their shared textures, models and sounds are kept on disk after the first download, so later loads, even after a restart, read them from there. Every file is checked against its SHA-256 hash when it's saved and again when it's read; a damaged file is thrown away and downloaded again.

The cache fills only with what you play. It holds up to 10 GB; past that, the maps you haven't played for longest go first. It skips files over 512 MB and stops writing when the disk would have less than 512 MB free. **F10 → Client → Saved maps** shows its size, and **Clear** empties it.

## Closing mid-run

During a timed run, closing the window (its close button, Alt+F4, Cmd+W), quitting (Cmd+Q) or restarting from F10 asks "Leave the run?" first, as a browser tab asks "Leave site?". Stay keeps you in the run; Leave closes and the run isn't saved. Exit game in the game's menus asks its own question and then closes the client without a second one.

## When something goes wrong

- **bunnyhop.lol can't be reached**, answers with an error, or hasn't answered after 10 seconds: the client says so, tries again every few seconds, and opens the page you were going to as soon as it can.
- **The page crashes:** Reload opens it again where you were. After a second crash within a minute it opens the home page.
- **The page hangs** for 30 seconds: the client asks whether to wait or reload.
- **Anything else:** F10 → Client → **Reload the game** loads the page again, like Reload in a browser.

## Signing in with Discord

Discord's sign-in page fills the game window for a moment. <kbd>Esc</kbd> asks whether to go back to the game and <kbd>Alt</kbd>+<kbd>←</kbd> goes back at once; <kbd>F10</kbd> and <kbd>F11</kbd> work as in the game. Any other link to Discord opens in your own browser.

## Links

Installed copies open these links:

```text
bunnyhop://map/bhop_example
bunnyhop://server/public-room-id
bunnyhop://replay/run-id
bunnyhop://open?url=https%3A%2F%2Fbunnyhop.lol%2F
```

Every link is checked first, and `open` only accepts a bunnyhop.lol address. Opening a link takes the game window to it, which ends a run in progress. Only one copy of the client runs at a time: a link, or starting the client again, brings the running game to the front.

## Voice chat

The game's push-to-talk voice chat (hold X in a server) works in the client. Only the game page on bunnyhop.lol may use the microphone, and only for sound: the camera, screen capture, location, notifications and every other site stay blocked. The game opens the microphone only while you hold the talk key. The client doesn't ask a second time; your system does once: macOS asks the first time you talk (System Settings → Privacy & Security → Microphone turns it back on), and Windows follows Settings → Privacy & security → Microphone → Let desktop apps access your microphone. Pick the microphone in the game's Settings → Audio → Voice chat.

## Downloads

Replays (`.bhr`), images, videos and settings exports the game offers to download open a save dialog, so you choose where every file goes. Executables and other unknown file types are refused.

## Updates

The client looks for a new version 20 seconds after it starts and every 6 hours while it's open. **F10 → Client → Check for updates** looks at once and always answers: up to date, found and downloading, ready, on hold, or what went wrong.

What happens next depends on the copy you have:

| Copy | |
| --- | --- |
| Windows installer, AppImage | Updates itself |
| Windows zip, Mac, `.deb`, an AppImage in a folder you can't write to | **Download** in F10 gets the right file and checks it, then **Open** shows it (on a Mac, opens it). You do the last step |

**How it updates itself.** The new version downloads while you're in the menus or the window is minimized, at 4 MB/s at most. Entering a map stops the download; back in the menu it goes on where it stopped. When it's done, one line in F10 and on the home screen says so. It installs when you quit, or at once with **Restart to update**, which opens the client again afterwards. The client never restarts by itself, and opens no window to tell you. On Windows the install takes a few seconds after the client has closed; started in that moment, the client asks you to open it again shortly.

Settings, sign-in, the vault, skies and saved maps are not in the program's folder, so an update doesn't touch them.

**Switching it off.** With **Update automatically** off, the client only tells you: a line in F10 and on the home screen, and with **Update notices** on, one notification, never during a run. **Download** in F10 still gets and installs a version when you want it.

**What it checks.** The release note names each file, its size and its SHA-256, and is signed with the release key; the client carries the public half. A note with a wrong signature, an older or equal version, a file for another system, or a download that doesn't match is refused, and the file deleted. Signature and file are checked again right before the install. Downloads wait in `updates` in the client's data folder, which other accounts on the computer can't write to. bunnyhop.lol can also put a version on hold; then nothing downloads or installs until that's lifted.

**When it fails,** your version stays as it is. The client tries again later by itself. After two installs that didn't take, it stops trying that version and offers the download in your browser.

## Files on disk

| | Windows | macOS | Linux |
| --- | --- | --- | --- |
| Settings | `%APPDATA%\Bunnyhop\client-settings.json` | `~/Library/Application Support/Bunnyhop/client-settings.json` | `~/.config/bunnyhop/client-settings.json` |
| Vault | `%APPDATA%\Bunnyhop\vault` | `~/Library/Application Support/Bunnyhop/vault` | `~/.config/bunnyhop/vault` |
| Map cache | `%APPDATA%\Bunnyhop\content-cache` | `~/Library/Application Support/Bunnyhop/content-cache` | `~/.config/Bunnyhop/content-cache` |
| Updates | `%APPDATA%\Bunnyhop\updates` | `~/Library/Application Support/Bunnyhop/updates` | `~/.config/Bunnyhop/updates` |
| Log | `%APPDATA%\Bunnyhop\logs` | `~/Library/Application Support/Bunnyhop/logs` | `~/.config/Bunnyhop/logs` |

On Linux, `XDG_CONFIG_HOME` replaces `~/.config` for the settings and vault.

The vault holds run summaries (`runs/`), PB screenshots (`captures/`), support reports (`reports/`), benchmark results (`benchmarks.json`) and `status.json`, a small file with what you're doing right now. F10 → Run vault → Open folder takes you there. None of it leaves your computer; your account and runs go to bunnyhop.lol exactly as they do in the browser.

## Support reports

F10 → Client → Diagnostics shows the client version, displays, GPU and the settings this launch runs with. Export saves the same as a file to attach to a bug report, with the last 200 lines of the client's log: page and GPU crashes, failed loads and errors. Neither holds account details, and the log stays under 512 KB. It describes your setup; it doesn't measure input latency.
