#!/usr/bin/env bash
# Disposable Flatpak migration gate (#435): WebKitGTK -> CEF -> rollback.
# Same app id (chat.mudrix.desktop) + branch (qa-migration) in a PRIVATE
# Flatpak user installation/profile. Transitions are real Flatpak repo
# exports + named-remote reinstall deployment changes (plain
# `flatpak update` cannot resolve the hardlinked runtime's origin remote
# in the private install), never a raw binary swap inside a running
# profile. --unshare=network kept for every launch; the synthetic mock
# runs on loopback inside each launch's outer sandbox.
# No production files changed; evidence stays under $run.
#
# Usage: migration-flatpak.sh   (no args; ~4 minutes)
# Inputs (env, defaults are the exact tested scratch artifacts):
#   WEBKIT_BIN, CEF_ARTIFACT_DIR, ZYPAK_BUILD_DIR, QA_MOCK_HOMESERVER,
#   AYATANA_LIB_DIR, RUNTIME_DEPLOY, SMOKE_BASE,
#   EXPECTED_WEBKIT_SHA256 / EXPECTED_CEF_BIN_SHA256 / EXPECTED_CEF_LIBCEF_SHA256
set -uo pipefail
umask 077

base=${SMOKE_BASE:-/tmp/opencode/mudrix-cef-flatpak-upgrade-qa}
if [[ $base != /* || ! -d $base ]] || ! run=$(mktemp -d "$base/run.XXXXXXXX"); then
  printf 'Cannot create a private run directory under %s\n' "$base" >&2
  exit 1
fi
run_token=$(basename "$run")
id=chat.mudrix.desktop
branch=qa-migration
results="$run/RESULTS.txt"
: > "$results"
echo "run=$run token=$run_token id=$id branch=$branch" | tee -a "$results"

fail() { echo "FAIL: $*" | tee -a "$results" >&2; exit 1; }
note() { echo "$*" | tee -a "$results"; }

webkit_bin=${WEBKIT_BIN:-/tmp/opencode/mudrix-cef-release-migration-qa/webkit-extract/usr/bin/mudrix-desktop}
cef_art=${CEF_ARTIFACT_DIR:-/tmp/opencode/mudrix-cef-release-migration-qa/cef-2d006ce6e}
zypak_build=${ZYPAK_BUILD_DIR:-/tmp/opencode/mudrix-cef-flatpak-zypak/zypak/build}
mock_src=${QA_MOCK_HOMESERVER:-/tmp/opencode/mudrix-flatpak-product-qa/mock_homeserver.py}
ayatana_dir=${AYATANA_LIB_DIR:-/tmp/opencode/mudrix-flatpak-product-qa/builds/v2/files/lib}
runtime_deploy=${RUNTIME_DEPLOY:-/tmp/opencode/mudrix-flatpak-product-qa/home/.local/share/flatpak/runtime/org.gnome.Platform}
expect_webkit_sha=${EXPECTED_WEBKIT_SHA256:-bc6f2a97979e4a9ceeb2eba3172c1cfb8794d223a03fd06ec053f238ab73e1da}
expect_cef_bin_sha=${EXPECTED_CEF_BIN_SHA256:-ae112dba4d53f90f2f5717fd8cfa1ac68fe66ffdfe83b0a1f7e345a02ed34383}
expect_cef_lib_sha=${EXPECTED_CEF_LIBCEF_SHA256:-8a308654d578022ecf01d3b6039fafba7c5ba1b0b9786e315989c775ba62c45c}

expect_sha() { # file expected label
  local got
  got=$(sha256sum "$1" | awk '{print $1}')
  echo "$3 sha256=$got file=$1" >> "$results"
  [[ $got == "$2" ]] || fail "hash mismatch for $3: got $got want $2 ($1) — exact artifact layout wrong, stopping"
}
[[ -f $webkit_bin && -f $cef_art/bin/mudrix-desktop && -f $cef_art/lib/mudrix/libcef.so ]] \
  || fail "exact artifacts missing (webkit=$webkit_bin cef=$cef_art) — stopping"
expect_sha "$webkit_bin" "$expect_webkit_sha" webkit-bin
expect_sha "$cef_art/bin/mudrix-desktop" "$expect_cef_bin_sha" cef-bin
expect_sha "$cef_art/lib/mudrix/libcef.so" "$expect_cef_lib_sha" cef-libcef
[[ -x $zypak_build/zypak-helper && -f $mock_src && -d $runtime_deploy ]] \
  || fail "zypak build / mock / runtime deploy missing — stopping"
sha256sum "$mock_src" "$zypak_build/zypak-helper" | sed 's|/tmp/opencode/||' >> "$results"

find_tool() {
  local n=$1 p=$2
  if command -v "$n" >/dev/null 2>&1; then command -v "$n";
  elif [[ -x $p ]]; then echo "$p"; else echo ""; fi
}
xdotool=$(find_tool xdotool /nix/store/kp3h1i4rqqn58f6wcavi2hrvl5n4nzhq-xdotool-4.20260303.1/bin/xdotool)
capture=$(find_tool import /nix/store/8v793n92zi6apwmazy23gqhc8raszg6p-imagemagick-7.1.2-34/bin/import)
tess=$(find_tool tesseract /nix/store/zzr6g84ywcq2larlqw9scz9x5lnj98w3-tesseract-5.5.3/bin/tesseract)
xclip=$(find_tool xclip "")
[[ -z $xclip ]] && for c in /nix/store/*-xclip-*/bin/xclip; do [[ -x $c ]] && { xclip=$c; break; }; done
[[ -n $xdotool && -n $capture && -n $tess && -n $xclip ]] \
  || fail "host QA tools missing (xdotool/import/tesseract/xclip) — stopping"

# --- scoped process helpers (same model as cef-zypak smoke harness) ---
app_pid= portal_pid= x_pid= bus_pid= clip_pid=
marker="$run/home/.var/app/$id/data/chat.mudrix.desktop/cef"
qa_mock_log="$run/home/.var/app/$id/qa-mock-http.log"
snapshot_file="$run/pids-before.txt"
descendants_of() {
  local root=${1:-}
  [[ -n $root && -d /proc/$root ]] || return 0
  local -a queue=("$root"); local -A seen=(); local cur kid kids
  while ((${#queue[@]})); do
    cur=${queue[0]}; queue=("${queue[@]:1}")
    [[ -n ${seen[$cur]:-} ]] && continue
    seen[$cur]=1; printf '%s\n' "$cur"
    kids=$(pgrep -P "$cur" 2>/dev/null || true)
    for kid in $kids; do queue+=("$kid"); done
  done
}
marker_pids() {
  local path pid
  for path in /proc/[0-9]*/cmdline; do
    pid=${path%/cmdline}
    if grep -qzxF -- "--user-data-dir=$marker" "$path" 2>/dev/null; then
      printf '%s\n' "${pid##*/}"
    fi
  done
}
own_pid_set() {
  { descendants_of "${app_pid:-}"; descendants_of "${portal_pid:-}"; marker_pids; } \
    | sort -un | { if [[ -f $snapshot_file ]]; then grep -vxF -f "$snapshot_file"; else cat; fi; } || true
}
is_alive() {
  local p=${1:-}
  [[ -n $p && -e /proc/$p ]] || return 1
  ! grep -qE '^State:[[:space:]]*Z' "/proc/$p/status" 2>/dev/null
}
kill_pids() { # pid... : TERM, grace, KILL, verify (only these pids)
  local grace=${1:-6}; shift || true
  local p i alive=""
  for p in "$@"; do [[ -n $p ]] && kill -TERM "$p" 2>/dev/null || true; done
  for ((i=0;i<grace;i++)); do
    alive=""; for p in "$@"; do is_alive "$p" && alive="$alive $p"; done
    [[ -z $alive ]] && break; sleep 1
  done
  for p in $alive; do kill -KILL "$p" 2>/dev/null || true; done
  sleep 0.5
  alive=""
  for p in "$@"; do is_alive "$p" && alive="$alive $p"; done
  [[ -z $alive ]]
}
kill_app_launch() {
  # Only this launch: descendants of its timeout root + marker pids.
  local own pids
  pids=$({ descendants_of "${app_pid:-}"; marker_pids; printf '%s\n' "${app_pid:-}"; } | sed '/^$/d' | sort -un)
  kill_pids 6 $pids
}
cleanup_run() {
  local log="$run/cleanup.log"
  { echo "cleanup token=$run_token app=${app_pid:-} portal=${portal_pid:-} x=${x_pid:-} bus=${bus_pid:-} clip=${clip_pid:-}"; } > "$log" 2>/dev/null || return 0
  local own p alive="" left=""
  own=$({ descendants_of "${app_pid:-}"; descendants_of "${portal_pid:-}"
          printf '%s\n' "${app_pid:-}" "${x_pid:-}" "${portal_pid:-}" "${bus_pid:-}" "${clip_pid:-}"; } \
        | sed '/^$/d' | sort -un)
  kill_pids 6 $own || true
  wait 2>/dev/null || true
  for p in $own; do is_alive "$p" && left="$left $p"; done
  local mp; mp=$(marker_pids | sort -un)
  kill_pids 3 $mp || true
  for p in $mp; do is_alive "$p" && left="$left $p(marker)"; done
  { echo "leftovers:${left:-none}"; } >> "$log"
  [[ -z $left ]] && echo "cleanup ok" >> "$log"
  [[ -z $left ]]
}
trap 'cleanup_run || true' EXIT
is_own_row() {
  local c=${1:-}
  [[ $c == "/app/bin/mudrix-webkit"* || $c == "/app/bin/mudrix-desktop"* \
     || $c == "/proc/self/exe --type="* || $c == *"zypak-helper child "* \
     || $c == *"zypak-sandbox"* || $c == "flatpak-spawn --no-network"* \
     || $c == "/app/lib/mudrix/chrome-sandbox "* || $c == *"/WebKitWebProcess "* ]]
}

# --- private environment (never the real install/session/profile) ---
unset DISPLAY WAYLAND_DISPLAY DBUS_SESSION_BUS_ADDRESS DBUS_SYSTEM_BUS_ADDRESS XAUTHORITY \
      LD_LIBRARY_PATH CHROME_DEVEL_SANDBOX MUDRIX_WAYLAND
export HOME="$run/home" XDG_DATA_HOME="$run/home/data" XDG_CACHE_HOME="$run/home/cache"
export XDG_CONFIG_HOME="$run/home/config" XDG_RUNTIME_DIR="$run/runtime" FLATPAK_USER_DIR="$run/install"
mkdir -p "$HOME" "$XDG_DATA_HOME" "$XDG_CACHE_HOME" "$XDG_CONFIG_HOME" "$XDG_RUNTIME_DIR" "$FLATPAK_USER_DIR/runtime" \
  || fail 'cannot create private HOME/XDG/Flatpak paths'
chmod 700 "$XDG_RUNTIME_DIR" || fail 'cannot make the runtime directory private'
if ! flatpak info --user org.gnome.Platform//51 > "$run/runtime-info.txt" 2>&1; then
  cp -al -- "$runtime_deploy" "$FLATPAK_USER_DIR/runtime/" || fail "hardlink runtime failed"
  flatpak info --user org.gnome.Platform//51 > "$run/runtime-info.txt" 2>&1 || fail "GNOME 51 runtime unavailable"
fi
flatpak info --user --show-commit org.gnome.Platform//51 >> "$results" 2>/dev/null || true
portal_bin=$(dirname "$(dirname "$(command -v flatpak)")")/libexec/flatpak-portal
[[ -x $portal_bin ]] || fail "flatpak-portal broker not found at $portal_bin"

# --- build dirs (both engines, identical finish-args) ---
prep_common() {
  local build=$1
  mkdir -p "$build/files/bin" "$build/files/lib/qa"
  cp -a -- "$ayatana_dir"/libayatana-*.so.* "$ayatana_dir"/libdbusmenu-*.so.* "$build/files/lib/" 2>/dev/null || true
  install -Dm644 "$mock_src" "$build/files/lib/qa/mock_homeserver.py"
  cat > "$build/metadata" <<EOF
[Application]
name=$id
runtime=org.gnome.Platform/x86_64/51
sdk=org.gnome.Sdk/x86_64/51
command=$id
EOF
  flatpak build-finish --command="$id" --share=ipc --socket=x11 \
    --talk-name=org.kde.StatusNotifierWatcher --talk-name=org.freedesktop.Notifications \
    "$build" > "$run/finish-$(basename "$build").log" 2>&1 || fail "build-finish failed for $build"
}
mock_snippet='python3 /app/lib/qa/mock_homeserver.py 8765 "$HOME/.var/app/chat.mudrix.desktop/qa-mock-http.log" >/dev/null 2>&1 &
n=0
while [ "$n" -lt 50 ]; do
  python3 -c '\''import socket; s=socket.socket(); s.settimeout(0.2); raise SystemExit(0 if s.connect_ex(("127.0.0.1", 8765)) == 0 else 1)'\'' && break
  n=$((n + 1)); sleep 0.1
done'

build_webkit="$run/build-webkit"; build_cef="$run/build-cef"
prep_common "$build_webkit"
ln -- "$webkit_bin" "$build_webkit/files/bin/mudrix-webkit"
{ echo '#!/bin/sh'; echo 'export SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt'; echo "$mock_snippet"; echo 'exec /app/bin/mudrix-webkit "$@"'; } > "$build_webkit/files/bin/$id"
chmod 755 "$build_webkit/files/bin/$id"

prep_common "$build_cef"
mkdir -p "$build_cef/files/lib/mudrix"
ln -- "$cef_art/bin/mudrix-desktop" "$build_cef/files/bin/mudrix-desktop"
cp -al -- "$cef_art/lib/mudrix/." "$build_cef/files/lib/mudrix/"
install -Dm755 "$zypak_build/../zypak-wrapper.sh" "$build_cef/files/bin/zypak-wrapper.sh"
ln -sf zypak-wrapper.sh "$build_cef/files/bin/zypak-wrapper"
install -Dm755 "$zypak_build/zypak-helper" "$zypak_build/zypak-sandbox" "$build_cef/files/bin/"
install -Dm755 "$zypak_build"/libzypak-preload-*.so "$build_cef/files/lib/"
{ echo '#!/bin/sh'
  echo 'export ZYPAK_CEF_LIBRARY_PATH=/app/lib/mudrix/libcef.so'
  echo 'export ZYPAK_ZYGOTE_STRATEGY_SPAWN=0'
  echo 'export ZYPAK_DEBUG=1'
  echo 'export SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt'
  echo "$mock_snippet"
  echo 'exec /app/bin/zypak-wrapper /app/bin/mudrix-desktop "$@"'; } > "$build_cef/files/bin/$id"
chmod 755 "$build_cef/files/bin/$id"

# --- private bus + portal broker + repo ---
cat > "$run/dbus.conf" <<EOF
<busconfig>
 <type>session</type>
 <listen>unix:path=$XDG_RUNTIME_DIR/bus</listen>
 <auth>EXTERNAL</auth>
 <policy context="default">
  <allow send_destination="*" eavesdrop="true"/>
  <allow eavesdrop="true"/>
  <allow own="*"/>
 </policy>
</busconfig>
EOF
export DBUS_SESSION_BUS_ADDRESS="unix:path=$XDG_RUNTIME_DIR/bus"
dbus-daemon --config-file="$run/dbus.conf" --nofork > "$run/dbus.log" 2>&1 &
bus_pid=$!
sleep 0.5
"$portal_bin" > "$run/portal.log" 2>&1 &
portal_pid=$!
sleep 1
kill -0 "$portal_pid" 2>/dev/null || fail "flatpak-portal died early"

repo="$run/repo"; mkdir -p "$repo"
current_commit=""
deploy_ref() { # label builddir install-or-update
  local label=$1 build=$2 mode=$3
  flatpak build-export "$repo" "$build" "$branch" > "$run/export-$label.log" 2>&1 \
    || fail "build-export $label failed (see $run/export-$label.log)"
  flatpak remote-add --user --if-not-exists --no-gpg-verify qa-migration "file://$repo" > "$run/remote-add-$label.log" 2>&1 || true
  if [[ $mode == install ]]; then
    flatpak install --user -y --no-deps --no-related qa-migration "$id//$branch" > "$run/install-$label.log" 2>&1 \
      || fail "initial install $label failed (see $run/install-$label.log)"
  else
    # Plain `flatpak update` fails here: the hardlinked GNOME runtime
    # deployment's origin remote (qa-staging, from the source install)
    # does not exist in this private install. Installing the new commit
    # explicitly from the named private remote is the same real
    # deployment change without touching the runtime origin.
    flatpak remote-ls qa-migration > "$run/remote-ls-$label.log" 2>&1 || true
    flatpak install --user -y --reinstall --no-deps --no-related qa-migration "$id//$branch" > "$run/update-$label.log" 2>&1 \
      || fail "install-as-update to $label failed (see $run/update-$label.log)"
  fi
  local now; now=$(flatpak info --user --show-commit "$id/x86_64/$branch" 2>/dev/null | awk '{print $1}')
  [[ $now =~ ^[0-9a-f]{64}$ ]] || fail "no deployed Flatpak commit for $label"
  note "ref $label commit=$now (previous:${current_commit:-none})"
  if [[ $mode != install && -n $current_commit && $now == "$current_commit" ]]; then
    fail "deployment did not change at $label (commit unchanged)"
  fi
  current_commit=$now
  local loc; loc=$(flatpak info --user --show-location "$id/x86_64/$branch" 2>/dev/null)
  [[ $loc == "$FLATPAK_USER_DIR/app/$id/x86_64/$branch/$now" ]] || fail "deployment path is not the expected private commit: $loc"
  note "deployment location=$loc"
  if [[ $label == *webkit* ]]; then
    expect_sha "$loc/files/bin/mudrix-webkit" "$expect_webkit_sha" 'installed WebKit binary'
  else
    expect_sha "$loc/files/bin/mudrix-desktop" "$expect_cef_bin_sha" 'installed CEF binary'
    expect_sha "$loc/files/lib/mudrix/libcef.so" "$expect_cef_lib_sha" 'installed libcef'
  fi
}

# --- Xvfb + helpers ---
exec 3>"$run/displayfd"
Xvfb -displayfd 3 -screen 0 1440x960x24 -nolisten tcp > "$run/xvfb.log" 2>&1 &
x_pid=$!
exec 3>&-
for ((i=0;i<60;i++)); do [[ -s $run/displayfd ]] && break; sleep 0.2; done
display_number=$(cat "$run/displayfd")
[[ $display_number =~ ^[0-9]+$ ]] && kill -0 "$x_pid" 2>/dev/null || fail 'private Xvfb display unavailable'
export DISPLAY=":$display_number" GDK_BACKEND=x11
window=""
screenshot_ocr() {
  local label=$1
  timeout 15 "$capture" -window "$window" "$run/$label.png" 2>>"$run/capture.log" || return 1
  timeout 15 "$tess" "$run/$label.png" stdout > "$run/$label-ocr.txt" 2>/dev/null || true
}
ocr_lower() { tr 'A-Z' 'a-z' < "$1" 2>/dev/null | tr '\n' ' '; }
is_home() {
  local label=$1 text
  screenshot_ocr "$label" || return 1
  text=$(ocr_lower "$run/$label-ocr.txt")
  [[ $text != *"welcome to mudrix"* ]] \
    && { [[ $text == *home* ]] || [[ $text == *"search rooms"* ]] || [[ $text == *"get started"* ]]; }
}
wait_home() {
  local label=$1 limit=$2 i=0
  while (( i < limit )); do is_home "$label" && return 0; sleep 1; i=$((i+1)); done
  return 1
}
wait_ocr_contains() {
  local label=$1 needle=$2 limit=$3 i=0
  while (( i < limit )); do
    screenshot_ocr "$label" || true
    ocr_lower "$run/$label-ocr.txt" | grep -q "$needle" && return 0
    sleep 1; i=$((i+1))
  done; return 1
}
mock_login_count() {
  if [[ -f $qa_mock_log ]]; then grep -c '^POST /_matrix/client/v3/login$' "$qa_mock_log" || true; else echo 0; fi
}
wait_mock_contains() {
  local needle=$1 limit=$2 i=0
  while (( i < limit )); do
    [[ -f $qa_mock_log ]] && grep -q "$needle" "$qa_mock_log" 2>/dev/null && return 0
    sleep 1; i=$((i+1))
  done; return 1
}
xd_click() { timeout 10 "$xdotool" mousemove --window "$window" "$1" "$2" click 1 2>>"$run/xdotool.log" || true; }
xd_replace() {
  timeout 10 "$xdotool" key --clearmodifiers ctrl+a 2>>"$run/xdotool.log" || true
  timeout 10 "$xdotool" type --clearmodifiers --delay 30 -- "$1" 2>>"$run/xdotool.log" || true
}
xd_paste() { timeout 10 "$xdotool" key --clearmodifiers ctrl+a ctrl+v 2>>"$run/xdotool.log" || true; }

BROWSER_EXACT="/app/bin/mudrix-webkit "
capture_topology() {
  local dest=$1
  local tsv="${dest%.txt}.tsv"
  local desc_app desc_portal own_list p cmd ppid filters nnp depth is_browser typ marker_cmd marker_env nosandbox ancestry selfexe
  desc_app=$(mktemp "$run/.desc-app.XXXXXX"); desc_portal=$(mktemp "$run/.desc-portal.XXXXXX")
  descendants_of "${app_pid:-}" > "$desc_app" 2>/dev/null || true
  descendants_of "${portal_pid:-}" > "$desc_portal" 2>/dev/null || true
  own_list=$(own_pid_set)
  { echo "run_token=$run_token dest=$dest app_root=${app_pid:-} portal_root=${portal_pid:-} browser_exact=$BROWSER_EXACT"
    echo "marker=$marker"; echo "own_pids=$(printf '%s\n' $own_list | grep -c . || true)"; } > "$dest" 2>&1 || true
  printf 'pid\tppid\tbrowser\ttype\tfilters\tnnp\tpidns\tnetns\tmntns\tuserns\tdepth\tmarker_cmd\tmarker_env\tnosandbox\tancestry\tselfexe\n' > "$tsv"
  for p in $own_list; do
    [[ $p == $$ || ! -r /proc/$p/status || ! -r /proc/$p/cmdline ]] && continue
    cmd=$(tr '\0' ' ' < "/proc/$p/cmdline" 2>/dev/null)
    is_own_row "$cmd" || continue
    { echo "-- pid $p --"
      grep -E '^(Name|Pid|PPid|NSpid|Uid|Gid|CapEff|Seccomp|Seccomp_filters|NoNewPrivs):' "/proc/$p/status" 2>/dev/null
      echo -n "ns:"; for n in user pid net mnt ipc; do printf ' %s=%s' "$n" "$(readlink /proc/$p/ns/$n 2>/dev/null)"; done; echo
      printf '%s\n' "$cmd"; } >> "$dest" 2>&1 || true
    ppid=$(awk '/^PPid:/{print $2}' "/proc/$p/status" 2>/dev/null)
    filters=$(awk '/^Seccomp_filters:/{print $2}' "/proc/$p/status" 2>/dev/null)
    nnp=$(awk '/^NoNewPrivs:/{print $2}' "/proc/$p/status" 2>/dev/null)
    depth=$(awk '/^NSpid:/{print NF-1}' "/proc/$p/status" 2>/dev/null)
    is_browser=0; [[ $cmd == "$BROWSER_EXACT" ]] && is_browser=1
    typ=$(printf '%s' "$cmd" | grep -oE -- '--type=[^ ]+' | head -1)
    marker_cmd=0; [[ $cmd == *"$marker"* ]] && marker_cmd=1
    marker_env=0
    if (tr '\0' '\n' < "/proc/$p/environ") 2>/dev/null | grep -qxF "MUDRIX_CEF_QA_RUN_ID=$run_token"; then marker_env=1; fi
    nosandbox=0
    [[ $cmd == "--no-sandbox "* || $cmd == *" --no-sandbox "* || $cmd == *" --no-sandbox" ]] && nosandbox=1
    ancestry="-"
    if grep -qx "$p" "$desc_app" 2>/dev/null && grep -qx "$p" "$desc_portal" 2>/dev/null; then ancestry="AP";
    elif grep -qx "$p" "$desc_app" 2>/dev/null; then ancestry="A";
    elif grep -qx "$p" "$desc_portal" 2>/dev/null; then ancestry="P"; fi
    selfexe=0
    [[ $cmd == "/app/bin/mudrix-"* || $cmd == "/proc/self/exe"* ]] && selfexe=1
    printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$p" "$ppid" "$is_browser" "$typ" "${filters:-}" "${nnp:-}" \
      "$(readlink /proc/$p/ns/pid 2>/dev/null)" "$(readlink /proc/$p/ns/net 2>/dev/null)" \
      "$(readlink /proc/$p/ns/mnt 2>/dev/null)" "$(readlink /proc/$p/ns/user 2>/dev/null)" "${depth:-}" \
      "$marker_cmd" "$marker_env" "$nosandbox" "$ancestry" "$selfexe" >> "$tsv" 2>/dev/null || true
  done
  rm -f "$desc_app" "$desc_portal"
}

launch() { # label timeout logname
  local label=$1 tmo=$2 log=$3
  snapshot_file="$run/pids-before-$label.txt"
  { for d in /proc/[0-9]*; do basename "$d"; done | sort -n > "$snapshot_file"; } 2>/dev/null || : > "$snapshot_file"
  timeout "$tmo" flatpak run --user --unshare=network --nodevice=all \
    --env=MUDRIX_CEF_QA_RUN_ID="$run_token" "$id" > "$run/$log" 2>&1 &
  app_pid=$!
  window=""
  local i
  for ((i=0;i<45;i++)); do
    if ! kill -0 "$app_pid" 2>/dev/null; then
      local rc=0; wait "$app_pid" || rc=$?; app_pid=""
      echo "launch $label exited rc=$rc before window; tail:" >> "$results"
      tail -n 25 "$run/$log" >> "$results" 2>/dev/null || true
      fail "launch $label died rc=$rc (see $run/$log)"
    fi
    window=$(timeout 10 "$xdotool" search --onlyvisible --name '^Mudrix' 2>>"$run/xdotool.log" | head -1 || true)
    [[ -n $window ]] && break
    sleep 1
  done
  [[ -n $window ]] || fail "launch $label produced no window in 45s"
  note "launched $label window=$window app_root=$app_pid"
}
close_launch() { # label require_clean
  local label=$1 require=$2 i rc=0 alive
  timeout 10 "$xdotool" windowclose "$window" 2>>"$run/xdotool.log" || true
  for ((i=0;i<8;i++)); do kill -0 "${app_pid:-}" 2>/dev/null || break; sleep 1; done
  if [[ -n ${app_pid:-} ]] && kill -0 "$app_pid" 2>/dev/null; then
    note "close $label: still alive after windowclose+grace; scoped TERM of launch subtree"
    kill_app_launch || true
  fi
  if [[ -n ${app_pid:-} ]]; then wait "$app_pid" || rc=$?; fi
  app_pid=""
  note "close $label rc=$rc require_clean=$require"
  if [[ $require == 1 && $rc -ne 0 ]]; then fail "close $label not clean rc=$rc"; fi
  return 0
}
corestore_name=""
inventory() { # label
  local label=$1 dataroot="$run/home/.var/app/$id/data/chat.mudrix.desktop"
  local store state
  state=$(find "$dataroot" -name 'matrix-sdk-state.sqlite3' 2>/dev/null | head -1)
  store=$(dirname "${state:-none}")
  {
    echo "label=$label store_dir=${store:-NOT-FOUND}"
    find "$dataroot" -type f -printf '%P\t%s\t%TY-%Tm-%TdT%TH:%TM:%TS\n' 2>/dev/null | sort
    echo ---sha256-keyfiles---
    find "$store" -maxdepth 1 -type f -size -5M -exec sha256sum {} + 2>/dev/null | sed "s|$dataroot/||" | sort -k2
    find "$dataroot" -name 'tauri_localhost_0.localstorage' -exec sha256sum {} + 2>/dev/null | sed "s|$dataroot/||"
  } > "$run/inventory-$label.txt" 2>&1 || true
  if [[ -z $state ]]; then note "inventory $label: NO core-store matrix-sdk-state.sqlite3 found under $dataroot"; return 1; fi
  local name; name=$(basename "$store")
  # store dir is .../dev/mudrix-<uuid>; record uuid dir + parent
  local uuiddir; uuiddir=$(basename "$(dirname "$store")")
  note "inventory $label: store=$store devdir=$uuiddir"
  if [[ -z $corestore_name ]]; then corestore_name="$uuiddir/$name"
  elif [[ $corestore_name != "$uuiddir/$name" ]]; then
    fail "core-store directory changed: was $corestore_name now $uuiddir/$name"
  fi
  local clog="$dataroot/logs/mudrix.log"
  if [[ -f $clog ]]; then
    cp "$clog" "$run/core-$label.log" 2>/dev/null || true
    grep -E 'restore_session|Restoring Matrix auth|Done building the Client|cef_migration|Starting to build' "$run/core-$label.log" 2>/dev/null \
      | tail -n 8 | sed "s/^/core-$label: /" >> "$results" || true
  fi
  return 0
}
login_steps() { # prefix-label s1
  local prefix=$1
  python3 - "$run/$prefix-welcome.png" <<'PYEOF' || fail "unexpected welcome layout for login (expected 1280x820) — stopping"
import struct, sys
d = open(sys.argv[1], 'rb').read(24)
sys.exit(0 if struct.unpack('!II', d[16:24]) == (1280, 820) else 1)
PYEOF
  xd_click 780 300
  wait_ocr_contains "$prefix-edit-server" 'server address' 15 || fail "server-address screen not reached (see $run/$prefix-edit-server-ocr.txt)"
  local server_value='http://127.0.0.1:8765'
  printf '%s' "$server_value" | timeout 30 "$xclip" -selection clipboard -quiet -in 2>>"$run/xclip.log" &
  clip_pid=$!
  local clip_ok=0 i
  for ((i=0;i<8;i++)); do
    [[ $(timeout 5 "$xclip" -selection clipboard -out 2>/dev/null) == "$server_value" ]] && { clip_ok=1; break; }
    sleep 1
  done
  [[ $clip_ok -eq 1 ]] || fail "clipboard round-trip failed — exact blocker"
  xd_click 630 300; xd_paste
  screenshot_ocr "$prefix-server-after-paste" || true
  if ! wait_mock_contains 'GET /_matrix/client/versions' 5; then
    xd_click 630 300; xd_replace "$server_value"; screenshot_ocr "$prefix-server-first-typing" || true
    xd_click 630 300; xd_replace "$server_value"; screenshot_ocr "$prefix-server-second-typing" || true
    wait_mock_contains 'GET /_matrix/client/versions' 12 \
      || fail "mock received no versions GET after paste+retype (in-sandbox loopback unreachable?)"
  fi
  if [[ -n ${clip_pid:-} ]]; then kill "$clip_pid" 2>/dev/null || true; wait "$clip_pid" 2>/dev/null || true; clip_pid=""; fi
  screenshot_ocr "$prefix-server-entered" || true
  xd_click 814 251
  local applied=0 atext
  for ((i=0;i<15;i++)); do
    screenshot_ocr "$prefix-server-applied" || true
    atext=$(ocr_lower "$run/$prefix-server-applied-ocr.txt")
    if [[ $atext == *8765* && $atext != *"server address"* ]]; then applied=1; break; fi
    sleep 1
  done
  [[ $applied -eq 1 ]] || fail "server address not applied (see $run/$prefix-server-applied-ocr.txt)"
  xd_click 635 406; xd_replace 'qa'
  xd_click 635 497; xd_replace 'public-fixture-password'
  xd_click 635 600
  wait_home "$prefix-signedin" 45 || fail "not signed in within 45s (see $run/$prefix-signedin-ocr.txt)"
  [[ $(mock_login_count) -eq 1 ]] || fail "expected exactly 1 login POST, got $(mock_login_count)"
  note "login ok: Home reached, login POSTs=$(mock_login_count)"
}

# ================= STAGE 1: WebKit fresh login =================
deploy_ref s1-webkit "$build_webkit" install
BROWSER_EXACT="/app/bin/mudrix-webkit "
launch s1 240 s1-webkit.log
screenshot_ocr s1-welcome || fail "welcome screenshot failed s1"
wait_ocr_contains s1-welcome 'welcome to mudrix' 20 || note "s1 welcome OCR weak (continuing to layout+login steps)"
login_steps s1
capture_topology "$run/topology-s1-webkit.txt"
inventory s1-webkit-after-login || fail "no core-store after WebKit login"
close_launch s1 0
inventory s1-webkit-after-close || fail "core-store missing after WebKit close"
note "STAGE1 webkit login+Home posts=$(mock_login_count)"

# ================= STAGE 2: update to CEF (same id/branch/profile) =================
deploy_ref s3-cef "$build_cef" update
BROWSER_EXACT="/app/bin/mudrix-desktop "
launch s3 180 s3-cef.log
screenshot_ocr s3-cef-first || true
cef_ok=0
if wait_home s3-cef-home 45; then cef_ok=1; fi
if [[ $cef_ok -ne 1 ]]; then
  note "STAGE3 BLOCKER: CEF did not land on Home without re-login (see $run/s3-cef-home-ocr.txt); no login attempted"
  screenshot_ocr s3-cef-welcome || true
  capture_topology "$run/topology-s3-cef.txt" || true
  close_launch s3 1 || fail "CEF blocker stage did not close cleanly"
  inventory s3-cef-after-close || true
  note "RESULT migration=FAIL cef-account-not-found posts=$(mock_login_count)"
else
  note "STAGE3 cef Home without re-login posts=$(mock_login_count)"
  capture_topology "$run/topology-s3-cef.txt"
  # Hardened same-pid renderer assertions on this (CEF) launch only.
  tsv="$run/topology-s3-cef.tsv"
  nosb=$(awk -F'\t' 'NR>1 && $14==1{c++} END{print c+0}' "$tsv")
  [[ $nosb -eq 0 ]] || fail "exact --no-sandbox on own CEF rows: $nosb"
  browser_count=$(awk -F'\t' '$3==1 && $15~/A/{c++} END{print c+0}' "$tsv")
  [[ $browser_count -eq 1 ]] || fail "CEF sole-browser check failed count=$browser_count"
  browser_pid=$(awk -F'\t' '$3==1 && $15~/A/{print $1; exit}' "$tsv")
  browser_pidns=$(awk -F'\t' -v b="$browser_pid" '$1==b{print $7; exit}' "$tsv")
  browser_netns=$(awk -F'\t' -v b="$browser_pid" '$1==b{print $8; exit}' "$tsv")
  cand=""
  while IFS=$'\t' read -r cpid cppid cbr ctyp cfilt cnnp cpidns cnetns cmntns cunserns cdepth cmarkerc cmarkere cnosb canc cself; do
    [[ $cpid == pid || -z ${cpid:-} ]] && continue
    [[ $ctyp == --type=renderer && $cself == 1 && $cpid != "$browser_pid" \
       && $cfilt =~ ^[0-9]+$ && $cfilt -ge 2 && $cnnp == 1 && $cmarkerc == 1 \
       && -n $cpidns && -n $cnetns && $cpidns != "$browser_pidns" && $cnetns != "$browser_netns" ]] \
      && { cand=$cpid; break; }
  done < "$tsv"
  [[ -n $cand ]] || fail "CEF dedicated renderer same-pid proof failed (see $tsv)"
  note "CEF renderer proof: browser=$browser_pid candidate=$cand"
  awk -F'\t' -v c="$cand" '$1==c' "$tsv" >> "$results"
  close_launch s3 1
  inventory s3-cef-after-close || fail "core-store missing after CEF close"
  [[ $(mock_login_count) -eq 1 ]] || fail "duplicate login POST at CEF stage count=$(mock_login_count)"
  note "STAGE3 PASS posts=$(mock_login_count)"
fi

# ================= STAGE 4: rollback to WebKit (same id/branch/profile) =================
deploy_ref s4-webkit-rollback "$build_webkit" update
BROWSER_EXACT="/app/bin/mudrix-webkit "
launch s4 180 s4-webkit.log
screenshot_ocr s4-first || true
rollback_ok=0
if wait_home s4-rollback-home 45; then
  rollback_ok=1
  note "STAGE4 rollback Home without re-login posts=$(mock_login_count)"
  capture_topology "$run/topology-s4-rollback.txt" || true
  close_launch s4 0
  inventory s4-rollback-after-close || fail "core-store missing after rollback close"
else
  note "STAGE4 BLOCKER: rollback did not land on Home (see $run/s4-rollback-home-ocr.txt)"
  capture_topology "$run/topology-s4-rollback.txt" || true
  close_launch s4 0 || true
  inventory s4-rollback-after-close || true
fi

# ================= summary =================
posts=$(mock_login_count)
note "SUMMARY login_posts=$posts corestore=$corestore_name cef_ok=$cef_ok rollback_ok=$rollback_ok"
[[ $posts -eq 1 ]] || fail "final login POST count != 1 (got $posts)"
du -sh "$run/repo" "$run/home" 2>/dev/null | sed 's/^/disk /' >> "$results" || true
cleanup_run || fail "leftover own processes remain (see $run/cleanup.log)"
if [[ $cef_ok -eq 1 && $rollback_ok -eq 1 ]]; then
  note "RESULT migration-webkit-cef-rollback=PASS (see above stages)"
  echo "PASS: WebKit->CEF->rollback in disposable Flatpak, one login, Home each stage, CEF renderer proof, no leftovers. Evidence: $run"
else
  echo "FAIL: CEF stage did not find account (see $results); rollback attempted above. Evidence: $run"
  exit 1
fi
