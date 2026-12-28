#!/usr/bin/env bash
# Fail-closed sandbox preflight for CEF/Zypak Flatpak packages (#435):
# the disposable QA package (default) and the opt-in product lane
# (MUDRIX_PACKAGE_EXPECT_ID=chat.mudrix.desktop, which additionally
# requires the mimic strategy pinned in the wrapper and forbids any
# QA mock launcher in the product wrapper).
#
# Usage:
#   check-package-sandbox.sh <app-files-dir> [metadata-file]
#   check-package-sandbox.sh --self-test
#
# <app-files-dir> is a Flatpak app files/ tree (bin/, lib/). The metadata file
# defaults to <app-files-dir>/../metadata when present.
#
# This checker proves only package shape: layout, wrapper contents, file modes
# and Flatpak permissions. It does NOT prove renderer isolation at runtime;
# cef-flatpak-zypak-smoke.sh does that (nested namespaces + seccomp filters).
# Any doubt is a failure: this script never warns-and-continues.
set -uo pipefail

QA_ID=chat.mudrix.qa.CefZypak
fail=0
err() { echo "FAIL: $*" >&2; fail=1; }
ok() { echo "ok: $*"; }

# Production app source must keep Chromium's native sandbox: no setuid-helper
# selection (environment override, helper-path discovery, or setuid-mode
# probing) and no quoted sandbox-weakening flags returned to CEF. Patterns
# target code constructs (quoted strings / env names), not prose mentions.
# Upstream's Flatpak sandbox-off branch (bb052f599) is explicitly rejected.
check_app_source() {
  local app_src=$1
  local before=$fail
  grep -Eq 'CHROME_DEVEL_SANDBOX' "$app_src" \
    && err "app source selects a sandbox helper via CHROME_DEVEL_SANDBOX: $app_src"
  grep -Eq '"chrome-sandbox"|0o4000' "$app_src" \
    && err "app source discovers/selects a setuid sandbox helper: $app_src"
  grep -Eq '"--(no-sandbox|disable-setuid-sandbox|disable-seccomp-filter-sandbox|disable-dev-shm-usage|single-process|no-zygote-sandbox)"' "$app_src" \
    && err "app source returns a sandbox-weakening Chromium flag: $app_src"
  [[ $fail -eq $before ]] && ok "app source selects no setuid sandbox helper and returns no sandbox-weakening flags"
}

