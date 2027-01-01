# Building

| App     | Command                 | Result                                                                   |
| ------- | ----------------------- | ------------------------------------------------------------------------ |
| Web     | `npm run build`         | `apps/web/dist/` (or `docker build -t mudrix .`)                         |
| Desktop | `npm run desktop:build` | `target/release/bundle/`, for the platform you build on                  |
| iOS     | `npm run ios:build`     | `apps/ios/build/Build/Products/Release-iphoneos/Mudrix.app`              |
| Android | `npm run android:build` | `apps/android/app/build/outputs/apk/gplay/release/app-gplay-release.apk` |

`npm run desktop:release` builds the desktop app with updater artifacts (it needs `TAURI_SIGNING_PRIVATE_KEY` and its
password in the environment, see [SIGNING.md](SIGNING.md)).

On Linux, CEF is the default webview on this integration branch (Windows and macOS keep
WebView2/WKWebView). Linux installers from before the switch use WebKitGTK.

Desktop builds on Linux go through `apps/desktop/scripts/run-tauri.mjs`, which sets `CEF_PATH` to the
workspace `.cef/` when unset (an explicit `CEF_PATH` wins) and pin-verifies the distribution
(`apps/desktop/cef-distribution.json`) before Cargo runs. cef-dll-sys downloads the pinned official
distribution into `.cef/` during the Cargo build; `tauri.linux.conf.json`'s `beforeBundleCommand` then
stages `cef-dist/` (stripped libraries, en-US locale only, setuid/setgid bits stripped and refused),
and `run-tauri.mjs` prefixes `LD_LIBRARY_PATH` with `cef-dist` so linuxdeploy can resolve `libcef.so`
for the AppImage. `$FLATPAK`/`$NIX_CEF_BINARY` redirects and untrusted `CEF_DOWNLOAD_URL` values are
refused.

Local builds default to `official` (no H.264/AAC decode). Linux CI defaults to `custom` and
downloads the SHA-256-pinned archive from `kapsikkum/mudrix-cef` before invoking the wrapper.
For local `MUDRIX_CEF_DIST_MODE=custom` builds, provision the same distribution at `$CEF_PATH`
first. `MUDRIX_CEF_DIST_DIR`, if set, must resolve to that directory. See [CEF_CODECS.md](CEF_CODECS.md).

