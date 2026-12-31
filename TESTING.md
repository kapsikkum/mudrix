# Testing builds

These are **test builds**: debug profile, cut from whatever is on the branch. They are
not releases, the debug builds will not replace an installed Mudrix, and they are rebuilt and thrown away. The
Android release APK is signed with the old app's release key (so it does replace an old install); the installers
themselves stay unsigned. See [docs/SIGNING.md](docs/SIGNING.md).

Builds are produced by GitHub Actions: [.github/workflows](.github/workflows/), explained in
[docs/CI.md](docs/CI.md). Android and Desktop rebuild on every relevant push to `next` (and on
pull requests); Check and iOS run on pull requests and pushes to `main` and `next`; every workflow can be
started by hand from **Actions → the workflow → Run workflow**. Artifacts stay available for
**14 days**; if one expired, re-run the workflow or push again.

## What each artifact is

| Artifact                          | Workflow | What is inside                                                                                                                                                        |
| --------------------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mudrix-android-fdroid-debug`     | Android  | `app-fdroid-debug.apk` (universal, arm64-v8a + x86_64, debug-signed, `fdroid` flavour) and `SHA256SUMS.txt`                                                           |
| `mudrix-android-fdroid-release`   | Android  | `Mudrix-<version>-release.apk` signed with the old release key (package `chat.mudrix.mobile`) + `SHA256SUMS.txt`; only on pushes/manual runs with the signing secrets |
| `mudrix-desktop-Windows-unsigned` | Desktop  | NSIS `*-setup.exe` (per user), `.msi`, `SHA256SUMS.txt`                                                                                                               |
| `mudrix-desktop-Linux-unsigned`   | Desktop  | CEF `.AppImage` and `.deb` (bundled CEF runtime in `usr/lib` / `usr/lib/mudrix`), `SHA256SUMS.txt`                                                                    |
| `mudrix-desktop-macOS-unsigned`   | Desktop  | `.dmg` and a zipped `.app`, plus `SHA256SUMS.txt` (unsigned, **Apple silicon only**)                                                                                  |
| `mudrix-linux-tarball`            | Desktop  | the Linux tarball the Arch, Fedora and Nix packages are built from, with a filled `PKGBUILD` and `.spec`; carries the CEF runtime in `usr/lib/mudrix`                 |
| `mudrix-arch-package`             | Desktop  | the `.pkg.tar.zst` Arch package built with `makepkg` on Arch (`/usr/lib/mudrix` payload, CEF library depends)                                                         |
| `mudrix-fedora-package`           | Desktop  | the `.rpm` Fedora package built with `rpmbuild` on Fedora (`/usr/lib/mudrix` payload; also installable on Bazzite via `rpm-ostree`)                                   |
| `mudrix-flatpak-<version>`        | Flatpak  | `mudrix.flatpak` bundle + SHA-256 (CEF behind Zypak; manual runs and PRs touching the packaging, and on a version tag via Release)                                    |
| `mudrix-desktop-debug-<OS>`       | Desktop  | the raw debug binary, for debugging a crash (on Linux also the runnable `bin/mudrix-desktop` + `lib/mudrix/` tree — see below)                                        |
| `ios-simulator-app`               | iOS      | zipped Simulator `.app` and `bundle-id.txt` (unsigned, arm64, iOS 18+)                                                                                                |
| `ios-screenshots`                 | iOS      | PNGs of the app right after launch, light and dark                                                                                                                    |
| `ios-xcodebuild-logs`             | iOS      | `xcodebuild` logs and `.xcresult` bundles                                                                                                                             |
| `mudrix-web-dist`                 | Check    | a static build of the web app; serve it, no toolchain needed                                                                                                          |

`<OS>` in `mudrix-desktop-debug-<OS>` is `Windows`, `Linux` or `macOS`. The installers only exist
when the Desktop workflow bundled (the default); a manual run with the `bundles` input set to
`false` uploads the raw binary and nothing else.

Not in these builds: Windows/macOS code signing and notarisation, push notifications through Google (the `gplay`
Android flavour is not built), any store metadata, and device-signed iOS (Simulator only). The Android release APK is
signed with the old release keystore, and desktop updater artifacts with the old minisign key, when the CI secrets are
present; the desktop app does not self-update from these test builds.

## Getting the builds

You need `gh`, signed in to an account that can read the repository (`gh auth login`).

```sh
# What ran last, newest first
gh run list -R kapsikkum/mudrix -b next -L 30