check_tree() {
  local root=$1 metadata=${2:-}
  local expect_id=${MUDRIX_PACKAGE_EXPECT_ID:-$QA_ID}
  [[ -d $root ]] || { err "not a directory: $root"; return 1; }
  [[ -z $metadata && -f $root/../metadata ]] && metadata=$root/../metadata

  # --- required upstream CEF layout (stage-cef.mjs) + Zypak install layout ---
  local required=(
    bin/mudrix-desktop
    bin/zypak-wrapper
    bin/zypak-helper
    bin/zypak-sandbox
    lib/mudrix/libcef.so
    lib/mudrix/resources.pak
    lib/mudrix/icudtl.dat
    lib/mudrix/chrome_100_percent.pak
    lib/mudrix/chrome_200_percent.pak
    lib/mudrix/v8_context_snapshot.bin
    lib/mudrix/locales/en-US.pak
  )
  local f
  for f in "${required[@]}"; do
    [[ -f $root/$f ]] || err "missing required file: $f"
  done
  for f in bin/mudrix-desktop bin/zypak-helper bin/zypak-sandbox; do
    if [[ -f $root/$f ]]; then
      head -c 4 "$root/$f" | grep -q "$(printf '\177ELF')" || err "not an ELF binary: $f"
    fi
  done
  # All seven Zypak preload libraries (upstream Makefile install target).
  local lib
  for lib in libzypak-preload-host.so libzypak-preload-host-mimic-strategy.so \
             libzypak-preload-host-spawn-strategy.so libzypak-preload-host-spawn-strategy-close.so \
             libzypak-preload-child.so libzypak-preload-child-mimic-strategy.so \
             libzypak-preload-child-spawn-strategy.so; do
    [[ -f $root/lib/$lib ]] || err "missing Zypak library: lib/$lib"
  done

  # --- no setuid anywhere in the package ---
  local suid
  suid=$(find "$root" -perm -4000 -print 2>/dev/null | head -n 5)
  [[ -z $suid ]] || err "setuid file(s) present (Flatpak cannot ship setuid helper): $suid"
  ok "no setuid files"

  # --- wrapper scripts: the only sanctioned launch path is zypak-wrapper ---
  local wrappers=()
  local w
  for w in "$root"/bin/*; do
    [[ -f $w ]] || continue
    head -c 2 "$w" 2>/dev/null | grep -q '#!' && wrappers+=("$w")
  done
  [[ ${#wrappers[@]} -gt 0 ]] || err "no wrapper script in bin/"
  local found_zypak=0 found_cefpath=0 found_mimic=0
  for w in "${wrappers[@]}"; do
    grep -q 'zypak-wrapper' "$w" && found_zypak=1
    grep -q 'ZYPAK_CEF_LIBRARY_PATH=/app/lib/mudrix/libcef.so' "$w" && found_cefpath=1
    grep -q 'ZYPAK_ZYGOTE_STRATEGY_SPAWN=0' "$w" && found_mimic=1
    if [[ $expect_id != "$QA_ID" ]]; then
      grep -Fq 'mock_homeserver' "$w" && err "product wrapper must not contain the QA mock launcher: $w"
      grep -Fq 'ZYPAK_DEBUG' "$w" && err "product wrapper must not enable Zypak debug logging (QA wrappers only): $w"
    fi
    # Exact-token matches only: Chromium's internal --no-zygote-sandbox is
    # added by Chromium itself at runtime (also on native runs) and must not
    # be supplied by our packaging.
    if grep -Eq '(^|[[:space:]"'"'"'=])--no-sandbox([[:space:]"'"'"']|$)' "$w"; then
      err "wrapper disables Chromium sandbox (--no-sandbox): $w"
    fi
    for forbidden in --single-process --disable-setuid-sandbox --disable-seccomp-filter-sandbox \
               --disable-dev-shm-usage --no-zygote-sandbox; do
      grep -Fq -- "$forbidden" "$w" && err "wrapper contains forbidden flag $forbidden: $w"
    done
    grep -Fq 'CHROME_DEVEL_SANDBOX' "$w" && err "wrapper sets CHROME_DEVEL_SANDBOX: $w"
    grep -Eq 'flatpak-spawn[[:space:]]+--host' "$w" && err "wrapper uses flatpak-spawn --host: $w"
  done
  [[ $found_zypak -eq 1 ]] || err "no wrapper invokes zypak-wrapper"
  [[ $found_cefpath -eq 1 ]] || err "no wrapper sets ZYPAK_CEF_LIBRARY_PATH=/app/lib/mudrix/libcef.so (CEF support)"
  if [[ $expect_id != "$QA_ID" && $found_mimic -ne 1 ]]; then
    err "product wrapper does not pin mimic strategy (ZYPAK_ZYGOTE_STRATEGY_SPAWN=0); fail closed without proven isolation"
  fi
  ok "wrapper launch path is zypak-wrapper with ZYPAK_CEF_LIBRARY_PATH"

  # --- app source must not grow a sandbox-off fast path ---
  local repo_root
  repo_root=$(cd "$(dirname "$0")/../../.." && pwd)
  if [[ -f $repo_root/apps/desktop/src-tauri/src/lib.rs ]]; then
    check_app_source "$repo_root/apps/desktop/src-tauri/src/lib.rs"
  fi

  # --- Flatpak metadata permissions ---
  if [[ -n $metadata && -f $metadata ]]; then
    grep -Eq "^name=${expect_id}\$" "$metadata" || err "metadata name is not the expected id $expect_id: $metadata"
    if grep -E '^filesystems=' "$metadata" | grep -qE '(^|;|filesystems=)(host|home|/|\*)(;|$)'; then
      err "metadata grants host/home filesystem access"
    fi
    if grep -E '^sockets=' "$metadata" | grep -q 'system-bus'; then
      err "metadata grants system-bus socket"
    fi
    if grep -E '^devices=' "$metadata" | grep -qE '(^|;|devices=)all(;|$)'; then
      err "metadata grants all devices"
    fi
    if grep -E '^talk-names=' "$metadata" | grep -qE 'org\.freedesktop\.Flatpak(;|$)'; then
      err "metadata talks to org.freedesktop.Flatpak (host spawn); Zypak uses the default portal access instead"
    fi
    # Flatpak metadata also encodes talk permissions under [Session Bus Policy] as
    # `name=talk` lines (stage-cef.sh), which the talk-names check above cannot see:
    # `org.freedesktop.Flatpak=talk` there is the same host-spawn grant.
    if grep -Eq '^[[:space:]]*org\.freedesktop\.Flatpak(\.\*)?[[:space:]]*=[[:space:]]*talk([[:space:];]|$)' "$metadata"; then
      err "metadata [Session Bus Policy] talks to org.freedesktop.Flatpak (host spawn); Zypak uses the default portal access instead"
    fi
    [[ $fail -eq 0 ]] && ok "metadata permissions within bounds for $expect_id ($metadata)"
  else
    err "no metadata file supplied or found (expected <files>/../metadata)"
  fi
}

self_test() {
  local tmp
  tmp=$(mktemp -d) || return 1
  trap 'rm -rf "$tmp"' RETURN
  local good=$tmp/good/files bad=$tmp/bad/files
  local f
  for root in "$good" "$bad"; do
    mkdir -p "$root/bin" "$root/lib/mudrix/locales"
    for f in bin/mudrix-desktop bin/zypak-helper bin/zypak-sandbox \
             lib/libzypak-preload-host.so lib/libzypak-preload-host-mimic-strategy.so \
             lib/libzypak-preload-host-spawn-strategy.so lib/libzypak-preload-host-spawn-strategy-close.so \
             lib/libzypak-preload-child.so lib/libzypak-preload-child-mimic-strategy.so \
             lib/libzypak-preload-child-spawn-strategy.so \
             lib/mudrix/libcef.so lib/mudrix/resources.pak lib/mudrix/icudtl.dat \
             lib/mudrix/chrome_100_percent.pak lib/mudrix/chrome_200_percent.pak \
             lib/mudrix/v8_context_snapshot.bin lib/mudrix/locales/en-US.pak; do
      printf '\177ELF-fixture' > "$root/$f"
    done
    printf '#!/bin/sh\nexec /app/bin/zypak-wrapper /app/bin/mudrix-desktop "$@"\n' > "$root/bin/zypak-wrapper"
    mkdir -p "$(dirname "$root")"
  done
  cat > "$good/bin/$QA_ID" <<EOF
#!/bin/sh
export ZYPAK_CEF_LIBRARY_PATH=/app/lib/mudrix/libcef.so
exec /app/bin/zypak-wrapper /app/bin/mudrix-desktop "\$@"
EOF
  cp "$good/bin/$QA_ID" "$bad/bin/$QA_ID"
  printf '#!/bin/sh\nexec /app/bin/mudrix-desktop --no-sandbox "$@"\n' >> "$bad/bin/$QA_ID"
  chmod 755 "$good/bin/$QA_ID" "$bad/bin/$QA_ID"
  cat > "$tmp/good/metadata" <<EOF
[Application]
name=$QA_ID
runtime=org.gnome.Platform/x86_64/51
command=$QA_ID
[Context]
shared=ipc;
sockets=x11;
EOF
  sed 's/sockets=x11;/sockets=x11;system-bus;/' "$tmp/good/metadata" > "$tmp/bad/metadata"

  echo "self-test: good fixture must pass"
  fail=0; check_tree "$good" "$tmp/good/metadata"
  [[ $fail -eq 0 ]] || { echo "self-test FAIL: good fixture rejected" >&2; return 1; }
  echo "self-test: bad fixture (--no-sandbox wrapper + system-bus) must fail"
  fail=0; check_tree "$bad" "$tmp/bad/metadata"
  [[ $fail -eq 1 ]] || { echo "self-test FAIL: bad fixture accepted" >&2; return 1; }

  # Tampered fixture: only the [Session Bus Policy] host-spawn grant is wrong (the good
  # tree and wrapper), so passing it would mean the D-Bus check above is blind.
  local tampered=$tmp/tampered
  cp -a "$tmp/good" "$tampered"
  cat > "$tampered/metadata" <<EOF
[Application]
name=$QA_ID
runtime=org.gnome.Platform/x86_64/51
command=$QA_ID
[Context]
shared=ipc;
sockets=x11;
[Session Bus Policy]
org.freedesktop.Flatpak=talk
EOF
  echo "self-test: tampered fixture (org.freedesktop.Flatpak=talk in [Session Bus Policy]) must fail"
  fail=0; check_tree "$tampered/files" "$tampered/metadata"
  [[ $fail -eq 1 ]] || { echo "self-test FAIL: session-bus-policy tampered fixture accepted" >&2; return 1; }

  # Product-lane fixtures: production id, production permissions model,
  # mimic strategy pinned in the wrapper.
  local prod=$tmp/prod/files
  mkdir -p "$tmp/prod"
  cp -a "$good" "$prod"
  rm -f "$prod/bin/$QA_ID"
  cat > "$prod/bin/chat.mudrix.desktop" <<'EOF'
#!/bin/sh
export ZYPAK_CEF_LIBRARY_PATH=/app/lib/mudrix/libcef.so
export ZYPAK_ZYGOTE_STRATEGY_SPAWN=0
exec /app/bin/zypak-wrapper /app/bin/mudrix-desktop "$@"
EOF
  chmod 755 "$prod/bin/chat.mudrix.desktop"
  cat > "$tmp/prod/metadata" <<'EOF'
[Application]
name=chat.mudrix.desktop
runtime=org.gnome.Platform/x86_64/51
sdk=org.gnome.Sdk/x86_64/51
command=chat.mudrix.desktop
[Context]
shared=ipc;network;
sockets=x11;pulseaudio;wayland;
devices=dri;
filesystems=xdg-download;xdg-documents;xdg-pictures;xdg-videos;
EOF
  echo "self-test: product fixture (mimic pinned) must pass"
  fail=0; MUDRIX_PACKAGE_EXPECT_ID=chat.mudrix.desktop check_tree "$prod" "$tmp/prod/metadata"
  [[ $fail -eq 0 ]] || { echo "self-test FAIL: product fixture rejected" >&2; return 1; }
  echo "self-test: product fixture without mimic pin must fail"
  sed -i '/ZYPAK_ZYGOTE_STRATEGY_SPAWN/d' "$prod/bin/chat.mudrix.desktop"
  fail=0; MUDRIX_PACKAGE_EXPECT_ID=chat.mudrix.desktop check_tree "$prod" "$tmp/prod/metadata"
  [[ $fail -eq 1 ]] || { echo "self-test FAIL: unpinned product fixture accepted" >&2; return 1; }
  echo "self-test: product fixture with Zypak debug logging must fail"
  sed -i '/ZYPAK_CEF_LIBRARY_PATH/a export ZYPAK_ZYGOTE_STRATEGY_SPAWN=0\nexport ZYPAK_DEBUG=1' "$prod/bin/chat.mudrix.desktop"
  fail=0; MUDRIX_PACKAGE_EXPECT_ID=chat.mudrix.desktop check_tree "$prod" "$tmp/prod/metadata"
  [[ $fail -eq 1 ]] || { echo "self-test FAIL: debug-logging product fixture accepted" >&2; return 1; }

  # App-source fixtures: the production source must stay fail-closed.
  echo "self-test: app source checks (setuid helper selection, weakening flags)"
  local clean_src=$tmp/clean-lib.rs bad_src=$tmp/bad-lib.rs
  cat > "$clean_src" <<'EOF'
fn chromium_args() -> Vec<(String, Option<String>)> { Vec::new() }
EOF
  fail=0; check_app_source "$clean_src"
  [[ $fail -eq 0 ]] || { echo "self-test FAIL: clean app source rejected" >&2; return 1; }
  printf '%s\n' 'std::env::set_var("CHROME_DEVEL_SANDBOX", helper);' > "$bad_src"
  fail=0; check_app_source "$bad_src"
  [[ $fail -eq 1 ]] || { echo "self-test FAIL: CHROME_DEVEL_SANDBOX app source accepted" >&2; return 1; }
  printf '%s\n' 'let p = dir.join("chrome-sandbox"); let m = meta.mode() & 0o4000 != 0;' > "$bad_src"
  fail=0; check_app_source "$bad_src"
  [[ $fail -eq 1 ]] || { echo "self-test FAIL: setuid helper discovery accepted" >&2; return 1; }
  printf '%s\n' 'vec!["--disable-setuid-sandbox".into()]' > "$bad_src"
  fail=0; check_app_source "$bad_src"
  [[ $fail -eq 1 ]] || { echo "self-test FAIL: --disable-setuid-sandbox app source accepted" >&2; return 1; }
  printf '%s\n' 'vec!["--no-sandbox".into()]' > "$bad_src"
  fail=0; check_app_source "$bad_src"
  [[ $fail -eq 1 ]] || { echo "self-test FAIL: --no-sandbox app source accepted" >&2; return 1; }
  echo "self-test PASS"
}

if [[ ${1:-} == --self-test ]]; then
  self_test
  exit $?
fi
[[ $# -ge 1 ]] || { echo "usage: $0 <app-files-dir> [metadata-file] | --self-test" >&2; exit 2; }
check_tree "$1" "${2:-}"
if [[ $fail -ne 0 ]]; then
  echo "FAIL: package sandbox preflight" >&2
  exit 1
fi
echo "PASS: package sandbox preflight ($1)"
