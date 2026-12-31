# CI

GitHub Actions workflows live in `.github/workflows/`. They check the code, build test builds, and publish a release
when a `v*` tag is pushed. The Android release APK and the desktop updater artifacts are signed with the old apps'
keys when the signing secrets exist (see [SIGNING.md](SIGNING.md)); the installers themselves are unsigned.
[TESTING.md](../TESTING.md) says what each artifact is and how to install it. The repository is public; macOS runner
minutes bill 10x; see
[Cost](#cost).

| Workflow                                                    | Runs on                                                                                                                                             | What it does                                                                                                                                                                                                                    |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [check.yml](../.github/workflows/check.yml)                 | push to `main`, `next`, every pull request                                                                                                          | The root `npm run check` as jobs, plus a web build (`mudrix-web-dist`) and web tests                                                                                                                                            |
| [android.yml](../.github/workflows/android.yml)             | push to `main` or `next` / PR touching `apps/android`, `crates`, `packages` (and build inputs), manual                                              | Core for Android, `fdroid` debug APK (+ `SHA256SUMS.txt`), unit tests; a release-signed `fdroid` APK when the signing secrets exist                                                                                             |
| [ios.yml](../.github/workflows/ios.yml)                     | push to `main` / PR touching `apps/ios`, `crates`, `packages` (and build inputs), manual                                                            | Core for iOS, `xcodegen`, unsigned Simulator build, XCTest, `.app` + screenshots + raw logs                                                                                                                                     |
| [desktop.yml](../.github/workflows/desktop.yml)             | push to `main` or `next` / PR touching `apps/desktop`, `apps/web`, `crates`, `packages`, `packaging`, `flake.nix`, `nix` (and build inputs), manual | `tauri build --debug` on Windows, Linux and macOS: installers + raw binary; then Arch (`makepkg`), Fedora (`rpmbuild`) and Nix (`nix build` + module) packages from the Linux tarball, and an install test of the deb on Ubuntu |
| [flatpak.yml](../.github/workflows/flatpak.yml)             | manual, PR touching `packaging/flatpak/**` or the workflow, called by `release.yml`                                                                 | Stages the release CEF binary behind Zypak and uploads `mudrix-flatpak-<version>` (`mudrix.flatpak` + SHA-256). Prereleases use `next`; stable builds use `stable`. Updates follow the installed remote and branch.             |
| [release.yml](../.github/workflows/release.yml)             | `v*` tag, manual with a tag                                                                                                                         | Calls the four build workflows on the tag, assembles the release assets with `tools/ci/assemble-release.mjs` and publishes the GitHub release                                                                                   |
| [mac-retry.yml](../.github/workflows/mac-retry.yml)         | every 20 minutes, manual                                                                                                                            | Restarts the Mac and iPhone jobs GitHub gave up on because it had no free Mac                                                                                                                                                   |
| [pages.yml](../.github/workflows/pages.yml)                 | push to `main` or `next`, `v*` tag (pre-release tags do not deploy), manual                                                                         | Builds the newest stable tag and the pushed branch (or `next`/`main`) web builds and deploys them to GitHub Pages (`/app/` and `/next/`), with the front page and the help pages                                                |
| [branding-gate.yml](../.github/workflows/branding-gate.yml) | push to `main`, `next`, every pull request                                                                                                          | Fails when the upstream name shows up in user-visible text                                                                                                                                                                      |
| [advisories.yml](../.github/workflows/advisories.yml)       | every Monday, manual                                                                                                                                | Checks the Rust and npm lock files of `main` and `next` for known security problems, and warns when the Linux app's Chromium is more than one major version behind Chrome                                                       |

Shared steps are local composite actions: `.github/actions/setup-rust` (toolchain from `rust-toolchain.toml`, extra
targets, `Swatinem/rust-cache`) and `.github/actions/tauri-linux-deps` (the canonical Ubuntu apt list: Tauri/GTK
build libraries, CEF's wrapper toolchain — `cmake`, `ninja-build`, `clang`, `libnss3`, `libnspr4`,
`libpipewire-0.3-dev`, `libxkbcommon-x11-0`, `rpm` — X11 input libraries and GStreamer dev packages). Every
workflow cancels a superseded run on the same ref (`concurrency`) and asks for `contents: read` only.

## The workflows

### check.yml

Three jobs on `ubuntu-latest`:

- **web**: `npm ci --ignore-scripts`, `npm run tokens`, `npm run i18n`, the wasm core (`npm run core:web:dev` on pull
  requests, `npm run core:web` (release, `wasm-opt -Oz`) on pushes to `main`), `npm run typecheck -w @mudrix/web`,
  `npm run lint`, `npm run format:check`, `vite build` for the web app, uploaded as `mudrix-web-dist` (a static build
  testers can serve without Rust; nothing is uploaded when an earlier step fails). wasm-pack 0.15.0 is the version
  upstream pins.
- **web-tests**: `npm test -w @mudrix/web` (Node's test runner over `apps/web/tests`), then `npm run test:ci`
  (the `tools/ci/assemble-release.mjs` tests). The web tests are not part of `npm run check`; `test:ci` is.
- **rust**: `cargo fmt --all --check`, `cargo clippy --workspace --all-targets --all-features -- -D warnings`, and
  clippy for the core and wasm crates on `wasm32-unknown-unknown`. The workspace includes the Tauri crate, so the job
  installs Tauri's Linux libraries and creates an empty `apps/web/dist-desktop` (the Tauri macro fails to compile
  without its `frontendDist` directory).

Run it by hand: Actions -> Check -> Run workflow (that run uses the release wasm profile). Locally: `npm run check`.

### android.yml

`ubuntu-latest`, JDK 17 (Temurin), Android SDK platform 36, build-tools 36.0.0, NDK 28.2.13676358 (all as upstream's
`build-android` job), Gradle 8.14.3 through the wrapper.

1. `npm ci --ignore-scripts`, `npm run assets` (tokens, i18n, emoji, icons)
2. `apps/android/scripts/build-core.sh --debug --all` (arm64-v8a + x86_64, debug profile; installs `cargo-ndk` on first
   use, then generates the Kotlin bindings)
3. `./gradlew --no-daemon :app:assembleFdroidDebug`
4. `./gradlew --no-daemon :app:testFdroidDebugUnitTest`
5. When the signing secrets exist (never on pull requests): `node tools/ci/sign-android.mjs prepare`,
   `:app:assembleFdroidRelease`, `sign-android.mjs verify` with `apksigner`, then the APK is renamed
   `Mudrix-<version>-release.apk` and uploaded as `mudrix-android-fdroid-release`
6. uploads `apps/android/app/build/outputs/apk/fdroid/debug/*.apk` together with a `SHA256SUMS.txt` of it as
   `mudrix-android-fdroid-debug` (14 days); the test reports are uploaded when a step fails

Only the `fdroid` flavour is built: `gplay` needs `apps/android/app/src/gplay/res/values/firebase.xml` from a Firebase
project. The debug build type installs as `chat.mudrix.mobile.test`.

Run by hand: Actions -> Android -> Run workflow.

### ios.yml

`macos-26` (Apple silicon), Xcode 26 by default (an input lets a manual run pick another version; it must ship the iOS
18 SDK).

1. `npm ci --ignore-scripts`, `npm run assets`
2. `apps/ios/scripts/build-core.sh --debug` (XCFramework for device + Simulator, Swift bindings)
3. `xcodegen generate` in `apps/ios`
4. resolves the project and scheme names from what `xcodegen` generated (or from the `IOS_XCODEPROJ` / `IOS_SCHEME`
   repository variables), so a rename of `name:` in `apps/ios/project.yml` does not break the job
5. picks the newest iPhone Simulator with an iOS 18+ runtime
6. `xcodebuild build -project <project> -scheme <scheme> -configuration Debug -destination "platform=iOS Simulator,id=<udid>" -derivedDataPath build CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO CODE_SIGN_IDENTITY= ARCHS=arm64 ONLY_ACTIVE_ARCH=YES`
7. the same with `test` (the scheme includes the tests target; the manual-run input `run-tests` turns it off)
8. zips the built `.app` from `apps/ios/build/Build/Products/Debug-iphonesimulator` as `ios-simulator-app` (with its
   `bundle-id.txt`), boots the simulator, installs the app and uploads a light and a dark screenshot as `ios-screenshots`

`xcbeautify` prints readable output, but the **raw logs are always kept**: the `ios-xcodebuild-logs` artifact (even
when a step fails) holds `xcodebuild-build.log`, `xcodebuild-test.log`, `build-core.log`, `xcodegen.log`, the
`.xcresult` bundles and `versions.log`. The run summary lists every distinct `error:` line. The `.app` and screenshot
artifacts are best-effort: they are skipped when the build produced no app.

Run by hand: Actions -> iOS -> Run workflow.

### desktop.yml

Matrix `windows-latest`, `ubuntu-latest`, `macos-26` (pinned Apple silicon/Xcode 26 image, like iOS) (`fail-fast: false`). The Linux leg runs on `ubuntu-24.04`,
because its glibc is the oldest the packages then open with. Each: `npm ci --ignore-scripts`,
`npm run tokens`, then `npm run tauri -w @mudrix/desktop -- build --debug --bundles <list>` (Tauri's
`beforeBuildCommand` runs `tsc` and `vite build --mode desktop`). The bundle list is per runner, because Tauri rejects a
target it cannot build there: `nsis,msi` on Windows (`nsis` alone for a pre-release, because WiX rejects a
pre-release version), `appimage,deb` on Linux, `app` on macOS, where `make-dmg.sh` then builds the disk image
with dmgbuild (installed into a venv on the runner). A release run
(`--ref v<version> -f profile=release`) builds the optimised profile, runs `release-config.mjs` to require that tag, and
passes `--config src-tauri/tauri.release.conf.json`, which makes Tauri write the minisign-signed updater bundles
(`.sig` files) into the bundle directory; the signing key is only exposed on that tag-and-release path. Debug builds,
branch pushes and pull requests stay unsigned. The updater bundles are uploaded as `mudrix-desktop-updater-<OS>`. Per leg:
`mudrix-desktop-<OS>-<label>` (the installers plus a `SHA256SUMS.txt`; the macOS `.app` is zipped with `ditto`, because
`upload-artifact` loses a bundle's symlinks and file modes) and `mudrix-desktop-<label>-<OS>` (the raw
`target/<dir>/mudrix-desktop[.exe]`, plus `.pdb` on Windows), where `<label>` is `debug` or `release` and `<dir>` is the
matching profile directory. On Linux the raw artifact also carries the runnable CEF tree
(`bin/mudrix-desktop` beside `lib/mudrix/*`): the bare binary resolves `libcef.so` from
`../lib/mudrix`, so it only runs standalone in that layout. The Linux leg also uploads
`mudrix-linux-tarball` (the tarball with its filled `PKGBUILD` and `mudrix.spec`, which the Arch,
Fedora and Nix jobs install, each asserting `/usr/lib/mudrix/libcef.so` ends up packaged). The Ubuntu
job installs the deb on a runner that has Ubuntu's user namespace restriction, checks that the app opens
with Chromium's sandbox on, and that the AppImage says why it can't; the
`pkgrel` input (default 1) sets the PKGBUILD's `pkgrel`. The installers themselves are not code-signed, so
SmartScreen and Gatekeeper complain.

On Linux the desktop leg builds CEF by default: `run-tauri.mjs` pin-verifies the distribution
against `apps/desktop/cef-distribution.json` before Cargo. The `cef-dist-mode` dispatch input
selects `official` or `custom` (default `custom`); the release `workflow_call` has no such input,
so release builds take the same `custom` default — the pinned codec-enabled distribution from
`custom.hostedArchive`, SHA-256-verified before extraction and byte-verified against the pin.
`cef-dll-sys` then builds against the canonical `$CEF_PATH` (`.cef/`), and
`tauri.linux.conf.json`'s `beforeBundleCommand` stages `cef-dist/` before bundling. A separate
`cef-spike` dispatch builds an isolated startup artifact instead of the normal matrix, and is gated
to specific spike branches. Rebuilding the custom CEF distribution itself stays manual by design
(`cef-source-build.yml`: dispatch-only, from `next`, on a dedicated self-hosted runner labelled
`mudrix-cef-source-build`; it publishes nothing — a rebuilt archive ships only by updating the pin
in `cef-distribution.json`). Ubuntu's libraries come from the `tauri-linux-deps` action above.

Run by hand: Actions -> Desktop -> Run workflow. A release must be dispatched on the version tag (`--ref v<version>`) with
`profile=release`; `platforms` takes a JSON array, for example `["ubuntu-latest"]` to skip the expensive runners, and
`bundles` set to `"false"` compiles without building installers.

### release.yml

A `v*` tag publishes a release. `check-tag` reads the version from `package.json` at the tag, refuses a tag that
does not match it, and refuses a tag that is not on `origin/main` (stable) or `origin/next` (a tag with `-`, which is
a pre-release). It then calls `desktop.yml` (`profile=release`), `android.yml`, `ios.yml` (`device-ipa=true` and
`simulator=false`: a release needs the IPA, not the Simulator build and XCTest) and `flatpak.yml` as reusable
workflows on the same tag, with `secrets: inherit`; the signing gates inside those workflows still key on the ref, so
only this path ever sees the keys. `publish`
downloads the run's artifacts, runs `tools/ci/assemble-release.mjs` (which fails rather than
leave a file out), writes the body from `whatsnew/<version>.md`, and runs `gh release create` (or
`gh release upload --clobber` on a manual re-run with `replace`). A pre-release is marked as one and leaves out the
msi/deb/rpm; it ships its own signed `latest.json`, which is also copied onto the rolling `next`
release — the feed only clients who opted into pre-release updates poll, so the stable channel
(GitHub "latest") never offers it. Its Flatpak bundle is built on the `next` branch; a stable tag's
bundle is on `stable` (the `26.12.22-next.2` bundle predates branch selection and is on `stable`).
The optional `APPS_REPO_TOKEN`
secret makes the last step refresh the F-Droid and SideStore repos; without it the step is skipped.