# The newest successful run of one workflow
gh run list -R kapsikkum/mudrix -w android.yml -b next -L 30 \
  --json databaseId,conclusion --jq 'map(select(.conclusion=="success"))[0].databaseId'
```

Then download by run id, into `builds/`:

```sh
gh run download <run-id> -R kapsikkum/mudrix -n mudrix-android-fdroid-debug      -D builds/android
gh run download <run-id> -R kapsikkum/mudrix -n mudrix-desktop-Windows-unsigned  -D builds/windows
gh run download <run-id> -R kapsikkum/mudrix -n mudrix-desktop-Linux-unsigned    -D builds/linux
gh run download <run-id> -R kapsikkum/mudrix -n mudrix-desktop-macOS-unsigned    -D builds/macos
gh run download <run-id> -R kapsikkum/mudrix -n ios-simulator-app                -D builds/ios
gh run download <run-id> -R kapsikkum/mudrix -n ios-screenshots                  -D builds/ios
gh run download <run-id> -R kapsikkum/mudrix -n mudrix-web-dist                  -D builds/web
```

`gh run watch <run-id>` follows a run. The browser UI works too: the run page has the artifacts at
the bottom. Every installer artifact carries a `SHA256SUMS.txt`; check one with
`sha256sum -c SHA256SUMS.txt` (Linux), `shasum -a 256 -c SHA256SUMS.txt` (macOS) or
`Get-FileHash` (Windows).

---

## Android (APK)

```sh
adb install -r builds/android/app-fdroid-debug.apk
# or, if it is already installed and the version went down:
adb install -r -d builds/android/app-fdroid-debug.apk
adb shell monkey -p chat.mudrix.mobile.test -c android.intent.category.LAUNCHER 1
```

Without `adb`: copy the `.apk` to the phone, open it, allow "install unknown apps" for the file
manager or browser, then install. It shows up as **Mudrix** and installs **next to** a release
Mudrix (that is what the `.test` id suffix is for), so both can be on the phone at once.

- Needs Android 8.0+ (`minSdk` 26). The APK is large (hundreds of MB) because it carries both ABIs
  and debug info.
- It is signed with the throwaway debug key: never a release.
- The `fdroid` flavour has no Firebase, so notifications use the keepalive path instead of FCM.
  Expect them to be delayed or missing when the app is force-stopped; that is not a bug.
- On an emulator it runs as x86_64 - no extra setup.

## Windows (installer)

1. Unzip `mudrix-desktop-Windows-unsigned`, run `Mudrix_<version>_x64-setup.exe`.
2. Windows SmartScreen says "Windows protected your PC" - click **More info → Run anyway**. There
   is no code-signing certificate, so every build does this.
3. The installer is per-user (no admin prompt), installs into `%LOCALAPPDATA%` and adds Start Menu
   entries. Uninstall from **Settings → Apps**.
4. The `.msi` is the alternative if the exe is blocked by policy.
5. WebView2 must be present (Windows 11 has it; the installer pulls the bootstrapper if not).

Your settings and session survive uninstalling and reinstalling - they live in the app's data
directory, not in the install directory.

## macOS (dmg / app)

1. Unzip `mudrix-desktop-macOS-unsigned`, open the `.dmg`, drag **Mudrix** to Applications.
2. First launch: macOS blocks it ("cannot be opened because the developer cannot be verified").
   Either right-click the app → **Open** → **Open**, or:

   ```sh
   xattr -dr com.apple.quarantine /Applications/Mudrix.app
   ```

3. The build is **arm64 only** (Apple silicon). On an Intel Mac it will not start.
4. If you prefer the zipped `.app`: unzip it with `ditto -x -k <file>.zip .` (Finder's unzip loses
   the executable bits and the app will not start), then drag it to Applications.

## Linux (AppImage / deb / distro packages / Flatpak)

These Linux artifacts are CI test builds with the bundled CEF runtime, from the integration branch —
not published releases. Builds from before the switch to CEF are WebKitGTK builds and still need
`webkit2gtk-4.1`; CEF builds do not.

```sh
chmod +x Mudrix_<version>_amd64.AppImage    # the exec bit is lost in the download
./Mudrix_<version>_amd64.AppImage

