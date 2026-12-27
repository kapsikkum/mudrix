#!/usr/bin/env bash
# Stage the opt-in CEF Flatpak lane (#435) and fail-closed preflight it.
#
# Usage: stage-cef.sh [output-stage-dir]
#   default output: packaging/flatpak/stage-cef/ (gitignored, the
#   chat.mudrix.desktop-cef.yml manifest's `type: dir` source)
#
# Assembles the stage exactly as the CEF manifest's build-commands
# expect, from a prebuilt CEF artifact (never compiled here):
#   mudrix-desktop                 the CEF binary (ELF)
#   lib/mudrix/*                   CEF runtime files (stage-cef.mjs layout)
#   chat.mudrix.desktop.run        product launch wrapper (mimic pinned,
#                                  zypak-wrapper, no QA mock, no debug)
#   chat.mudrix.desktop.desktop / .metainfo.xml, icons/   (as production CI)
#
# If ZYPAK_BUILD_DIR is set, it also assembles a candidate files/
# tree exactly as the manifest build-commands would lay out /app and
# runs check-package-sandbox.sh against it with the production app id.
# That check is fail-closed: any missing file, setuid bit, forbidden
# flag, unpinned strategy or out-of-bounds permission stops the lane.
# Output and candidate paths must be FRESH (nonexistent): this script
# never deletes an existing tree.
#
# Inputs (env):
#   CEF_ARTIFACT_DIR   REQUIRED. Directory with bin/mudrix-desktop +
#                      lib/mudrix/* (from the cef-spike CI artifact).
#   ZYPAK_BUILD_DIR    optional prebuilt zypak-helper/zypak-sandbox/
#                      libzypak-*.so dir for the candidate check only
#                      (flatpak-builder builds the pinned Zypak itself).
#   AYATANA_LIB_DIR    optional libayatana/libdbusmenu libs for candidate check
#   CANDIDATE_DIR      optional fresh candidate-check path (default:
#                      <parent-of-output>/candidate-check)
#   EXPECTED_CEF_BIN_SHA256 / EXPECTED_CEF_LIBCEF_SHA256  exact-artifact
#                      pins, 64 lowercase hex, never empty. Defaults are
#                      the exact hashes of the verified artifact; override
#                      only to pin a different exact build. Production CI
#                      (.github/workflows/flatpak.yml) overrides both with
#                      the hashes of the artifact it just built, so the
#                      check ties the stage to that exact build instead of
#                      to a stale artifact.
#   METAINFO_RELEASE_VERSION  optional package.json version; when set, the
#                      staged metainfo's <release> version/date are rewritten
#                      (and verified) before SHA256SUMS is written, exactly
#                      as production CI staged the WebKit lane.
#
# Example:
#   CEF_ARTIFACT_DIR=/path/to/cef-artifact \
#   ZYPAK_BUILD_DIR=/path/to/zypak-build \
#     packaging/flatpak/cef-zypak/stage-cef.sh
set -euo pipefail
umask 077

script_dir=$(cd "$(dirname "$0")" && pwd)
flatpak_dir=$(cd "$script_dir/.." && pwd)
repo_root=$(cd "$flatpak_dir/../.." && pwd)
checker="$script_dir/check-package-sandbox.sh"
out=${1:-"$flatpak_dir/stage-cef"}
artifact=${CEF_ARTIFACT_DIR:-}
zypak_build=${ZYPAK_BUILD_DIR:-}
ayatana_dir=${AYATANA_LIB_DIR:-}
expect_bin_sha=${EXPECTED_CEF_BIN_SHA256:-ae112dba4d53f90f2f5717fd8cfa1ac68fe66ffdfe83b0a1f7e345a02ed34383}
expect_lib_sha=${EXPECTED_CEF_LIBCEF_SHA256:-8a308654d578022ecf01d3b6039fafba7c5ba1b0b9786e315989c775ba62c45c}

