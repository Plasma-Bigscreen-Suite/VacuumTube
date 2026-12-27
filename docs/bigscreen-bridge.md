# Bigscreen Bridge local control

This is the Bigscreen Bridge of
[Plasma-Bigscreen-Suite/VacuumTube](https://github.com/Plasma-Bigscreen-Suite/VacuumTube), a fork of
[shy1132/VacuumTube](https://github.com/shy1132/VacuumTube) that merges upstream continuously. The
patch adds local control without changing Electron's existing per-profile instance lock.

## Interface

On Linux the main process owns
`$XDG_RUNTIME_DIR/bigscreen-bridge/vacuumtube.sock`. The directory is mode 0700,
the socket mode 0600, and both must belong to the current Unix user. The Flatpak
adds only `--filesystem=xdg-run/bigscreen-bridge:create` to its existing permissions.
This does not grant access to the external bridge's configuration or bearer token.

Each connection sends one JSON line, at most 16 KiB, and receives one JSON line.
Every command has a bounded string request `id`. Responses contain the same `id`,
`ok`, and either `result` or `error: {code,message}`. A cache of 128 results makes
retries idempotent; conflicting reuse of an ID fails. Transient readiness/busy
errors are retriable. Mutating commands are serialized while state/focus requests
remain available. Connections, pending commands and idle times are bounded.

```json
{"id":"state-1","command":"get_state"}
{"id":"focus-1","command":"focus"}
{"id":"video-1","command":"open","content_type":"video","content_id":"M7lc1UVf-VE"}
{"id":"playlist-1","command":"open","content_type":"playlist","content_id":"PLBCF2DAC6FFB574DE"}
{"id":"search-1","command":"open","content_type":"search","content_id":"KDE Bigscreen"}
{"id":"pause-1","command":"pause"}
{"id":"play-1","command":"play"}
{"id":"seek-1","command":"seek","position":12}
{"id":"level-1","command":"volume_set","volume_level":0.25}
{"id":"mute-1","command":"volume_mute","muted":true}
{"id":"stop-1","command":"stop"}
{"id":"results-1","command":"list_results"}
```

Video IDs have exactly 11 URL-safe characters; playlist IDs have 10–128. Search
text is limited to 200 characters and excludes control characters. Requests
cannot supply URLs, script, shell commands or configuration fields.

The main process accepts bridge telemetry/acknowledgements only from its current
BrowserWindow and an HTTPS `www.youtube.com/tv` frame. It prefers the frame that
owns the player and invalidates control on navigation, window closure and renderer
loss. A five-second watchdog stops advertising stale player capabilities.

## Tested Leanback behavior

Video and playlist navigation reuse the existing `h5vcc` deep-link listener.
The ordinary YouTube results URL did **not** open search during live testing.
Search instead uses a fixed `searchEndpoint` through VacuumTube's existing
command resolver. Its readiness is advertised separately from the link listener.

Leanback registers its listener before the initial route has settled. Navigation
therefore retries the same fixed request at three-second intervals, bounded to
18 seconds, until the requested route/content is observed. Acknowledgements are
`video_selected`, `playlist_selected` or `search_opened`; unsupported/unconfirmed
navigation returns an explicit error. Search confirmation includes the actual
public query observed in Leanback's search request. Selection is distinct from
successful network playback; follow media state for playback status.

Telemetry uses the actual `.html5-video-player` APIs for ID, position, duration,
state and player output volume. `getVideoData().title` was empty in live Leanback,
so a bounded, read-only cache observes public ID/title fields from responses the
application already parses. It never retains stream URLs, cookies or response
bodies. Thumbnails use the fixed YouTube image host and the validated video ID.

Play/pause/stop/seek are advertised only when the corresponding player method and
state support them. Seek is absolute, finite and bounded by duration. Volume and
mute use the existing volume-control module's controller, shared with keyboard
and casting actions; directly setting player volume would be overwritten by its
100 ms loop. `volume` is the configured level, `muted` is separate, and
`output_volume` is read from the player for verification. Levels are 0–1 with
percent granularity. No next/previous/repeat/queue features are advertised.

### Search results

`list_results` takes no arguments and answers with the videos of the search on screen, at most 12,
in the order of YouTube's response:

```json
{"id":"results-1","ok":true,"result":{"query":"KDE Bigscreen","results":[{"video_id":"M7lc1UVf-VE","title":"Title","channel":"Channel"}]}}
```

It is available while `capabilities` contains `search_results`: the view is `search` and the list
is not empty. Otherwise it answers `unsupported`. The list appears when the search response
arrives, which can be after `search_opened`. `query` is the query of the search request the list
answers. A new search request and leaving the search view clear the list.

The list is read from the first response to the latest search request, after the response
modifiers of the other modules (ads, DeArrow) ran; continuations are ignored. Entries are
`tileRenderer` items of type `TILE_CONTENT_TYPE_VIDEO` with a valid video ID, in shelves and
grids; channels, playlists, Shorts and ad slots are skipped. The query, titles and channels have
no control characters, line separators or bidi controls and at most 200 characters; a title or
channel that is not found is `""`. A response of another shape
gives no list, and the page is not affected.

## Installing on the TV

The TV keeps Flathub's VacuumTube (`rocks.shy.VacuumTube`, system-wide) and runs a user-level
build of it with the bridge: the same files and Electron, with `resources/app.asar` rebuilt from
this fork's `src/`, `assets/` and `locale/`. Everything is per user; nothing needs sudo, and the
app data stays in the same Flatpak application folder.

### Automatic updates

```sh
curl -fsSL https://raw.githubusercontent.com/Plasma-Bigscreen-Suite/VacuumTube/main/bigscreen/update/install.sh | sh
```

This installs `~/.local/bin/vacuumtube-bridge-update` (checked against the latest release's
`SHA256SUMS`) and a systemd user timer that runs it once a day (04:45, or at the next start when the
TV was off). The updater rebuilds whenever either side changes:

- **a new release of this fork**: it follows `releases/latest`, downloads
  `vacuumtube-bridge-<version>.tar.gz` and `SHA256SUMS`, and checks the tarball;
- **a Flathub update of VacuumTube** (another commit of the system installation): it builds the
  same release again on the new files.

The build runs `scripts/build-bridge-asar.cjs` of the release under Flathub's own Electron
(`ELECTRON_RUN_AS_NODE`), so the TV needs no Node.js. `flatpak/install-bridge.sh` then copies
Flathub's files into `~/.cache/vacuumtube-bridge-build`, puts the new archive in, exports it to the
local `bigscreen-vacuumtube` remote and installs it for the user, on the runtime that Flathub's
VacuumTube uses. The updater checks that the installed archive is the one it built.

It never leaves VacuumTube broken:

- An overlay is made for one VacuumTube version: its `package.json` is upstream's, and the build
  refuses (exit status 3) when Flathub has another version or other dependencies. The updater then
  changes nothing, logs `does not support Flathub's VacuumTube <version>` and exits 0; the current
  build keeps running and the next day's run tries again. This happens in the days between an
  upstream release reaching the fork and reaching Flathub, in either order.
- A failed download, checksum, build or install changes nothing or goes back to the previous user
  build (or to Flathub's VacuumTube when there was none), and exits 1 so that systemd retries.
- A running VacuumTube is not restarted: a new build is used the next time it starts.

Run `~/.local/bin/vacuumtube-bridge-update` to update now; the log is
`journalctl --user -u vacuumtube-bridge-update`. `sh install.sh --remove` (or the same
`curl ... | sh -s -- --remove`) disables the timer, removes the updater and its state, and
uninstalls the user build: Flathub's VacuumTube runs again with the same data. Disable
`vacuumtube_control` in the bridge's private configuration if the restored build lacks the hook.

### Development installation

Use the companion bridge repository's `scripts/deploy-vacuumtube.sh` with this checkout. It runs
`scripts/build-bridge-asar.cjs` against the installed archive and `flatpak/install-bridge.sh` with
the result, the same steps as the updater but from a checkout. A checkout for another VacuumTube
version than the installed one is refused; use a full Linux Electron build for that. The automatic
updater replaces such a build with the latest release on its next run; remove it first
(`install.sh --remove`) while developing.

## Releases

Every push to `main` that passes CI is released by the shared CI (`.github/workflows/ci.yml`)
with the files of `bigscreen/update/make-release.sh`: `vacuumtube-bridge-<version>.tar.gz`,
`vacuumtube-bridge-update`, `install.sh` and `SHA256SUMS`. The version follows the conventional
commits since the last release.

Releases start at `v100.0.0`. The fork inherited upstream's tags (`v1.0.0` to `v2.1.0`), and every
upstream merge makes them part of `main`'s history, so continuing from the highest tag would give
the fork releases such as `v2.2.0`, which are upstream's numbers. The release job ignores the `v0`
to `v99` tags in its own clone (the tags in the repository are untouched), so the fork's tags
cannot collide with upstream's. The overlay's version is in the tag and file names only;
`package.json` keeps upstream's version, which is the VacuumTube version the overlay needs.

Upstream's `build-and-release.yml` is unchanged. It runs on `release: created`, and releases made by
the shared CI with `GITHUB_TOKEN` do not start other workflows, so it never runs here.

## Merging upstream

Merge `shy1132/VacuumTube` into `main` with a normal merge pull request. CI keeps passing on
upstream's changes because it never looks at upstream's code:

- Lint (ESLint, ShellCheck), tests and the coverage gate cover only the fork-owned files listed
  below. Upstream's files are tested upstream; a gate over them would fail or need changes on
  every merge.
- The tools are in `bigscreen/tooling` with their own lock file, so upstream's `package.json`,
  lock file and dependencies (including the Electron download) are not used. Dependabot updates
  only `bigscreen/tooling` and the workflows and leaves `build-and-release.yml` alone.
- Conflicts can come from the bridge's small hooks in upstream files (`src/index.js`,
  `xhrModifiers`, `h5vcc`, `volume-control`, `resolveCommandModifiers`); keep both sides there.
- The root `package.json` carries an `overrides` block that upstream does not have: it moves the
  packaging tools' `tar`, `node-gyp` and `minimatch` to patched versions that electron-builder 26
  does not yet allow. Keep it when merging, take upstream's `package-lock.json` and regenerate it
  with `npm install --package-lock-only --ignore-scripts`, then check `npm audit`. Drop an entry
  once upstream's electron-builder depends on a patched version itself. The overlay is not
  affected: it reuses Flathub's installed dependencies and compares only `version` and
  `dependencies`.

After an upstream version bump the next release is refused on the TV until Flathub has the same
version (see above); nothing needs to be done.

## Validation

The fork's tests are in `test/unit` (protocol validation, the controller, metadata, navigation
and player helpers), `test/component` (the controller on a real Unix socket in a temporary
directory, the Electron main-process half and the preload runtime against fake Electron, IPC and
page objects, `scripts/build-bridge-asar.cjs` on real archives, and the shell scripts with fake
`flatpak`, `curl` and `systemctl` in a private HOME) and `test/integration` (a socket client, the
main-process bridge and the preload runtime together over fake IPC; the release files of
`make-release.sh` installed through `install.sh` and the updater, built with the real build
script). Nothing starts Electron, needs a display or touches a real Flatpak installation. Run
them with the tools in `bigscreen/tooling`, which is kept apart from upstream's `package.json`:

```sh
npm ci --prefix bigscreen/tooling --ignore-scripts
node --test 'test/unit/**/*.test.js' 'test/component/**/*.test.js' 'test/integration/**/*.test.js'
```

CI runs each level with c8 and fails below 100% combined line coverage of the fork-owned
JavaScript, listed in `bigscreen/tooling/c8.json`: `src/bridge-control.js`, `src/bridge-electron.js`,
`src/bridge-protocol.js`, `src/preload/modules/bigscreen-bridge.js`,
`src/preload/util/bigscreen-{metadata,navigation,player,runtime}.js` and
`scripts/build-bridge-asar.cjs`. These are all the JavaScript files this fork added; none has
coverage exclusions. The fork's shell scripts (`flatpak/install-bridge.sh`, `bigscreen/update/*`)
are tested by behaviour and checked by ShellCheck. Upstream's own tests (`test/*.test.js`) need
upstream's dependencies and are not run by this CI.

Companion TV scripts
exercise the real Leanback page, existing instance reuse, metadata, video/playlist/
search, playback, volume/mute, authenticated Wayland control and cold launch.
The native smoke test uses a separate `--portable` test profile, then the bridge
smoke test confirms cold launch of the normal profile. Configuration backups are
private under `~/.cache/bigscreen-backups/`. Test playback is stopped afterward.

Live verification applies to the tested Leanback implementation and content.
Future YouTube changes can invalidate capabilities; errors/timeouts are reported
instead of silently opening another window. The patch does not extract secrets,
export playlists/subscriptions, or add YouTube library browsing.