# or
sudo apt install ./Mudrix_<version>_amd64.deb

# or, from the other Desktop artifacts:
sudo pacman -U mudrix-bin-*.pkg.tar.zst        # Arch (makepkg --nodeps only builds it)
sudo dnf install ./mudrix-*.x86_64.rpm         # Fedora (rpm-ostree install ./mudrix-*.rpm on Bazzite)
flatpak install --user ./mudrix.flatpak        # Flatpak bundle
```

The AppImage bundles CEF (and the media framework) under `usr/lib`; the deb, Arch, Fedora and Nix
packages install it under `/usr/lib/mudrix` (`$out/lib/mudrix` for Nix) beside the binary's
`$ORIGIN/../lib/mudrix` lookup, and list the system libraries CEF links or dlopens (`libnss3`,
`libnspr4`, `libgbm1`/`mesa-libgbm`, `libasound2`, `libgtk-3-0`, `libxkbcommon0`/`-x11-0`,
`libatk-bridge2.0-0`, `libcups2`, `libxcomposite1`/`libxdamage1`/`libxfixes3`/`libxrandr2`,
`libpipewire-0.3-0`, tray and GStreamer packages — see `docs/BUILDING.md`). GStreamer provides
native video previews; CEF handles playback. The
CI Nix build uses the branch's tarball (CEF bundled); `nix build .#mudrix` without
`MUDRIX_TARBALL` fetches the currently published tarball, which predates CEF.

Ubuntu 23.10 and later allow Chromium's sandbox only to programs with an AppArmor profile. The deb
installs one (`/etc/apparmor.d/mudrix-desktop`), so the app opens from `/usr/bin`. An AppImage or an
unpacked tarball cannot, and shows a dialog that points to the deb and the Flatpak. Don't get around
it by turning the sandbox off.

The raw Linux artifact is not just the binary: unzip it and run `bin/mudrix-desktop` (a copy beside
`lib/mudrix/*`), `chmod +x` first if the download dropped the exec bit. The bare binary at the
artifact root resolves `libcef.so` from `../lib/mudrix` and will not start there on its own.

Updates differ by format. Signed native releases use Tauri's updater. In a Flatpak, use
**Settings → About → Update now** to ask the portal to install from the installed remote and branch.
Wait for completion, quit Mudrix, then reopen it externally. If the portal refuses, use the software
centre or target an explicit branch ref with `flatpak update chat.mudrix.desktop//stable` or
`flatpak update chat.mudrix.desktop//next`. Disposable QA builds use a separate app ID
(`chat.mudrix.qa.CefZypak`; see [packaging/flatpak/README.md](packaging/flatpak/README.md)). Arch,
Fedora and Nix installs update through their system package manager.

The stock CEF distribution lacks H.264/AAC support. Use the generated fixtures in
`docs/CEF_CODECS.md` to check a codec-enabled build.

## iOS (Simulator)