The Linux `dev` and `build` wrapper also handles the temporary runtime patches in
`apps/desktop/patches/` (`wayland-appid.patch`, `wayland-frameless.patch`,
`wayland-drag-drop.patch`, `cef-popup-schemes.patch`, `wayland-window-state.patch`,
`wayland-window-icon.patch`; see `apps/desktop/patches/README.md`)
for a temporary copy of the locked `tauri-runtime-cef` revision using Git and tar, injected
through a temporary Cargo paths override. Direct `cargo build` skips this override (and the
capability flag below), so it never gets native frameless windows. The app-id patch works
around cef-rs 158 dropping the app ID when returning Linux window properties; the frameless
patch forwards CEF's `-webkit-app-region` drag regions to the Wayland window and reports
bounds resizes, so a custom-style start can run without server decorations on native
Wayland; the drag-drop patch stops the native-Wayland webview build forcing the drag-drop
handler off and forwards its script events as window events, so files dropped from a file
manager attach again (#477; the timeline also keeps its DOM drop as a fallback); the popup
patch registers the opener's custom schemes for native CEF popup browsers, whose ids the
per-browser scheme registry would otherwise miss, so the call pop-out page can load in a
native popup (#476); the window-icon patch hands the window's icon to the native Wayland CEF
window, which would otherwise show Chromium's icon in the taskbar (#525). Each patch auto-skips when the pinned runtime already carries the
equivalent upstream fix (marker check, then reverse-apply check) and fails clearly on drift.
Once upstream carries a fix and the pin includes that revision, delete its patch file and
wrapper hook.

Two native-Wayland runtime limits remain, by design of the pinned runtime rather than the
app (#478): it keeps a single top-level window (`src/wayland/mod.rs` rejects every further
`CreateWindow`, and its popup delegate closes native popups), so secondary windows cannot
open there at all — no call pop-out (the page hides the button), no screen-share bar (the
shell skips it and logs once; stop sharing from the call window), and no share-picker
window (the command fails and the web app falls back to its in-page picker,
bringing the main window forward first so the picker is not hidden behind the
app in front). Giving the
runtime real multi-window support is an upstream-shaped redesign of its Wayland app (one
`window` field drives all routing, closing and exit), not a build-time patch; until then
`MUDRIX_WAYLAND=0` (with `DISPLAY` present) remains the escape to the X11 backend, which
supports every window. The call pop-out on X11 goes through the runtime's popup policy
(`popout_popup_allowed` in `lib.rs` allows only the call page from the main window); the
Tauri `on_new_window` handler itself cannot run under CEF, whose
`NewWindowFeatures` would need a WebKitGTK view.

The frameless patch alone does not switch the app over: `run-tauri.mjs` sets
`MUDRIX_CEF_WAYLAND_FRAMELESS=1` (the `wayland_frameless` cfg in `src-tauri/build.rs`) only
for a Linux `dev`/`build` with `MUDRIX_CEF_DIST_MODE=custom` when both
`custom.waylandFrameless` and `custom.hostedArchive.waylandFrameless` are `true`.
The first flag requests the source patch. The second confirms the pinned archive has it.
Official builds and older archives use X11/XWayland for custom styles when available.

The bare `target/<profile>/mudrix-desktop` is not runnable on its own on Linux: it resolves
`libcef.so` from `../lib/mudrix`. CI therefore also uploads a runnable raw tree (`bin/mudrix-desktop`
beside `lib/mudrix/*`) in the same artifact; use that copy (see [TESTING.md](../TESTING.md)).

On macOS the disk image is a separate step: `npm run desktop:dmg` (after `desktop:build` or `desktop:release`) builds
`target/release/bundle/dmg/Mudrix_<version>_<arch>.dmg` with [dmgbuild](https://pypi.org/project/dmgbuild/)
(`pip install "dmgbuild>=1.6.7"`), using the background in `apps/desktop/src-tauri/dmg/`. That background is drawn by
`apps/desktop/scripts/dmg-background.py` (needs Pillow); run it again with scale 1 and 2 after changing it.

The Android app has two flavours: `gplay` (push notifications through Firebase; its config is
`apps/android/app/src/gplay/res/values/firebase.xml`, from the Firebase project's `google-services.json`) and `fdroid`
(no Google code).

## Releases

How versions, tags and signing work, and which parts of the release process are not automated yet, is in
[SIGNING.md](SIGNING.md). The GitHub Actions workflows in `.github/workflows/` check the code and build test builds; the
Android release APK and desktop updater artifacts are signed with the old apps' keys when the secrets exist.
[docs/CI.md](CI.md) describes them.

The "What's new" notes in the apps come from `whatsnew/<version>.md`.

## Distribution packages

Three Linux package formats install the same tree: `mudrix-<version>-linux-x86_64.tar.gz`, which holds `usr/` (the
desktop app from the deb bundle) and `LICENSE`. `apps/desktop/scripts/package-linux.mjs` makes it for a signed release;
`packaging/ci/make-linux-tarball.mjs` makes it for CI from the debug Linux build and also fills the Arch and Fedora
metadata for that tarball. The Desktop workflow builds all three packages on runs that build the Linux bundles and
uploads them as `mudrix-arch-package`, `mudrix-fedora-package` and `mudrix-linux-tarball` (see [CI.md](CI.md)).

### Arch (`packaging/aur/mudrix-bin/PKGBUILD`)

`mudrix-bin` copies `usr/` from the release tarball (including the bundled CEF runtime in
`/usr/lib/mudrix`) and lists the system libraries that runtime links or dlopens (`nss`, `nspr`,
`mesa` for libgbm, `alsa-lib`, `libxkbcommon`/`-x11`, `at-spi2-core`, `libcups`, the X11 extensions,
`dbus`, `expat`, `systemd-libs`, `pipewire`, plus `gtk3`, `libayatana-appindicator` and
`gst-plugins-base`/`good`). CI fills `_version`, `pkgver`,
`pkgrel` and `sha256sums` for the local tarball and runs `makepkg --nodeps --holdver` on `archlinux:latest`, because
nothing is compiled there. `pkgrel` is 1 unless the `PKGREL` environment variable says otherwise: when the same version
has to be packaged again (a packaging fix, not a new release), set `PKGREL=2`, then 3, and so on. To build by hand, run
`makepkg -f` in `packaging/aur/mudrix-bin` after filling it the same way, or take the PKGBUILD next to the CI tarball.

### Fedora and rpm-ostree systems (`packaging/fedora/mudrix.spec`)

The spec unpacks the tarball into `/usr` (the CEF runtime lands in `/usr/lib/mudrix`, listed in
`%files` as `%{_prefix}/lib/mudrix` even on Fedora's lib64 path) and requires the CEF runtime
libraries (`nss`, `nspr`, `mesa-libgbm`, `libxkbcommon`/`-x11`, `at-spi2-atk`, `cups-libs`,
`libXcomposite`/`libXdamage`/`libXfixes`/`libXrandr`, `pipewire-libs` for the dlopened
`libpipewire-0.3.so.0`), plus `gtk3`, `libappindicator-gtk3`, `alsa-lib` and
`gstreamer1-plugins-base`/`good`; `gstreamer1-plugins-bad-free` and `-libav` are recommended for more call codecs. A
normal rpm is what Bazzite and other rpm-ostree systems install, for example
`rpm-ostree install ./mudrix-<version>-1.fc43.x86_64.rpm`. RPM cannot take a `-` in a version, so a pre-release
`26.12.1-next.1` becomes `Version: 26.12.1`, `Release: 0.next.1`. CI fills the template and runs `rpmbuild -bb` on
`fedora:latest`; locally, put the tarball in `~/rpmbuild/SOURCES` and the filled spec in `~/rpmbuild/SPECS`, then run
`rpmbuild -bb ~/rpmbuild/SPECS/mudrix.spec`.

### Nix (flake)

`flake.nix` exposes `packages.x86_64-linux.mudrix`, `overlays.default` and `nixosModules.mudrix`. The package installs
the same tarball with `autoPatchelfHook` and a GTK/GStreamer wrapper; the bundled CEF runtime in
`lib/mudrix` is kept first on the wrapper's `LD_LIBRARY_PATH`, with the dlopened `pipewire` and
`fontconfig` libraries beside it. The currently published tarball predates CEF, so `nix/package.nix`
still adds the WebKitGTK 4.1 inputs when it fetches that pinned tarball itself; a locally built CI
tarball already bundles CEF and needs neither.

```sh
nix build .#mudrix                       # downloads the release tarball (its sha256 must be filled in first)
MUDRIX_TARBALL=$PWD/mudrix-26.12.2-linux-x86_64.tar.gz nix build --impure .#mudrix   # or a local one
nix flake check --no-build               # evaluates the flake without building the package
```

There is deliberately **no from-source Rust build**: it needs the whole Rust and Node toolchain and takes well over an
hour, which CI cannot afford for a packaging check. `nix/package.nix` takes `version`, `sha256` and `src` as arguments;
fill `sha256` with `nix store prefetch-file <tarball url>` once a release carries the tarball, or point `MUDRIX_TARBALL`
at a tarball you built. A `flake.lock` is not committed yet: the first evaluation resolves and locks nixpkgs in the store
copy, and `nix flake lock` in the repository would pin it.

In a NixOS configuration (as a flake input called `mudrix`):

```nix
{
  imports = [ inputs.mudrix.nixosModules.mudrix ];
  programs.mudrix = {
    enable = true;
    autostart = false;  # a system-wide XDG autostart entry; the app's own setting is per user
    tray = true;        # on GNOME, installs the AppIndicator extension
  };
}
```

The module's `package` option defaults to the flake's own package; `overlays.default` provides the same thing as
`pkgs.mudrix`, which is handy for `environment.systemPackages`.

### CEF Linux bundles

The default Linux bundle configuration (`tauri.conf.json`, `bundle.linux`) carries the full staged
CEF runtime: AppImage at `/usr/lib`, deb and rpm (the rpm below is built from the tarball by the
Fedora job) at `/usr/lib/mudrix`, beside the binary's `$ORIGIN/../lib/mudrix` lookup, with the
desktop entry as `chat.mudrix.desktop.desktop`. It keeps the existing GStreamer media dependencies,
does not install a setuid helper (staging strips setuid/setgid bits), does not disable Chromium's
sandbox, and does not change the desktop ID (`chat.mudrix.desktop`).

The deb's `postinst` (`src-tauri/linux/`) writes and loads an AppArmor profile that lets
`/usr/bin/mudrix-desktop` create user namespaces, which Ubuntu 23.10 and later otherwise deny;
`postrm` removes it. AppArmor older than 4.0 cannot read the profile and does not need it, so it is
skipped there. A copy without a profile (AppImage, unpacked tarball) checks for the sandbox before CEF
starts (`src/sandbox.rs`) and says what to install instead.

The Flatpak workflow packs the release binary the same way (`bin/` plus `lib/mudrix`, launched
through Zypak so the renderer sandbox survives). It builds no Tauri updater artifacts and exposes no
signing key: the sandboxed app checks the remote it was installed from through the Flatpak update
portal, or right away with **Check for updates**, which compares the running commit with the
repository's published ref. **Update now** calls `UpdateMonitor.Update` on the monitor from `CreateUpdateMonitor`.
Only `Done` completes the install. Quit and reopen externally to use the new deployment.

Bundle generation alone is not a pass: the AppImage's actual launch with Chromium's sandbox and the
normal Debian/Fedora install and update paths still have to be checked by hand (see
[TESTING.md](../TESTING.md)).
