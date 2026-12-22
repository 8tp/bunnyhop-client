# Releases

Releases cost nothing: no Apple Developer Program, no Windows code-signing certificate, no paid store. GitHub Actions is off. Every build and check runs on the maintainer's Mac, and only a person publishes.

## How players get it

- **The browser comes first.** bunnyhop.lol is still the zero-install way to play, and nearly every change ships with the website. Keep the client thin so its releases stay rare; each new unsigned Windows file starts its SmartScreen reputation from zero.
- **GitHub Releases** hosts the installers: a per-user Windows installer and a portable zip, DMGs for Apple silicon and Intel, and an AppImage and `.deb` for Linux. The README's [Install](../README.md#install) section covers the one-time Windows and macOS prompts; every release links to it.
- **The client updates itself** where it can: the Windows installer copy and the AppImage, from 0.2.7 on. The zip, the `.deb` and the Mac app get a checked download the player opens. macOS replaces an app only for one with a paid signature. Older clients (0.2.3 to 0.2.6) only show a notice.

Two things must agree before a client installs anything:

1. `bunnyhop-update.json` on the latest GitHub release, signed with the release key. It names every file with its size and SHA-256. A note that's altered, unsigned, or links anywhere but this repository's releases or `bunnyhop.lol/download` is ignored.
2. The switch on bunnyhop.lol, `GET /api/download/desktop/update`, which names the version that is open and to what share of players. No answer means no update.

This is the client's own updater (`electron/updater.mjs`), not electron-updater. That one takes its feed's word for the hash, so whoever can change the release can change what runs, and its Windows signature check needs a paid certificate. It also can't pause a download when a map starts, and adds eight packages to a client that ships none.

## The release key

`npm run release:keygen` made the key pair once, on 2026-10-14. The private key is `~/.config/bunnyhop-client/release-ed25519.pem` (or `BUNNYHOP_RELEASE_KEY`) and is never committed. Installed clients run what it signs, so treat it like the keys to every player's computer.

- **Lock it:** `npm run release:lock-key` puts a passphrase on it. `release:manifest` then asks for it in the terminal.
- **Make a spare:** `npm run release:keygen -- --spare` makes a second key and puts its public half into `electron/update-check.mjs`. Clients built after that accept either. Move the spare's private file to somewhere that isn't this computer.
- **Lost,** with no spare: no later release reaches installed clients, and every player has to download by hand once more.
- **Leaked:** pause updates on the site first. The key alone isn't enough to reach players, since a release also needs write access to this repository and the site's switch, but treat it as urgent. Sign one last release with the good key, or the spare, whose client carries only new keys.

## Cut a release

From a clean, reviewed `main`:

```sh
npm version 0.2.0 --no-git-tag-version       # the tag must be vMAJOR.MINOR.PATCH
npm ci && npm run verify && npm run electron:smoke
npm run electron:pack && npm run electron:packaged-smoke
rm -rf dist/electron
CSC_IDENTITY_AUTO_DISCOVERY=false npm run release:build -- --mac --win --linux
npm run release:manifest -- --notes "One line players see in F10"
git commit -am "Release 0.2.0" && git tag v0.2.0 && git push origin main v0.2.0
npm run release:draft                          # a draft: nothing is public yet
```

`release:manifest` signs `bunnyhop-update.json`, writes `SHA256SUMS`, and stops if the shipped public key would reject its own signature. `release:draft` needs the local tag and uploads only the `Bunnyhop-<version>-*` files plus those two. Clients find their file by its name, so keep the names electron-builder gives them. Electron Builder's `latest*.yml` and `.blockmap` files belong to an updater the client doesn't use, so they stay out.

Before publishing, install the Windows build on a Windows PC and the Linux build on Linux. Try sign-in, input, fullscreen, Discord presence and Join, replay downloads, links, the settings restart and PB screenshots against the live site. Then publish the draft on GitHub. Installed clients see only published releases.

## Open the update

Publishing the release changes nothing yet for 0.2.7 and later: they show "on hold" until the version is opened on the site. The owner does that, signed in at bunnyhop.lol, with `POST /api/admin/desktop-updates`:

| Do | Body |
| --- | --- |
| Start with a tenth of the players | `{"action":"open","version":"0.2.8","rollout":10}` |
| Everyone | `{"action":"open","version":"0.2.8","rollout":100}` |
| Stop, at once | `{"action":"pause"}` (any admin) |

There is no page for it yet. Signed in on bunnyhop.lol, in the browser's console:

```js
await (await fetch("/api/admin/desktop-updates", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "open", version: "0.2.8", rollout: 10 }) })).json()
```

Check for updates in F10 skips the share but not a pause. A change takes a minute to reach everyone; clients look every 6 hours.

**When a release is bad:** pause first. That also stops clients that have downloaded it and not installed it yet. Then ship the old code as a higher version and open that. Clients refuse older versions, so there is no other way back for those that have installed it, except downloading an older installer by hand.

## Try an update for real

```sh
npm run update-test -- build --host 192.168.1.20 --win     # this computer's address on your network; --linux works too
npm run update-test -- serve
```

This makes "Bunnyhop Update Test" 0.2.7 and 0.2.8 in `dist/update-test`, with a key made for them on the spot, and serves them to your own network. The test client has its own folder, settings and sign-in, sits beside the real one, and no real client can see its feed. `release:manifest` refuses to sign these builds. While it serves, type `pause`, `open`, `wrong` (a damaged file), `cut` (a download that breaks off), `fix` or `quit`.

Install 0.2.7 and check that it finds 0.2.8 by itself, stops downloading in a map, installs when you quit and stays closed, comes back after Restart to update, and keeps its settings.

A release that needs new game hooks ships after the game deploy that adds them.

## Free channels for later

None of these is set up yet. Each needs only an account and review time.

- **itch.io with butler.** Free hosting with delta updates, installs through the itch app without the browser's download warning, and a bhop game there gets found.
- **Microsoft Store.** Individual developer accounts are free. The Store signs what it distributes, so there's no SmartScreen prompt, and it delivers updates. Check Discord's local IPC and `bunnyhop://` links under MSIX first.
- **Scoop, the AUR, Flathub.** Small manifests pointing at the release files and their checksums.
- **SignPath Foundation.** Free Authenticode signing for open-source projects, but it needs CI builds.
- **bunnyhop.lol/download.** A page that picks the right file for your system and shows the prompts. It's already an allowed update link.

## Rules

- Never commit installers, the private key, user profiles or game source.
- Don't call these builds "signed". The Ed25519 note proves a release came from the maintainer; Windows and macOS don't know that key.
- The client never carries a GitHub token, and a private repository can't be an update feed.