Needs a Mac with Xcode 26 (or whichever Xcode `ios.yml` used; the run log's `versions.log` says) and
an iOS 18+ Simulator runtime. The build is arm64, so an Apple-silicon Mac.

```sh
unzip builds/ios/*-simulator-*.zip -d builds/ios/app
open -a Simulator
xcrun simctl boot "iPhone 16" || true
open -a Simulator                    # makes the window visible
xcrun simctl install booted "builds/ios/app/<Target>.app"
xcrun simctl launch booted "$(cat builds/ios/bundle-id.txt)"
```

Or drag the `.app` from Finder onto the Simulator window. The `.app` is unsigned: the Simulator
does not care, and `codesign --force --deep --sign - <app>` fixes it if `simctl install` complains.

The `.app` on disk is named after the Xcode target, which is not necessarily "Mudrix": take the
name from the zip. The bundle id to launch is in `bundle-id.txt`.

Screenshots of a fresh launch (light and dark) are in the `ios-screenshots` artifact, so you can
check the first screen without booting anything.

## Web (one command)

Prerequisites once: Node 22+, Rust via [rustup](https://rustup.rs), and `wasm-pack`
(`cargo install wasm-pack`, or the platform package).

```sh
npm ci
npm run dev:web        # builds the wasm core in the dev profile, then serves the app
```

Open <http://localhost:5180>. Hot reload works; edits under `crates/core` need another
`npm run core:web:dev` (the dev server keeps running).

Without a toolchain: download the `mudrix-web-dist` artifact and serve it (the SPA fallback
matters for deep links):

```sh
npx serve -s builds/web -l 5180
```

`npm run build` makes a production build in `apps/web/dist/`; `npm run preview:web` serves that
(vite's preview port, 4173 by default).

---

## A local homeserver to test against

`tools/test-server` starts a throwaway Matrix homeserver (tuwunel) with LiveKit, a token service
and seeded people, rooms and fixtures. It needs Docker or Podman and Node 22+; see
[tools/test-server/README.md](tools/test-server/README.md) for the details and the parity checks it
exists for.

```sh
npm run test-server          # start; writes tools/test-server/.generated/env.json
npm run test-server:seed     # accounts, rooms, spaces, fixtures
npm run dev:web              # the web app, http://localhost:5180

npm run test-server:down     # stop, keep the database
npm run test-server:reset    # stop and delete everything it made
```

Print the address to sign in to:

```sh
node -e "console.log(require('./tools/test-server/.generated/env.json').homeserver)"
```

Then open `http://localhost:5180/welcome/<that address>` and sign in. Every account's password is
`mudrix-test-password`:

| Account | What it is for                                                |
| ------- | ------------------------------------------------------------- |
| `ash`   | the viewer: owns the rooms, reads and marks unread            |
| `juno`  | the other side: sends messages, mentions, thread replies, DMs |
| `theo`  | a DM, and the missing-avatar placeholder                      |
| `mira`  | cosmetics and a rich timeline                                 |
| `wren`  | cosmetics, a second member in the mention/quiet rooms         |
| `sable` | a DM whose other member left                                  |

Point the other builds at it:

- **Desktop / iOS Simulator:** same sign-in URL; `localhost` on the Mac is the same machine.
- **Android emulator:** `npm run test-server:forward` (6167, 8090, 7880, 7881), then sign in to
  `http://10.0.2.2:6167`. Start the stack with `MUDRIX_TEST_MEDIA_HOST=10.0.2.2` if you want calls
  to work.
- **USB phone:** `npm run test-server:forward` plus `adb reverse tcp:6167 tcp:6167` (and 8090,
  7880, 7881), then sign in to `http://localhost:6167`.
- **Calls** need Caddy's local CA trusted (the README has the `podman cp` / `docker cp` command),
  or skip them: the checks below that matter most do not need calls.

---

## Manual checklist

Run through this once per platform per build worth keeping. Tick what works, note the build
(artifact name + run id) in anything you report. The scenarios in
[tools/test-server/README.md](tools/test-server/README.md) say exactly what to send and what to
expect; the ids below point at them.

### First run and account

- [ ] Cold start shows the launch screen then the welcome screen, no white flash, no crash
- [ ] Sign in with password against the local server
- [ ] Sign in with a wrong password: a readable error, no stuck spinner
- [ ] Sign out, sign back in: the session is restored, no re-login needed after a restart
- [ ] Register a new account (if the server allows it)
- [ ] Sign-in via SSO / QR code, if the homeserver offers it

### What the seeded server is for

- [ ] [R8](tools/test-server/README.md#r8---which-rooms-count-as-direct-messages): the three seeded
      DMs are under People (including the one whose other member left), the two two-person rooms
      that are not DMs stay in the room list, and `m.direct` lists exactly three users
- [ ] [N4](tools/test-server/README.md#n4---unread-and-mention-counts-across-rooms-and-threads):
      badges and the mention marker match the fixture table, join/leave/call events add nothing,
      "mark unread" puts one item back, and the thread lives in Inbox → Threads, not on the room
- [ ] [R10](tools/test-server/README.md#r10---space-hierarchy-load-time-and-behaviour): Parity Space
      fills in completely within about two seconds, expanding a category is instant, and a second
      visit comes from the cache with no new hierarchy request

### Feature scenarios (S1-S9)

Each one is a full script in
[tools/test-server/README.md](tools/test-server/README.md#feature-scenarios-s1-s9); these are the
headlines.

- [ ] [S1](tools/test-server/README.md#s1---send-edit-delete-react-and-reply): send, edit, delete,
      react, reply and quoted previews
- [ ] [S2](tools/test-server/README.md#s2---threads): threads, thread list, thread unread vs room
      badge
- [ ] [S3](tools/test-server/README.md#s3---uploads-image-video-or-file-voice): image, video, file
      and voice uploads, progress and reload
- [ ] [S4](tools/test-server/README.md#s4---search-room-global-paging): room search, global search,
      paging (36 matches over two pages)
- [ ] [S5](tools/test-server/README.md#s5---inbox-mentions-threads-mark-read): Inbox mentions,
      threads, mark all read, saved messages
- [ ] [S6](tools/test-server/README.md#s6---notifications-web-android-mentions-mute): web and Android
      notifications, mention vs plain, mute, focus rules
- [ ] [S7](tools/test-server/README.md#s7---calls-start-join-leave-mute-participants): calls: join,
      mute, leave, last-one-out countdown, second device, decline
- [ ] [S8](tools/test-server/README.md#s8---cosmetics-nameplate-decoration-banner-packs): nameplates,
      decorations, banner, pack switch
- [ ] [S9](tools/test-server/README.md#s9---settings-sync-between-web-and-android): settings sync
      between web and Android, and what stays device-only

### Rooms and timeline

- [ ] Room list loads with names, avatars, last message and timestamp
- [ ] Open a room: history loads, scrolling up loads older messages
- [ ] Send a message; it appears immediately (no reload) and arrives on a second client
- [ ] Received message from `juno` appears without a manual refresh
- [ ] Edit a message, redact a message, both reflected on the other client
- [ ] Reply, thread reply; the thread opens and its reply count is right
- [ ] React with an emoji; reaction shows and is removed again
- [ ] Send an image, a video and a file (attachment picker, drag-and-drop, paste where supported)
- [ ] Open an image: full-screen viewer, zoom, save/download
- [ ] Voice message: record, send, play
- [ ] Mentions (`@ash`) render as a chip and show up under Inbox → Mentions
- [ ] Unread badges and the mention marker match reality; opening a room clears it
- [ ] "Mark unread" from the room list puts one item back
- [ ] Link previews resolve; clicking a link opens the system browser
- [ ] Search finds a message in the room and across rooms
- [ ] Emoji picker, GIF picker (if a key is configured), sticker/custom emoji
- [ ] Message layouts: Modern (left-aligned, 15 sp, a warning shield only where a message needs one), Bubble (media
      edge-to-edge with the time in a pill, emoji-only messages without a bubble, warnings inside the bubble) and Compact
- [ ] Delete a message: a confirmation dialog appears first
- [ ] Threads: the All / My threads filters, and Back from a thread opened from a message returns to the room
- [ ] DM screen sort sheet (Android and iOS): most recent / newest / oldest / categorised; the list reorders
      immediately and the choice survives a reload and reaches the other app
- [ ] Pinning a DM (long-press / context menu) puts it in a Pinned section at the top; unpinning returns it
- [ ] Favourites get their own section, and turning "Separate rooms and direct messages" off merges the two lists

### People, spaces, settings

- [ ] Direct messages appear under People, including one where the other member left
- [ ] A two-person room that is not a DM stays in the room list
- [ ] Space rail: open a space, its categories and rooms are complete; re-opening is instant
- [ ] Space settings: room-list style (Matrix/Modern), auto-join, banner preset and an uploaded banner image
- [ ] Invite someone to a room; the invite arrives on the other client and can be accepted
- [ ] Room settings: name, topic, avatar, addresses, publish to the directory, notifications, leave room
- [ ] Room settings → Widgets lists a room's widgets (mobile opens them outside the app)
- [ ] Profile: display name, avatar, status/presence change and show on the other client
- [ ] Home: no greeting card; friends playing or listening to something appear under the friends heading; the
      search tip mentions the search icon on phones and Ctrl K on the desktop
- [ ] Settings: theme (light/dark/system), accent, message layout, font size; all apply immediately
- [ ] Settings → Cosmetics: the packs switch, Select Packs and the subscribed lists; Account → Profile cosmetics:
      pick each kind and upload your own picture (it becomes a custom cosmetic in the personal pack)
- [ ] Switch language; the UI changes without a restart
- [ ] Notifications: message from `juno` with the app in the background / closed
- [ ] Encryption: a room with E2EE sends and receives, and session verification works
- [ ] A status with Do Not Disturb survives setting the status text; it expires at the time you set

### Calls

- [ ] Join a voice room; the other side hears you
- [ ] Start a video call; camera and microphone toggles work
- [ ] Screen share (desktop and web), stop sharing
- [ ] Leave the call; the tile disappears for everyone
- [ ] On a server without MSC4140 delayed events (the local tuwunel), the call stays connected past a minute
- [ ] The connection stats sheet opens from the call's ⋯ menu; the soundboard plays for everyone

### Platform specifics

- [ ] **Web:** reload on a deep link (`/room/...`) works; browser back/forward behave; a second tab
      does not break the session
- [ ] **Windows:** tray icon, close-to-tray, unread badge on the taskbar, `matrix:`/`mudrix:` deep
      link opens the app, quit from the tray
- [ ] **macOS:** menu bar, dock badge, deep link, quit with the window closed, traffic-light spacing
- [ ] **Linux:** AppImage starts from a different directory (CEF bundled in `usr/lib`, Chromium
      sandbox active — no `--no-sandbox` needed); deb menu entry (`chat.mudrix.desktop`); the raw
      artifact's `bin/mudrix-desktop` starts beside `lib/mudrix/`; Wayland and X11; screen share
      offers the PipeWire portal source; Flatpak launches behind Zypak and only installs from its
      remote after an explicit click. Check that 100% stays busy until `Done` and reopen externally.
- [ ] **Linux (stock Ubuntu 24.04 or later):** the installed deb opens from the app menu and
      `sudo aa-status` lists `mudrix-desktop`; the AppImage shows the sandbox dialog in the system's
      language, with a working Close button; removing the package removes the profile
- [ ] **Linux (KDE, Wayland):** with the window closed to the tray, a message from another account
      shows a banner and plays its sound; clicking the banner opens the room
- [ ] **Window buttons (Windows, Linux):** Settings > Desktop > Window buttons switches between the
      Windows, KDE and macOS styles at once; "System frame" brings the window manager's title bar
      back; the default is Windows on Windows and KDE on Linux; the window still drags, resizes and
      maximises on double-click in every style (the setting is hidden on macOS). Which backend runs
      is chosen from this setting at startup. With the pinned `cef-custom-152.0.6-wayland` archive,
      custom styles and System both prefer native Wayland when offered: a custom start
      draws the app's buttons and drags via CEF's CSS drag regions, a System start uses the
      compositor frame. Fallback builds launch custom styles on X11/XWayland (the Flatpak grants
      `--socket=x11` unconditionally beside `--socket=wayland` for this and the escape below),
      prefer native Wayland for System, and force a custom style onto native Wayland with
      duplicates suppressed on Wayland-only sessions. On native Wayland the frame is fixed at
      creation: style changes apply after restart (the selector stays enabled and shows the
      stored setting), and switching to System on a custom-start window keeps the drawn buttons
      until then. `MUDRIX_WAYLAND=0` with a `DISPLAY` forces X11 (see `packaging/flatpak/README.md`).
- [ ] **Android:** back gesture at the room list, rotation, notification tap opens the room, share
      sheet target, battery/doze behaviour for notifications
- [ ] **iOS Simulator:** share extension appears in Photos/Safari, notification service extension
      renders a preview (needs a push), the app survives backgrounding

---

## Reporting

Include: platform and version, artifact name, run id (or the link), what you did, what happened,
what you expected, and a screenshot if it is visual. Logs help: desktop and Android write to the
console, and the iOS `ios-xcodebuild-logs` artifact has the build logs.
