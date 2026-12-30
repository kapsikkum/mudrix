# Releasing Mudrix

Adapted from the release notes of the old `mudrix-web`, `mudrix-desktop` and `mudrix-mobile` repositories. This
repository is a single repo for all apps. **Pushing a `v*` tag publishes a release**: `release.yml` builds the signed
desktop installers, the signed Android APK, the unsigned iOS IPA and the Flatpak on that tag, assembles the assets,
and creates the GitHub release with the notes in `whatsnew/`. The web client is published separately by
`pages.yml`. This file says what that pipeline does and how to run the pieces by hand when it cannot.

## State of CI

- GitHub Actions workflows live in `.github/workflows/` (`check.yml`, `android.yml`, `ios.yml`, `desktop.yml`,
  `flatpak.yml`, `release.yml`, `branding-gate.yml`, `pages.yml`). All but `pages.yml` and `release.yml` check the
  code and build test builds. A release-profile `desktop.yml` run and an `android.yml` run **started from the version
  tag** sign with the old apps' keys; every other run — a branch push (including `next`), a debug
  build, a pull request — is unsigned. Only `release.yml`, on a `v*` tag, publishes a GitHub release; `pages.yml`
  publishes the web client. `desktop.yml` also builds Arch, Fedora and Nix packages (from the Linux tarball,
  unsigned, nothing published; see [docs/BUILDING.md](docs/BUILDING.md#distribution-packages)).
  [docs/CI.md](docs/CI.md) describes every workflow, [TESTING.md](TESTING.md) what to do with the builds. Signing is
  in [docs/SIGNING.md](docs/SIGNING.md).
- A release is published by `release.yml` on the version tag. It calls `desktop.yml` with `profile=release`
  (Windows, Linux and macOS installers plus the signed updater bundles), `android.yml` (the signed APK, built from a
  release core), `ios.yml` with `device-ipa=true` (the unsigned IPA) and `flatpak.yml`, downloads their artifacts,
  and runs `tools/ci/assemble-release.mjs` to write the release assets, `latest.json` and `SHA256SUMS` before
  `gh release create`. The release goes out without the Mac and iPhone files; they are added when a Mac has built them
  ([docs/CI.md](docs/CI.md#releaseyml)). The default `desktop.yml` runs are debug builds for testers and expire after 14 days.
- The old repositories had `check.yml`, `release.yml`, `pages.yml` (web), `release.yml` (desktop) and `android.yml` /
  `ios.yml` (mobile). They are the model for `release.yml`.

## Versions

`YEAR.MONTH.N`, with the root `package.json` as the source of truth. A stable release is `26.12.0`; a pre-release adds a
suffix and sorts below the stable version it leads up to:

```
26.12.0-next.1  <  26.12.0-next.2  <  26.12.0-rc.1  <  26.12.0
```

Use `-next.N` for test builds cut from the `next` branch; `-rc.N` and `-beta.N` work the same way. A tag with a `-` in it
is a pre-release: it must be marked as one on GitHub (not "latest"), so the stable updater feed
(`releases/latest/download/latest.json`, which follows GitHub's "latest") never carries it. Its signed
`latest.json` is also copied onto the rolling `next` release, and only clients who opted into
pre-release updates (Settings → About, or the native `includePrereleases` setting) poll that feed.

Releases are `v*` tags, for example `v26.12.0-next.1`. The tag and `package.json` have to agree.

Where the version lives today:

| Place                                               | How it follows `package.json`                                                                                                                                                                                                                                                                               |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| root `package.json` (and `package-lock.json`)       | the source: `npm version <v> --no-git-tag-version`                                                                                                                                                                                                                                                          |
| desktop (`tauri.conf.json`)                         | reads `../../../package.json`                                                                                                                                                                                                                                                                               |
| iOS                                                 | `apps/ios/scripts/set-version.sh` copies it into `CFBundleShortVersionString` at build time, minus the pre-release suffix, and the full version into `WZFullVersion` (the short version can only hold numbers)                                                                                              |
| Cargo workspace (`Cargo.toml`, `version = "0.1.0"`) | **not** in step: set by hand if you want crate versions to match                                                                                                                                                                                                                                            |
| Android (`apps/android/app/build.gradle.kts`)       | reads `version` from `package.json`: `versionName` is the version, `versionCode` follows the old app's base `major * 1000000 + minor * 1000 + patch`, times ten, with digit 9 for a stable release or the `-<label>.N` number for a pre-release, so it upgrades an installed old app: 26.12.0 is 260120009. |

The only version that does not follow `package.json` is the Cargo workspace's. A `check-version.mjs` that also compares
the tag with `package.json` (the old repos had one) is still to be written.

## What a release should contain

| file                                 | what                                                                                                                                           |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `Mudrix_<v>_x64-setup.exe`           | NSIS installer, per user; also the Windows updater bundle                                                                                      |
| `Mudrix_<v>_x64_en-US.msi`           | MSI, stable releases only (WiX only takes numeric versions)                                                                                    |
| `Mudrix_<v>_aarch64.dmg`             | macOS disk image                                                                                                                               |
| `Mudrix.app.tar.gz`                  | macOS updater bundle (its `.sig` goes into `latest.json`)                                                                                      |
| `Mudrix_<v>_amd64.AppImage` / `.deb` | Linux. The AppImage is the Linux updater bundle; a deb install opens the release instead (Manual updates). Pre-releases ship the AppImage only |
| `mudrix-<v>-1.fc<NN>.x86_64.rpm`     | Fedora package, stable releases only (rpm rejects a `-` in the version)                                                                        |
| `mudrix-<v>-linux-x86_64.tar.gz`     | Linux tarball, with the PKGBUILD and RPM spec filled in                                                                                        |
| `Mudrix-<v>-release.apk`             | Android, release-signed (the Android workflow's `mudrix-android-fdroid-release`)                                                               |
| `Mudrix-unsigned.ipa`                | iOS for SideStore; there is no device-signed IPA                                                                                               |
| `mudrix-<v>.flatpak`                 | Flatpak bundle from `flatpak.yml`: `stable` for releases, `next` for prereleases (`26.12.22-next.2` predates the split).                       |
| `latest.json`                        | update manifest read by the desktop updater; on a pre-release it also lands on the rolling `next` release (the opt-in pre-release feed)        |
| `SHA256SUMS`                         | checksums of everything above                                                                                                                  |

These names are the old Mudrix convention and are kept so that installs of the old apps can find their update.
`tools/ci/assemble-release.mjs` writes exactly this list from a run's artifacts; it fails rather than leave a file
out. The CI builds described in [TESTING.md](TESTING.md) are test builds; the Android release APK and updater
signatures are signed, the rest is not.

The tarball's PKGBUILD says `pkgrel=1`. To package a version that is already released again (a packaging fix, not a
new release), raise it: `PKGREL=2 node apps/desktop/scripts/package-linux.mjs` by hand, or
`gh workflow run desktop.yml --ref v<version> -f profile=release -f pkgrel=2` on CI.

## Cutting a release

1. Develop on `next`. `check.yml`, `android.yml` and `desktop.yml` build test artifacts on every push there, and
   `pages.yml` publishes `/next/`. Merge `next` into `main` when what is on it should become the next stable release.
2. Set the version: `npm version 26.12.0 --no-git-tag-version` (Android's `versionName`/`versionCode` follow it
   automatically; the Cargo workspace version is set by hand if wanted). Write the notes with
   `node scripts/release-notes.mjs <version>` — it reads the conventional commits since the previous stable tag and
   writes `whatsnew/<version>.md`, which is both the in-app "What's new" and the GitHub release body. Commits can
   steer their line with a `Release-note:` trailer, and `scripts/release-notes.overrides.json` steers ones already
   made. The notes are English only; every language falls back to them.
3. Commit the version and the notes, and push them to the branch the release comes from: `next` for a pre-release
   (`26.12.0-next.1`, `-rc.1`, `-beta.1`) or `main` for a stable one.
4. Tag and push the tag:
   ```sh
   git tag v26.12.0
   git push origin v26.12.0
   ```
   `release.yml` checks that the tag matches `package.json` and is on the right branch, then builds everything on the
   tag, assembles the assets and publishes the release. A pre-release is published as a pre-release (never
   "latest"), without the msi/deb/rpm; its signed `latest.json` is copied onto the rolling `next` release, so
   only users who opted into pre-release updates are offered it. Its Flatpak bundle is built on the
   `next` branch (a stable tag's bundle is on `stable`).
5. If the run fails, fix the cause and re-run it on the tag:
   `gh workflow run release.yml --ref v26.12.0 -f tag=v26.12.0 -f replace=true` (`replace` when the release already
   exists; from the UI, pick the tag in "Use workflow from"). The assets are re-uploaded with `--clobber`; nothing is
   deleted.
6. After a stable release, refresh the distribution repos: `gh workflow run update.yml -R kapsikkum/apps` (the
   workflow does it itself when the optional `APPS_REPO_TOKEN` secret exists). That rebuilds the F-Droid repository,
   the SideStore source (`https://kapsikkum.github.io/apps/sidestore.json`) and the Flatpak repository from the
   release's `.flatpak` bundle, published on the branch the bundle was built for (`stable`, or `next` for a
   `-next.N` version); creating a release does not notify it, and its own schedule only runs every 6 hours.
   The signed Flatpak remote serves both branches. After a pre-release, run the same refresh and compare
   the `next` commit in `flatpak remote-ls --user kapsikkum-apps --columns=application,branch,commit`
   before and after, because the version column can be blank for `next` (see `packaging/flatpak/README.md`).
7. Smoke test on a clean profile: install, sign in, receive a notification with the window closed (tray), check the
   unread badge, open a `matrix:` link, quit from the tray, and update from an older build.
8. Point `nix/package.nix` at the new Linux tarball. `nix store prefetch-file
https://github.com/kapsikkum/mudrix/releases/download/v26.12.0/mudrix-26.12.0-linux-x86_64.tar.gz` prints the
   `sha256` to put on the `sha256 ?` line; commit it to `main`. The file falls back to a placeholder for any version
   it has no hash for, so `nix build .#mudrix` fails until this is done.

The pieces can still be run by hand when `release.yml` cannot: dispatch the three workflows **on the tag**
(`gh workflow run desktop.yml --ref v26.12.0 -f profile=release`, `android.yml`, `ios.yml -f device-ipa=true`) and
`flatpak.yml`, then
`node tools/ci/assemble-release.mjs --artifacts <downloaded artifacts> --out release --version 26.12.0 --tag v26.12.0`
and `gh release create`. A dispatch without `--ref`, or with `--ref next`, runs from a branch, where the desktop
release config refuses to sign and the Android build stays unsigned; those files are not a release.

Rollback: delete the GitHub release and its tag (`git push origin :refs/tags/v26.12.0-next.1`); settings and the web
profile live outside the app, so a downgrade keeps the user's data.

## Signing

No secret values belong in this repository or in this file.

- **Desktop installers are not code-signed** (no Windows certificate, no Apple notarization).
- **In-app update artifacts are signed with the old mudrix-desktop minisign key.** The public key is committed as
  `plugins.updater.pubkey` in `apps/desktop/src-tauri/tauri.conf.json`. The private key and its password live only in the
  CI secrets `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` (and in a backup you keep). Installs
  only accept updates signed by that key; if it is lost or replaced, installed apps cannot update in place and users must
  reinstall. `desktop.yml` adds `src-tauri/tauri.updater.conf.json` only for a release-profile run started from the
  version tag: branch builds, debug builds and pull requests never see the key. A local
  `npm run desktop:release` also needs those two variables. The key is at `~/.tauri/mudrix-updater.key`; a replacement
  pair comes from `npx -w @mudrix/desktop tauri signer generate -w ~/.tauri/mudrix-updater.key`.
- **Android** is signed with the old `mudrix-release.keystore` (alias `mudrix`), so existing installs update in place.
  Losing it means installed apps cannot be updated in place. The Android workflow reads the repository secrets
  `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` and `ANDROID_KEY_PASSWORD`, builds
  `assembleFdroidRelease`, verifies the signature and uploads `mudrix-android-fdroid-release` — only when the run is
  for the version tag; a branch run or pull request falls back to the debug-signed APK. Every run then deletes the
  keystore copy and `keystore.properties` from the workspace. Locally, `tools/ci/sign-android.mjs prepare` writes the
  git-ignored `keystore.properties`. Never commit a keystore.
- **iOS** has no signing: there is no Apple Developer account, so only the Simulator build exists (no device install,
  TestFlight, App Store or APNs push). The team and bundle prefix in `apps/ios/Config/Signing.xcconfig` are upstream's;
  `Local.xcconfig` remains for anyone who later signs their own build.
- Optional build-time keys for the GIF pickers (`VITE_GIPHY_API_KEY`, `VITE_KLIPY_API_KEY`) end up in the web bundle,
  so they are visible to anyone who loads the app. The names every platform uses, and the repository secrets CI maps to
  them, are in [docs/SECRETS.md](docs/SECRETS.md).

## Hosted web client (GitHub Pages)

`.github/workflows/pages.yml` publishes one Pages site: the front page with the help pages, and two builds of the web
app:

| URL                                      | What                                                                                     | Built when                 |
| ---------------------------------------- | ---------------------------------------------------------------------------------------- | -------------------------- |
| `https://<owner>.github.io/<repo>/`      | the front page (`tools/site`) and `help/` (`tools/help`), from the same head as **next** | a push to `next` or `main` |
| `https://<owner>.github.io/<repo>/app/`  | the **stable** channel: the newest `v*` tag without a `-` (the tag itself on a tag push) | a stable tag is pushed     |
| `https://<owner>.github.io/<repo>/next/` | the **next** channel: the head of `next` or `main`, whichever was pushed                 | a push to `next` or `main` |

- Pages replaces the whole site on each deploy, so every run builds both: a branch push rebuilds `/next/` and keeps the
  stable build of the newest stable tag, a tag push rebuilds stable and `/next/` from the branch heads. Only tags and
  branches that contain `apps/web` count (the old upstream tags `v26.9.x` do not), and with no stable tag yet
  `/app/` just forwards to `/next/`.
- A pre-release tag (`v26.12.0-next.1`, `-rc.1`, `-beta.1`) does **not** deploy: a test build never replaces stable.
  Cut those from a branch push instead.
- It never runs for pull requests (no `pull_request` trigger and a guard in the job), so a fork cannot deploy or reach
  the Pages environment. It uses nothing but `GITHUB_TOKEN` (`contents: read`; `pages: write` and `id-token: write`
  only in the deploy job). The optional `VITE_GIPHY_API_KEY` / `VITE_KLIPY_API_KEY` secrets switch the GIF tabs on, see
  [docs/SECRETS.md](docs/SECRETS.md).
- The app is built for the subpath with `BASE_PATH` (read by `apps/web/vite.config.ts`; `/<repo>/app/` and
  `/<repo>/next/`). Every public asset, the service worker, the router basename and the sign-in callback follow it
  through `apps/web/src/util/publicUrl.ts`. A repository variable `PAGES_BASE_PATH` (ending in `/`, for example `/`)
  replaces the default `/<repo>/` when the site is served from a custom domain; set `PAGES_URL` to its full address
  then, for the link previews. The desktop build ignores both.
- The app was at `/<repo>/` until December 2026. `404.html` sends its old links on to `app/`, `youtube-player.html`
  stays at the root for the desktop apps, and `sw.js` there removes the old service worker.
- Deep links such as `/<repo>/app/r/!room:server` have no file on Pages: `404.html` loads the `index.html` of the app the
  path belongs to and lets its router take over (`.github/workflows/pages/`).
- The two builds share one browser origin, which also shares storage, so a risky `next` change can break the stable
  site's session until site data is cleared.

One-time setup: **Settings → Pages → Source = "GitHub Actions"**, and let the `github-pages` environment deploy from
`next`, `main` and `v*` tags (Settings → Environments → github-pages → deployment branches and tags). This
repository is already configured: the site is live at <https://kapsikkum.github.io/mudrix/>. A private
repository needs a plan that has Pages for private repositories. Run it by hand from Actions → Pages → Run workflow;
a manual run builds both channels from the newest stable tag and `next`.

The `Dockerfile` builds the web app served by nginx; publishing an image (for example to GHCR) is future work.

## Application ids

Installs upgrade in place only if the ids match what the old Mudrix apps used:

| App                                                                                                                                     | Id                    |
| --------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| Desktop (Tauri `identifier`, deep-link scheme)                                                                                          | `chat.mudrix.desktop` |
| Android `applicationId` (the Kotlin `namespace` is still `chat.mudrix.android`)                                                         | `chat.mudrix.mobile`  |
| iOS bundle id (`WZ_BUNDLE_PREFIX` `chat.mudrix` + `.mobile`, extensions `.mobile.widgets`, `.mobile.share` and `.mobile.notifications`) | `chat.mudrix.mobile`  |
