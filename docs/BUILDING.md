# Building

| App     | Command                 | Result                                                                   |
| ------- | ----------------------- | ------------------------------------------------------------------------ |
| Web     | `npm run build`         | `apps/web/dist/` (or `docker build -t mudrix .`)                         |
| Desktop | `npm run desktop:build` | `target/release/bundle/`, for the platform you build on                  |
| iOS     | `npm run ios:build`     | `apps/ios/build/Build/Products/Release-iphoneos/Mudrix.app`              |
| Android | `npm run android:build` | `apps/android/app/build/outputs/apk/gplay/release/app-gplay-release.apk` |

`npm run desktop:release` builds the desktop app with updater artifacts (it needs `TAURI_SIGNING_PRIVATE_KEY` and its
password in the environment, see [SIGNING.md](SIGNING.md)).

On Linux the CEF distribution is pinned in `apps/desktop/cef-distribution.json` and verified before
build/staging (`apps/desktop/scripts/verify-cef-distribution.mjs`); the official distribution has no
H.264/AAC decode, and the codec-enabled candidate path plus acceptance gate are in [CEF_CODECS.md](CEF_CODECS.md).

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

`mudrix-bin` copies `usr/` from the release tarball and lists the libraries the prebuilt binary needs
(`webkit2gtk-4.1`, `gtk3`, `libayatana-appindicator`, `gst-plugins-base`/`good`). CI fills `_version`, `pkgver`,
`pkgrel` and `sha256sums` for the local tarball and runs `makepkg --nodeps --holdver` on `archlinux:latest`, because
nothing is compiled there. `pkgrel` is 1 unless the `PKGREL` environment variable says otherwise: when the same version
has to be packaged again (a packaging fix, not a new release), set `PKGREL=2`, then 3, and so on. To build by hand, run
`makepkg -f` in `packaging/aur/mudrix-bin` after filling it the same way, or take the PKGBUILD next to the CI tarball.

### Fedora and rpm-ostree systems (`packaging/fedora/mudrix.spec`)

The spec unpacks the tarball into `/usr` and requires `webkit2gtk4.1`, `gtk3`, `libappindicator-gtk3`, `alsa-lib` and
`gstreamer1-plugins-base`/`good`; `gstreamer1-plugins-bad-free` and `-libav` are recommended for more call codecs. A
normal rpm is what Bazzite and other rpm-ostree systems install, for example
`rpm-ostree install ./mudrix-<version>-1.fc43.x86_64.rpm`. RPM cannot take a `-` in a version, so a pre-release
`26.12.1-next.1` becomes `Version: 26.12.1`, `Release: 0.next.1`. CI fills the template and runs `rpmbuild -bb` on
`fedora:latest`; locally, put the tarball in `~/rpmbuild/SOURCES` and the filled spec in `~/rpmbuild/SPECS`, then run
`rpmbuild -bb ~/rpmbuild/SPECS/mudrix.spec`.

### Nix (flake)

`flake.nix` exposes `packages.x86_64-linux.mudrix`, `overlays.default` and `nixosModules.mudrix`. The package installs
the same tarball with `autoPatchelfHook` and a GTK/GStreamer wrapper, so it runs against nixpkgs' WebKitGTK 4.1.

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

### CEF native package parity candidate (Linux prototype)

The `fix/cef-native-packages` branch can be built with a manual Desktop
dispatch and the `cef-spike` input. Besides the raw startup artifact, it
tries the existing `.deb`, `.rpm`, and AppImage formats without signing
or publishing. The default Linux bundle configuration carries these files.
It puts the full staged runtime at `usr/lib/mudrix` relative to the
package root, beside the binary's existing `$ORIGIN/../lib/mudrix` lookup.
It keeps the existing GStreamer media dependencies and does not install
a setuid helper, disable Chromium's sandbox, or change the desktop ID.

This lane is for disposable QA only. In particular, check the AppImage's
actual launch with Chromium's sandbox, normal Debian/Fedora install and
update paths, and the extra WebKitGTK dependency currently injected into
the native package metadata by the stock Tauri bundler. Bundle generation
alone is not a pass for any of those checks.
