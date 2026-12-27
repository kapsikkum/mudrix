# Development

Every command is an `npm run ...` script, run from the repo root; `npm run` lists them all.

## How it fits together

```
                 packages/  design tokens, translations, emoji, icons, sounds
                     |
                     v
crates/core  -->  transport  -->  app
(Rust: all       crates/wasm          apps/web       browser (wasm)
Matrix logic)    Tauri IPC (rpc.rs)   apps/desktop   macOS/Windows/Linux
                 crates/ffi (UniFFI)  apps/ios       iPhone
                                      apps/android   Android
```

`crates/core` does everything that isn't UI: sign-in, sync, encryption, rooms, timelines, calls and settings. The apps
only render what the core pushes to them and call it for actions. `apps/desktop` reuses the web UI, `apps/ios` (SwiftUI)
and `apps/android` (Jetpack Compose) are native. The apps' typed API is generated from the declarations in
`crates/core/src/rpc/`. How the code is organised and what goes where is in [CODEBASE.md](CODEBASE.md).

## Setup

You need Rust via [rustup](https://rustup.rs) (`rust-toolchain.toml` installs the right version and targets),
[wasm-pack](https://rustwasm.github.io/wasm-pack/) and Node 22+. On macOS:

```sh
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal
brew install node wasm-pack
```

Then:

```sh
npm install
npm run core:web:dev
```

For the other apps:

- **Desktop** on Windows and Linux needs [Tauri's system dependencies](https://tauri.app/start/prerequisites/).
  On Linux that means the apt list in `.github/actions/tauri-linux-deps/action.yml` (GTK/Tauri build
  libraries, CEF's wrapper toolchain — `cmake`, `ninja-build`, `clang`, `libnss3`, `libnspr4`,
  `libpipewire-0.3-dev`, `libxkbcommon-x11-0`, `rpm` — X11 input libraries and GStreamer dev
  packages), plus enough disk for the CEF distribution the first build downloads (see below).
- **iOS** needs Xcode (signed in with your Apple ID) and `brew install xcodegen`. The team, bundle IDs and app group come
  from `apps/ios/Config/Signing.xcconfig`. To sign with your own Apple account, copy `Local.example.xcconfig` to
  `Local.xcconfig` next to it and set `WZ_TEAM` and `WZ_BUNDLE_PREFIX`.
- **Android** needs a JDK 17+ and the Android SDK with an NDK, from Android Studio or the command line tools
  (`brew install openjdk@21 && brew install --cask android-commandlinetools`). Point the build at the SDK with
  `sdk.dir=...` in `apps/android/local.properties` and set `JAVA_HOME`.

### Building Android on Windows

Run the scripts from Git Bash with JDK 17+, the Android SDK (with an NDK) and Rust installed. Git checks out `*.sh` and
`gradlew` with LF endings (see `.gitattributes`), so they run even with `core.autocrlf=true`. From the repo root:

```sh
export ANDROID_HOME="$LOCALAPPDATA/Android/Sdk"   # build-core.sh also finds it there by itself
echo 'sdk.dir=C\:/Users/you/AppData/Local/Android/Sdk' > apps/android/local.properties   # gitignored
npm install && npm run assets
apps/android/scripts/build-core.sh --debug        # installs cargo-ndk on first use; slow the first time
cd apps/android && ./gradlew :app:assembleDebug   # apps/android/app/build/outputs/apk/debug/
```

Don't run cargo and Gradle at the same time on a small machine; both are memory-hungry.

## Running the apps

| App     | Command           |                                                                         |
| ------- | ----------------- | ----------------------------------------------------------------------- |
| Web     | `npm run dev`     | <http://localhost:5180>, hot reload                                     |
| Desktop | `npm run desktop` | rebuilds the Rust side when the core changes                            |
| iOS     | `npm run ios`     | builds the core and opens the Xcode project; run it from there          |
| Android | `npm run android` | builds the core and installs the app on the running emulator or a phone |

### Linux desktop builds and CEF

On Linux the webview is CEF (the default on this integration branch; Windows/macOS are unaffected),
and every desktop npm script goes through `apps/desktop/scripts/run-tauri.mjs`. For `dev`/`build`/
`bundle` it sets `CEF_PATH` to the workspace `.cef/` when unset (an explicit `CEF_PATH` wins) and
pin-verifies the distribution against `apps/desktop/cef-distribution.json` before Cargo runs;
cef-dll-sys then downloads the pinned official distribution into `.cef/` during the first Cargo
build, and `tauri.linux.conf.json` stages `cef-dist/` before bundling (run
`npm run stage:cef --workspace @mudrix/desktop` manually after a `--no-bundle` build). Redirects via
`$FLATPAK`/`$NIX_CEF_BINARY` and untrusted `CEF_DOWNLOAD_URL` values are refused.

Distribution modes: the default `official` mode is the pinned stock build, which has no H.264/AAC
decode. `MUDRIX_CEF_DIST_MODE=custom` never downloads and requires a privately pre-provisioned
distribution at `$CEF_PATH`/`MUDRIX_CEF_DIST_DIR` that hash-matches the pin; whether a custom
codec-enabled distribution may be built or shipped is a licensing decision that has not been made
(see [BUILDING.md](BUILDING.md) and [CEF_CODECS.md](CEF_CODECS.md)).

For bundling, `run-tauri.mjs` also prefixes `LD_LIBRARY_PATH` with the staged `cef-dist/` so
linuxdeploy can resolve `libcef.so` for the AppImage. The built binary resolves `libcef.so` from
`../lib/mudrix`, so the bare `target/<profile>/mudrix-desktop` will not run from the target
directory on its own — run it through `npm run desktop`, install a bundle, or use the
`bin/mudrix-desktop` + `lib/mudrix/` layout CI uploads (see [TESTING.md](../TESTING.md)).

## A local server to test against

`tools/test-server` starts a throwaway homeserver (tuwunel) with LiveKit, lk-jwt-service and seeded
accounts, rooms and fixtures. It runs in Docker or Podman, listens only on this machine, and is
wiped with one command:

```sh
npm run test-server        # or `npm run test-server:down` / `npm run test-server:reset`
npm run test-server:seed
```

Sign in at `http://localhost:5180/welcome/<address from tools/test-server/.generated/env.json>`. The
folder's README lists the accounts, the fixture rooms, how to reach it from the Android emulator or
a USB phone, and the N4/R8/R10 parity checks it exists for.

## After a change

| You changed                            | Web                            | iOS                        | Android                    |
| -------------------------------------- | ------------------------------ | -------------------------- | -------------------------- |
| App code                               | nothing                        | run again in Xcode         | `npm run android:install`  |
| The core (`crates/core`)               | `npm run core:web:dev`, reload | `npm run ios:core`         | `npm run android`          |
| The core's API (`crates/core/src/rpc`) | `npm run core:types` first     | `npm run core:types` first | `npm run core:types` first |
| Translations, tokens, icons, emoji     | nothing                        | `npm run ios`              | `npm run android`          |

Desktop picks up every change by itself. Commit the regenerated API files with the change that caused them.

## Trying the core on its own

The examples in `crates/core/examples` drive the core end to end against a homeserver and create their own throwaway
accounts. They need a homeserver with sliding sync (Synapse 1.114+, or tuwunel) and either open registration or a
registration token, which you pass as `WZ_REGISTRATION_TOKEN`:

```sh
WZ_SERVER=http://localhost:8008 cargo run -p mudrix-core --example smoke
```

The test server above asks for the token `mudrix-test`. Its address is the `homeserver` value in
`tools/test-server/.generated/env.json`, which is `http://127.0.0.1:6167` unless Podman runs in a VM:

```sh
WZ_SERVER=http://127.0.0.1:6167 WZ_REGISTRATION_TOKEN=mudrix-test cargo run -p mudrix-core --example rooms
```

`account`, `rpc`, `security` and `session` register without a token, so they only run where registration is open.

`smoke` covers the basics; `account`, `admin`, `calls`, `extras`, `pause`, `rooms`, `rpc`, `security`, `session` and `timeline`
each cover their area.

## Before you push

```sh
npm run check
```

This runs ESLint, Prettier, the translation check, rustfmt and clippy (native and wasm). A pre-commit hook formats the
files you commit.

The Rust build cache in `target/` grows quickly (tens of GB once you build for several platforms). It's safe to delete
at any time with `cargo clean`.