fail() { echo "FAIL: $*" >&2; exit 1; }
[[ $(id -u) -ne 0 ]] || fail "refusing to run as root"
case "$out" in /*../*|../*|*/..) fail "output path must not contain .. components: $out";; esac
[[ $out != "/" && $out != "$repo_root" ]] || fail "refusing unsafe output path: $out"
[[ ! -e $out ]] || fail "output already exists (fresh path required, nothing will be deleted): $out"
candidate=${CANDIDATE_DIR:-"$(dirname "$out")/candidate-check"}
case "$candidate" in /*../*|../*|*/..) fail "candidate path must not contain .. components: $candidate";; esac
[[ $candidate != "$out" ]] || fail "candidate path must differ from output"
[[ -n $artifact ]] || fail "CEF_ARTIFACT_DIR is required (directory with bin/mudrix-desktop + lib/mudrix/)"
# Complete runtime list, regular files only, no symlinks anywhere in
# the artifact (a symlinked runtime file could escape the artifact).
[[ -d $artifact && ! -L $artifact ]] || fail "CEF_ARTIFACT_DIR is not a real directory: $artifact"
symlinks=$(find "$artifact" -type l -print 2>/dev/null | head -n 5)
[[ -z $symlinks ]] || fail "CEF artifact contains symlinks (refusing): $symlinks"
[[ -f $artifact/bin/mudrix-desktop && ! -L $artifact/bin/mudrix-desktop ]] \
  || fail "CEF artifact missing regular bin/mudrix-desktop: $artifact"
for f in libcef.so libEGL.so libGLESv2.so libvk_swiftshader.so libvulkan.so.1 vk_swiftshader_icd.json \
         icudtl.dat resources.pak chrome_100_percent.pak chrome_200_percent.pak \
         v8_context_snapshot.bin chrome-sandbox locales/en-US.pak; do
  [[ -f $artifact/lib/mudrix/$f && ! -L $artifact/lib/mudrix/$f ]] \
    || fail "CEF artifact missing regular lib/mudrix/$f"
done
[[ -f $checker ]] || fail "checker not found: $checker"

check_sha() {
  local file=$1 want=$2 label=$3
  [[ $want =~ ^[0-9a-f]{64}$ ]] || fail "$label digest pin must be exactly 64 lowercase hex chars (got: '${want:-empty}')"
  local got; got=$(sha256sum "$file" | awk '{print $1}')
  [[ $got == "$want" ]] || fail "$label sha256 mismatch: got $got want $want ($file)"
  echo "ok: $label sha256=$got"
}
check_sha "$artifact/bin/mudrix-desktop" "$expect_bin_sha" cef-bin
check_sha "$artifact/lib/mudrix/libcef.so" "$expect_lib_sha" cef-libcef

mkdir -p "$(dirname "$out")" "$out/lib/mudrix" "$out/icons"
install -Dm755 "$artifact/bin/mudrix-desktop" "$out/mudrix-desktop"
cp -a "$artifact/lib/mudrix/." "$out/lib/mudrix/"
# Zypak fakes the setuid helper at runtime; the shipped chrome-sandbox must
# never carry setuid/setgid bits (Flatpak cannot ship them anyway).
chmod 0755 "$out/lib/mudrix/chrome-sandbox"
privileged=$(find "$out" -perm /6000 -print 2>/dev/null | head -n 5)
[[ -z $privileged ]] || fail "staged output contains setuid/setgid file(s) (refusing): $privileged"
# Product launch wrapper: mimic strategy pinned, CEF library path for
# Zypak's CEF support, no debug logging, no QA mock. Chromium's own
# sandbox is redirected by Zypak onto the Flatpak Spawn portal; there
# is deliberately no --no-sandbox here.
cat > "$out/chat.mudrix.desktop.run" <<'EOF'
#!/bin/sh
export ZYPAK_CEF_LIBRARY_PATH=/app/lib/mudrix/libcef.so
export ZYPAK_ZYGOTE_STRATEGY_SPAWN=0
exec /app/bin/zypak-wrapper /app/bin/mudrix-desktop "$@"
EOF
chmod 755 "$out/chat.mudrix.desktop.run"
if grep -Eq '(^|[[:space:]])--no-sandbox([[:space:]]|$)' "$out/chat.mudrix.desktop.run"; then
  fail "generated wrapper contains --no-sandbox"
