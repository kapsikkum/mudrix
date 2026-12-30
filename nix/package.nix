# Mudrix for Nix: the prebuilt Linux tarball a release carries (a deb's usr/ tree plus LICENSE),
# wrapped so it runs on NixOS. There is deliberately no from-source build: compiling the Tauri app
# needs the whole Rust and Node toolchain and takes well over an hour, which CI cannot afford.
# See docs/BUILDING.md ("Nix").
{
  lib,
  stdenv,
  fetchurl,
  autoPatchelfHook,
  wrapGAppsHook3,
  alsa-lib,
  atk,
  at-spi2-atk,
  at-spi2-core,
  cairo,
  cups,
  dbus,
  expat,
  fontconfig,
  glib-networking,
  gst_all_1,
  gtk3,
  libayatana-appindicator,
  libgbm,
  libsoup_3,
  libxkbcommon,
  nss,
  nspr,
  pango,
  pipewire,
  systemd,
  webkitgtk_4_1,
  xorg,
  # The release the default `tarball` comes from. It follows the root package.json, which is the source
  # of truth for the version (RELEASING.md); a pre-release is spelled out in full, as in the tarball
  # name (26.12.1-next.1).
  version ? (builtins.fromJSON (builtins.readFile ../package.json)).version,
  # From the release tarball: `nix store prefetch-file <url>` prints it. A version bump moves the
  # tarball URL, so this is updated after a stable release (RELEASING.md) and is a placeholder again
  # for the next version until then.
  sha256 ? "sha256-HiqPDOGXmhJpq+EpQMl2RLuNHqmdAuQWoLya6WTEGTI=",
  # Point this at a tarball you built yourself (CI does, from the Linux job):
  #   MUDRIX_TARBALL=$PWD/mudrix-26.12.2-linux-x86_64.tar.gz nix build --impure .#mudrix
  # Not named `src`: `callPackage` would then fill it from `pkgs.src`, a removed package alias that
  # throws while nixpkgs is evaluated.
  tarball ? null,
}:
stdenv.mkDerivation {
  pname = "mudrix";
  inherit version;
  src = if tarball != null then tarball else fetchurl {
    url = "https://github.com/kapsikkum/mudrix/releases/download/v${version}/mudrix-${version}-linux-x86_64.tar.gz";
    inherit sha256;
  };

  # The tarball's only top-level directory is `usr`, so the default unpackPhase would cd into
  # it; installPhase needs both `usr/` and `LICENSE`, which are at the archive root.
  sourceRoot = ".";

  nativeBuildInputs = [
    autoPatchelfHook
    wrapGAppsHook3
  ];

  # What the binary and the bundled CEF runtime link at runtime. The web UI now renders in
  # libcef.so under lib/mudrix (found via the binary's $ORIGIN/../lib/mudrix runpath, whose
  # resources, ANGLE/Vulkan helpers and chrome-sandbox ship in the tarball), so the old
  # WebKitGTK 4.1 / libsoup inputs are gone. Unlike a nix-built GTK stack, the prebuilt
  # libcef.so starts with only a $ORIGIN runpath, so everything it links directly is listed
  # here for autoPatchelfHook: NSS/NSPR, GBM, ATK/AT-SPI, CUPS, D-Bus, expat, xkbcommon and
  # the X11 extensions, on top of GTK 3 for the shell window and the tray icon
  # (libayatana-appindicator, which libappindicator-sys dlopens). glib-networking still
  # provides the GIO TLS modules the shell itself uses. ALSA and GStreamer serve calls.
  buildInputs = [
    gtk3
    atk
    cairo
    pango
    at-spi2-atk
    at-spi2-core
    nss
    nspr
    libgbm
    cups
    dbus
    expat
    libxkbcommon
    # libudev.so.1 (device enumeration) lives in systemd's lib output
    (lib.getLib systemd)
    # dlopened by CEF/Skia at runtime, not linked by any shipped ELF; see preFixup
    (lib.getLib fontconfig)
    pipewire
    glib-networking
    libayatana-appindicator
    alsa-lib
    gst_all_1.gstreamer
    gst_all_1.gst-plugins-base
    gst_all_1.gst-plugins-good
    # H.264/AAC and friends: Matrix videos are mostly mp4, and the decoder lives in libav
    gst_all_1.gst-libav
    gst_all_1.gst-plugins-bad
    gst_all_1.gst-plugins-ugly
    xorg.libX11
    xorg.libXi
    xorg.libXtst
    xorg.libxcb
    xorg.libXcomposite
    xorg.libXdamage
    xorg.libXext
    xorg.libXfixes
    xorg.libXrandr
  ] ++ lib.optionals (tarball == null && lib.versionAtLeast "26.12.21" version) [
    # The pinned published tarball predates CEF. Local CI tarballs already bundle it.
    webkitgtk_4_1
    libsoup_3
  ];

  # The tarball holds usr/ (bin, applications, icons) and LICENSE at its root.
  installPhase = ''
    runHook preInstall

    mkdir -p $out
    cp -a usr/. $out/
    install -Dm644 LICENSE $out/share/licenses/mudrix/LICENSE

    runHook postInstall
  '';

  # Three things are found by path rather than through the rpath: the tray library, which
  # libappindicator-sys dlopens by soname; libpipewire-0.3.so.0 and libfontconfig.so.1, which
  # CEF dlopens (screen capture and Skia fontconfig), so autoPatchelfHook never adds them; and
  # the bundled CEF runtime itself, whose $ORIGIN runpath the deb relies on to prefer its own
  # ANGLE/Vulkan helpers. The sandbox helper (lib/mudrix/chrome-sandbox) is left exactly as
  # shipped: no --no-sandbox and no setuid wrapper, matching the deb.
  preFixup = ''
    gappsWrapperArgs+=(
      --prefix LD_LIBRARY_PATH : "$out/lib/mudrix:${lib.makeLibraryPath [ libayatana-appindicator pipewire (lib.getLib fontconfig) ]}"
      --prefix GST_PLUGIN_SYSTEM_PATH_1_0 : ${
        lib.makeSearchPath "lib/gstreamer-1.0" [
          gst_all_1.gst-plugins-base
          gst_all_1.gst-plugins-good
          gst_all_1.gst-libav
          gst_all_1.gst-plugins-bad
          gst_all_1.gst-plugins-ugly
        ]
      }
    )
  '';

  meta = {
    description = "End-to-end encrypted Matrix client";
    homepage = "https://github.com/kapsikkum/mudrix";
    license = lib.licenses.agpl3Only;
    # A release tarball with the compiled app, not something Nix builds from source.
    sourceProvenance = [ lib.sourceTypes.binaryNativeCode ];
    platforms = [ "x86_64-linux" ];
    mainProgram = "mudrix-desktop";
  };
}
