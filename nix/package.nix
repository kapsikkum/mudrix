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
  gtk3,
  glib-networking,
  gst_all_1,
  libayatana-appindicator,
  libsoup_3,
  webkitgtk_4_1,
  xorg,
  # The release the default `tarball` comes from. It follows the root package.json, which is the source
  # of truth for the version (RELEASING.md); a pre-release is spelled out in full, as in the tarball
  # name (26.12.1-next.1).
  version ? (builtins.fromJSON (builtins.readFile ../package.json)).version,
  # From the release tarball: `nix store prefetch-file <url>` prints it. A version bump moves the
  # tarball URL, so this is updated after a stable release (RELEASING.md) and is a placeholder again
  # for the next version until then.
  sha256 ? "sha256-eA0PTiKreuaIIEk5ZXWtfnM+5h4ATgPoBTVaUVkYuzA=",
  # Point this at a tarball you built yourself (CI does, from the Linux job):
  #   MUDRIX_TARBALL=$PWD/mudrix-26.12.2-linux-x86_64.tar.gz nix build --impure .#mudrix
  # Not named `src`: `callPackage` would then fill it from `pkgs.src`, a removed package alias that
  # throws while nixpkgs is evaluated.
  tarball ? fetchurl {
    url = "https://github.com/kapsikkum/mudrix/releases/download/v${version}/mudrix-${version}-linux-x86_64.tar.gz";
    inherit sha256;
  },
}:
stdenv.mkDerivation {
  pname = "mudrix";
  inherit version;
  src = tarball;

  # The tarball's only top-level directory is `usr`, so the default unpackPhase would cd into
  # it; installPhase needs both `usr/` and `LICENSE`, which are at the archive root.
  sourceRoot = ".";

  nativeBuildInputs = [
    autoPatchelfHook
    wrapGAppsHook3
  ];

  # What the binary links or loads at runtime: the WebKitGTK 4.1 webview, GTK 3, the tray icon
  # (libayatana-appindicator, which libappindicator-sys dlopens), glib-networking (https in the webview), ALSA and GStreamer for calls, and X11
  # for input and idle detection.
  buildInputs = [
    webkitgtk_4_1
    libsoup_3
    gtk3
    # TLS for the webview: without it WebKitGTK cannot load a single https image or video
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
  ];

  # The tarball holds usr/ (bin, applications, icons) and LICENSE at its root.
  installPhase = ''
    runHook preInstall

    mkdir -p $out
    cp -a usr/. $out/
    install -Dm644 LICENSE $out/share/licenses/mudrix/LICENSE

    runHook postInstall
  '';

  # Two things are found by path rather than through the rpath: the tray library, which
  # libappindicator-sys dlopens by soname, and GStreamer's plugins. The wrapper is built in fixupPhase.
  preFixup = ''
    gappsWrapperArgs+=(
      --prefix LD_LIBRARY_PATH : ${lib.makeLibraryPath [ libayatana-appindicator ]}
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
    description = "Simple, secure, magical Matrix client";
    homepage = "https://github.com/kapsikkum/mudrix";
    license = lib.licenses.agpl3Only;
    # A release tarball with the compiled app, not something Nix builds from source.
    sourceProvenance = [ lib.sourceTypes.binaryNativeCode ];
    platforms = [ "x86_64-linux" ];
    mainProgram = "mudrix-desktop";
  };
}