fi
symlinks=$(find "$out" -type l -print 2>/dev/null | head -n 5)
[[ -z $symlinks ]] || fail "staged output contains symlinks (refusing): $symlinks"
install -Dm644 "$flatpak_dir/chat.mudrix.desktop.desktop" "$out/"
install -Dm644 "$flatpak_dir/chat.mudrix.desktop.metainfo.xml" "$out/"
install -Dm644 "$repo_root/apps/desktop/src-tauri/icons/32x32.png" "$out/icons/32x32.png"
install -Dm644 "$repo_root/apps/desktop/src-tauri/icons/128x128.png" "$out/icons/128x128.png"
install -Dm644 "$repo_root/apps/desktop/src-tauri/icons/128x128@2x.png" "$out/icons/256x256.png"
install -Dm644 "$repo_root/apps/desktop/src-tauri/icons/icon.png" "$out/icons/512x512.png"
# The metainfo's <release> carries the version and date of the build; the
# linter compares the version with the binary's (production CI sets this).
if [[ -n ${METAINFO_RELEASE_VERSION:-} ]]; then
  case "$METAINFO_RELEASE_VERSION" in
    *'"'*|*/*|*$'\n'*) fail "METAINFO_RELEASE_VERSION contains a quote, slash or newline: $METAINFO_RELEASE_VERSION";;
  esac
  sed -i "s|<release version=\"[^\"]*\" date=\"[^\"]*\"|<release version=\"$METAINFO_RELEASE_VERSION\" date=\"$(date -u +%F)\"|" \
    "$out/chat.mudrix.desktop.metainfo.xml"
  grep -Fq "version=\"$METAINFO_RELEASE_VERSION\"" "$out/chat.mudrix.desktop.metainfo.xml" \
    || fail "staged metainfo release version was not rewritten to $METAINFO_RELEASE_VERSION"
fi
# Per-build digest pin for the complete staged tree: every staged file's
# sha256 relative to the stage root (written last, after the metainfo
# rewrite), for later comparison.
(cd "$out" && find . -type f ! -name SHA256SUMS -print0 | LC_ALL=C sort -z | xargs -0 sha256sum) > "$out/SHA256SUMS" \
  || fail "failed to write staged digest manifest"
echo "staged CEF lane: $out (from $artifact)"

# Candidate /app-layout tree + fail-closed preflight (production id).
if [[ -n $zypak_build && -x $zypak_build/zypak-helper && -x $zypak_build/zypak-sandbox ]]; then
  [[ ! -e $candidate ]] || fail "candidate path already exists (fresh path required, nothing will be deleted): $candidate"
  mkdir -p "$candidate/files/bin" "$candidate/files/lib/mudrix"
  install -Dm755 "$out/mudrix-desktop" "$candidate/files/bin/mudrix-desktop"
  install -Dm755 "$out/chat.mudrix.desktop.run" "$candidate/files/bin/chat.mudrix.desktop"
  cp -a "$out/lib/mudrix/." "$candidate/files/lib/mudrix/"
  wrapper_src="$zypak_build/../zypak-wrapper.sh"
  [[ -f $wrapper_src ]] || fail "zypak-wrapper.sh not found next to ZYPAK_BUILD_DIR: $wrapper_src"
  install -Dm755 "$wrapper_src" "$candidate/files/bin/zypak-wrapper.sh"
  ln -sf zypak-wrapper.sh "$candidate/files/bin/zypak-wrapper"
  install -Dm755 "$zypak_build/zypak-helper" "$zypak_build/zypak-sandbox" "$candidate/files/bin/"
  install -Dm755 "$zypak_build"/libzypak-preload-*.so "$candidate/files/lib/"
  if [[ -d $ayatana_dir ]]; then
    cp -a "$ayatana_dir"/libayatana-*.so.* "$ayatana_dir"/libdbusmenu-*.so.* "$candidate/files/lib/" 2>/dev/null || true
  fi
  # Metadata mirroring chat.mudrix.desktop-cef.yml finish-args (the
  # checker validates bounds; keep the two in sync when they change).
  cat > "$candidate/metadata" <<'EOF'
[Application]
name=chat.mudrix.desktop
runtime=org.gnome.Platform/x86_64/51
sdk=org.gnome.Sdk/x86_64/51
command=chat.mudrix.desktop
[Context]
shared=ipc;network;
sockets=fallback-x11;pulseaudio;wayland;
devices=dri;
filesystems=xdg-download;xdg-documents;xdg-pictures;xdg-videos;
[Session Bus Policy]
org.freedesktop.Notifications=talk
org.kde.StatusNotifierWatcher=talk
org.mpris.MediaPlayer2.*=talk
EOF
  MUDRIX_PACKAGE_EXPECT_ID=chat.mudrix.desktop bash "$checker" "$candidate/files" "$candidate/metadata"
  echo "PASS: staged CEF candidate preflight (candidate: $candidate)"
else
  echo "note: ZYPAK_BUILD_DIR unset or missing prebuilt Zypak — candidate preflight skipped (flatpak-builder builds Zypak from the pinned manifest module; run check-package-sandbox.sh on the built /app tree in CI)"
fi