`publish` does not wait for the Mac and iPhone builds, because GitHub can take hours to find a free Mac: `apple` adds
the DMG, the Mac updater bundle and the IPA when they are done, and replaces `latest.json` and `SHA256SUMS`. Until
then a Mac finds no update and SideStore keeps the version before. `mac-retry.yml` runs every 20 minutes and restarts
jobs of `release.yml`, `desktop.yml` and `ios.yml` that GitHub gave up on for lack of a Mac ("not acquired by
Runner"); a build that really failed is left alone. Only `publish` and `apple` have `contents: write`.

Run by hand: Actions -> Release -> Run workflow with an existing tag, and `replace` when the release is already
there. The four build workflows also still run on their own triggers for test builds; `flatpak.yml` no longer
triggers on tags directly, so a tag does not build the Flatpak twice.

### branding-gate.yml

`node tools/ci/branding-gate.mjs` (Node, no dependencies). Looks for `wizardchat` in any case, only in user-visible
places: translation **values** in `packages/i18n/locales/*.json`, `README*.md`, `docs/*.md` (except the docs that
discuss the upstream project, plus `CONTRIBUTING`), `apps/web/index.html` and web manifests, Tauri
`productName` / `title` / description / publisher, Android manifest labels and `strings*.xml`, iOS `Info.plist` display
names and usage descriptions (also when `project.yml` generates them) and `*.xcstrings` values.

- Allowed exceptions live in `tools/ci/branding-allow.txt`: `<path glob> [:: <line regex>]`, each with a reason.
- `--strict` scans every tracked text file (except `LICENSE`, the upstream-discussing docs, `tools/ci/branding-*`,
  GitLab files). **It is not enabled in the workflow**; switch the command once the internal rename is done.
- Locally: `node tools/ci/branding-gate.mjs` (add `--strict` to preview). Manual run: Actions -> Branding gate.
- It will be red until the hits it reports are fixed or allow-listed with a reason.

## Signing secrets

The signing secrets are configured on the repository (Settings -> Secrets and variables -> Actions); values never go
into the repository. The Android and desktop builds read them; iOS needs the Apple secrets below only if device builds
are ever signed. See [SIGNING.md](SIGNING.md).

| Name                                                                                                                            | Used for                                                                                                                                                                                                                                        |
| ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`                                                               | Signs desktop updater artifacts (minisign). The public key is already in `tauri.conf.json`; losing the private key strands installed apps ([RELEASING.md](../RELEASING.md))                                                                     |
| `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`                             | Release signing of the Android APK/AAB (same names as the old mobile workflow). The workflow writes `apps/android/keystore.properties` (`storeFile`, `storePassword`, `keyAlias`, `keyPassword`) and the `.jks`; Gradle already reads that file |
| `ANDROID_GOOGLE_SERVICES_JSON_BASE64`                                                                                           | `gplay` flavour only: Firebase config for `app/src/gplay/res/values/firebase.xml`                                                                                                                                                               |
| `PLAY_SERVICE_ACCOUNT_JSON`                                                                                                     | Only if uploading to Google Play (the `apps/android/fastlane` lanes)                                                                                                                                                                            |
| `APPLE_CERTIFICATE_P12_BASE64`, `APPLE_CERTIFICATE_PASSWORD`                                                                    | iOS distribution certificate (an own Apple Developer account; the team id in `Signing.xcconfig` is upstream's)                                                                                                                                  |
| `APPLE_PROVISIONING_PROFILE_APP_BASE64`, `APPLE_PROVISIONING_PROFILE_WIDGETS_BASE64`, `APPLE_PROVISIONING_PROFILE_SHARE_BASE64` | One profile each for the app, the Live Activity widget and the share extension (shared app group)                                                                                                                                               |
| `APPLE_TEAM_ID` (variable is enough)                                                                                            | Team id passed as `WZ_TEAM`                                                                                                                                                                                                                     |
| `ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_API_KEY_P8_BASE64`                                                                          | App Store Connect API key, for TestFlight upload (`apps/ios/fastlane`)                                                                                                                                                                          |
| `APPLE_DEVELOPER_ID_CERT_BASE64`, `APPLE_DEVELOPER_ID_CERT_PASSWORD`, `APPLE_ID`, `APPLE_APP_PASSWORD`                          | Only if the macOS desktop app gets signed and notarized (none today; Tauri reads them as `APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_ID`, `APPLE_PASSWORD`, `APPLE_TEAM_ID`)                                                      |
| `VITE_GIPHY_API_KEY`, `VITE_KLIPY_API_KEY`                                                                                      | Optional GIF picker keys baked into the web bundle (the old web check workflow passed them)                                                                                                                                                     |

Public, not a secret: `TAURI_UPDATER_PUBKEY` (a repository variable) optionally overrides the updater public key;
`apps/desktop/scripts/release-config.mjs` uses it when set and otherwise the `plugins.updater.pubkey` committed in
`tauri.conf.json`, so a release does not need the variable. Publishing a GitHub release, GHCR images or GitHub Pages only
needs the built-in `GITHUB_TOKEN` with `contents: write` / `packages: write` / `pages: write` on that job.

## Cost

GitHub bills private-repository minutes with multipliers: Linux 1x, Windows 2x, macOS 10x (the free plan includes 2,000
Linux-equivalent minutes a month; check the current numbers on your plan). The estimates below are guesses from the
size of the dependency tree (matrix-sdk, aws-lc, Tauri) and **have not been measured**; the first cold run is the
slowest, later runs use the cargo/npm/Gradle caches.

| Workflow                           | Runner                              | Wall time (warm cache / cold) | Billed minutes per run     |
| ---------------------------------- | ----------------------------------- | ----------------------------- | -------------------------- |
| check.yml (web + web-tests + rust) | ubuntu                              | 8-15 / 25-40 per job          | ~15-80                     |
| android.yml                        | ubuntu                              | 15-25 / 40-60                 | ~15-60                     |
| ios.yml                            | macOS (10x)                         | 20-30 / 40-60                 | ~200-600                   |
| desktop.yml, per leg               | ubuntu / Windows (2x) / macOS (10x) | 15-25 / 30-45                 | ~15-45 / ~30-90 / ~150-450 |
| branding-gate.yml                  | ubuntu                              | <1                            | 1                          |

Because the macOS legs dominate the bill, `ios.yml` and the macOS leg of `desktop.yml` are path-scoped (they do not run
for docs-only changes), bundling adds a few minutes per desktop leg, and all of them can be started by hand for one
platform at a time. Superseded runs are cancelled. If it is still too much: drop `pull_request` from `ios.yml`
and keep `workflow_dispatch` only, or pass `["ubuntu-latest","windows-latest"]` as the `platforms` default.

## Assumptions worth re-checking

The workflows were written from reading the repository and upstream's pipeline. These are the assumptions most likely to
break on a change:

- `rustup toolchain install` without arguments (setup-rust) needs rustup 1.28+ on the runner image.
- wasm-pack 0.15.0 is downloaded from the GitHub release URL upstream's pipeline uses; `wasm-opt` is fetched by wasm-pack.
- clippy of the Tauri crate on Ubuntu may need more system libraries than listed (the build script's `pkg-config` error
  names the missing one), and `tauri::generate_context!` is assumed to accept an empty `frontendDist` directory.
- `cargo-ndk` is installed by `build-core.sh` with `cargo install --locked`; the cargo-bin cache of `rust-cache`
  should keep it between runs.
- `:app:testFdroidDebugUnitTest` assumes the unit tests under `apps/android/app/src/test` run on the JVM alone.
- `maxim-lobanov/setup-xcode` finds Xcode 26 on `macos-26`; if the image changes, pass another `xcode-version`.
- `xcodebuild` with `CODE_SIGNING_ALLOWED=NO` while `project.yml` sets `DEVELOPMENT_TEAM` and entitlements (app group)
  is expected to build for the Simulator; the LiveKit Swift package is resolved from GitHub on the first run.
- the `desktop.yml` binary name `mudrix-desktop` comes from the Cargo package name (`apps/desktop/src-tauri`), and the
  installers land under `target/debug/bundle/<format>` in the workspace's target directory.
