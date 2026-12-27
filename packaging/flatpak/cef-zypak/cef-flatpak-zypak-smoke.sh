#!/usr/bin/env bash
# Opt-in, disposable CEF-in-Flatpak + Zypak smoke test (#435).
#
# Usage: cef-flatpak-zypak-smoke.sh [auto|spawn|mimic] [login]
#   login (mimic only): after welcome, drive the synthetic Matrix login
#   against the QA mock homeserver running on loopback INSIDE the outer
#   sandbox network namespace (--unshare=network is kept; no host
#   network/device/display sharing, no extra sandbox allowances), close,
#   reopen externally (second flatpak run), and require the reopened app
#   to land on Home with exactly one login POST in the mock log. The
#   mock and its launcher exist only in this disposable QA package.
#
# Builds a throwaway Flatpak (id chat.mudrix.qa.CefZypak, never the production
# id) from a prebuilt CEF artifact plus a prebuilt Zypak, runs it under a
# private Flatpak user installation, private D-Bus session (with the real
# flatpak-portal Spawn broker binary attached to that private bus), private
# HOME/profile and Xvfb display, and verifies:
#   1. the app reaches its welcome screen, and
#   2. topology scoped to this launch only (descendants of this run's
#      app/portal roots + unique --user-data-dir marker, minus the
#      prelaunch pid snapshot; no host-wide listings) shows ONE
#      dedicated renderer/content pid that itself is in pid+net
#      namespaces distinct from this run's sole browser, carries an
#      added seccomp filter and NoNewPrivs=1, and
#   3. no own process command line carries the exact --no-sandbox
#      token (even alongside --no-zygote-sandbox), and the app exits 0
#      (a bounded-timeout hang, rc=124, is a failure).
# Anything else is a failure. ZYPAK_DEBUG=1 is set inside the QA wrapper only
# so the evidence log records which strategy ran; production packaging must
# not ship debug logging.
#
# Inputs (environment, all required unless noted):
#   ARTIFACT_DIR      CEF artifact: bin/mudrix-desktop + lib/mudrix/* (stage-cef layout)
#   ZYPAK_BUILD_DIR   directory containing zypak-helper/zypak-sandbox/libzypak-*.so
#                     (build Zypak v2025.09 inside the GNOME 51 SDK; see README.md)
#   ZYPAK_WRAPPER     path to upstream zypak-wrapper.sh (default: $ZYPAK_BUILD_DIR/../zypak-wrapper.sh)
#   RUNTIME_DEPLOY    org.gnome.Platform deployment to hardlink into the private
#                     install (read-only reuse; no download). Optional when a
#                     --user GNOME 51 platform is already installed.
#   AYATANA_LIB_DIR   optional dir with libayatana-*/libdbusmenu-* libraries the
#                     tray code dlopens; without them the app panics on X11.
#   SMOKE_BASE        evidence root (default /tmp/opencode/mudrix-cef-flatpak-zypak)
#   XDOTOOL/IMPORT/TESSERACT  screenshot/OCR tools (PATH, then this host's Nix paths)
#   QA_MOCK_HOMESERVER        synthetic Matrix mock for `login` mode
#                             (default: trusted product-QA mock in scratch)
#   XCLIP                     clipboard tool for `login` mode (PATH or Nix store)
set -uo pipefail
umask 077

mode=${1:-auto}
case "$mode" in auto|spawn|mimic) ;; *) echo 'Expected auto|spawn|mimic' >&2; exit 2;; esac
qa_login=${2:-}
case "$qa_login" in ""|login) ;; *) echo 'Optional second argument must be: login' >&2; exit 2;; esac
if [[ $qa_login == login && $mode != mimic ]]; then
  echo "login gate is pinned to the proven mimic strategy (got mode=$mode)" >&2; exit 2
fi
app_timeout=55
[[ $qa_login == login ]] && app_timeout=180

script_dir=$(cd "$(dirname "$0")" && pwd)
checker="$script_dir/check-package-sandbox.sh"
artifact=${ARTIFACT_DIR:-/tmp/opencode/mudrix-cef-smoke/artifact}
zypak_build=${ZYPAK_BUILD_DIR:-/tmp/opencode/mudrix-cef-flatpak-zypak/zypak/build}
zypak_wrapper=${ZYPAK_WRAPPER:-$zypak_build/../zypak-wrapper.sh}
smoke_base=${SMOKE_BASE:-/tmp/opencode/mudrix-cef-flatpak-zypak}
id=chat.mudrix.qa.CefZypak
qa_mock_src=${QA_MOCK_HOMESERVER:-/tmp/opencode/mudrix-flatpak-product-qa/mock_homeserver.py}
qa_mock_log=""

fail() { echo "FAIL: $*" >&2; exit 1; }

# --- run-scoped process attribution -------------------------------------
# Evidence may only come from processes attributable to THIS launch:
# descendants of our own roots (the `timeout flatpak run` pid and our
# private flatpak-portal pid), or processes whose command line carries
# this run's unique --user-data-dir marker under $out, minus every pid
# that already existed in the prelaunch snapshot. Host-wide process
# listings (ps/pgrep/flatpak ps over all processes) are never used as
# evidence and unrelated command lines are never dumped.
app_pid= portal_pid= x_pid= bus_pid= clip_pid=
descendants_of() {
  local root=${1:-}
  [[ -n $root && -d /proc/$root ]] || return 0
  local -a queue=("$root")
  local -A seen=()
  local cur kid kids
  while ((${#queue[@]})); do
    cur=${queue[0]}; queue=("${queue[@]:1}")
    [[ -n ${seen[$cur]:-} ]] && continue
    seen[$cur]=1
    printf '%s\n' "$cur"
    kids=$(pgrep -P "$cur" 2>/dev/null || true)
    for kid in $kids; do queue+=("$kid"); done
  done
}
marker_pids() {
  local marker_re
  marker_re=$(printf '%s' "${marker:-}" | sed 's/[.[\*^]/\\&/g')
  [[ -n $marker_re ]] || return 0
  pgrep -f "$marker_re" 2>/dev/null || true
}
own_pid_set() {
  {
    descendants_of "${app_pid:-}"
    descendants_of "${portal_pid:-}"
    marker_pids
  } | sort -un | { [[ -f $out/pids-before.txt ]] && grep -vxF -f "$out/pids-before.txt" || cat; } || true
}
is_alive() {
  local p=${1:-}
  [[ -n $p && -e /proc/$p ]] || return 1
  ! grep -qE '^State:[[:space:]]*Z' "/proc/$p/status" 2>/dev/null
}
cleanup_run() {
  # Kill ONLY the recorded roots of this run, their descendants, and
  # marker-bearing processes (unique $out path). Never name-based kills:
  # other runs' identical QA apps and the real apps are untouchable here.
  local log="$out/cleanup.log"
  {
    echo "cleanup run_token=${run_token:-?} app_root=${app_pid:-} portal_root=${portal_pid:-} x_root=${x_pid:-} bus_root=${bus_pid:-}"
  } > "$log" 2>/dev/null || return 0
  local own p alive="" leftovers="" mp sweep_leftovers=""
  own=$({ descendants_of "${app_pid:-}"; descendants_of "${portal_pid:-}"
          printf '%s\n' "${app_pid:-}" "${x_pid:-}" "${portal_pid:-}" "${bus_pid:-}" "${clip_pid:-}"; } \
        | sed '/^$/d' | sort -un)
  for p in $own; do kill -TERM "$p" 2>/dev/null || true; done
  local i
  for ((i=0;i<10;i++)); do
    alive=""
    for p in $own; do is_alive "$p" && alive="$alive $p"; done
    [[ -z $alive ]] && break
    sleep 0.5
  done
  for p in $alive; do kill -KILL "$p" 2>/dev/null || true; done
  wait 2>/dev/null || true
  for p in $own; do is_alive "$p" && leftovers="$leftovers $p"; done
  # Marker sweep: catches nested children reparented when an intermediate
  # bwrap died (ancestry broken), still scoped by this run's unique path.
  mp=$(marker_pids | sort -un)
  for p in $mp; do is_alive "$p" && kill -TERM "$p" 2>/dev/null || true; done
  sleep 1
  for p in $mp; do is_alive "$p" && kill -KILL "$p" 2>/dev/null || true; done
  sleep 0.5
  for p in $mp; do is_alive "$p" && sweep_leftovers="$sweep_leftovers $p"; done
  {
    echo "own_pids_considered=$(printf '%s\n' $own | grep -c . || true)"
    echo "marker_pids_considered=$(printf '%s\n' $mp | grep -c . || true)"
    echo "leftovers:${leftovers:-none} marker_leftovers:${sweep_leftovers:-none}"
  } >> "$log" 2>/dev/null || true
  if [[ -n $leftovers || -n $sweep_leftovers ]]; then
    echo "LEFTOVER own processes remain for this run (see $log)" >&2
    return 1
  fi
  echo "cleanup ok: no processes of this run remain" >> "$log" 2>/dev/null || true
  return 0
}
is_own_row() {
  local c=${1:-}
  [[ $c == "/app/bin/mudrix-desktop"* || $c == "/proc/self/exe --type="* \
     || $c == *"zypak-helper child "* || $c == *"zypak-sandbox"* \
     || $c == "flatpak-spawn --no-network"* \
     || $c == "/app/lib/mudrix/chrome-sandbox "* ]]
}
[[ -f $artifact/bin/mudrix-desktop ]] || fail "ARTIFACT_DIR missing bin/mudrix-desktop: $artifact"
[[ -f $artifact/lib/mudrix/libcef.so ]] || fail "ARTIFACT_DIR missing lib/mudrix/libcef.so: $artifact"
[[ -x $zypak_build/zypak-helper && -x $zypak_build/zypak-sandbox ]] \
  || fail "ZYPAK_BUILD_DIR missing zypak-helper/zypak-sandbox: $zypak_build (see README.md)"
[[ -f $zypak_wrapper ]] || fail "ZYPAK_WRAPPER not found: $zypak_wrapper"
[[ -x $checker ]] || fail "checker not executable: $checker"
mkdir -p "$smoke_base" || fail "cannot create SMOKE_BASE: $smoke_base"
out=$(mktemp -d "$smoke_base/run.XXXXXXXX") || fail "mktemp failed under $smoke_base"
echo "$mode" > "$out/mode.txt"
echo "Evidence: $out"
# Unique identity for this launch only. $out is a fresh mktemp dir; every
# CEF subprocess of this run carries --user-data-dir under $marker, and
# the browser inherits MUDRIX_CEF_QA_RUN_ID (passed via flatpak run --env).
run_token=$(basename "$out")
marker="$out/home/.var/app/$id/cache/chat.mudrix.desktop/cef"
printf '%s\n' "$run_token" > "$out/run-token.txt"
printf '%s\n' "$marker" > "$out/run-marker.txt"
trap 'cleanup_run || true' EXIT
# Host-visible path of the mock log the in-sandbox stub appends to
# ($HOME inside the sandbox maps to ~/.var/app/<id> in this private HOME).
qa_mock_log="$out/home/.var/app/$id/qa-mock-http.log"
if [[ $qa_login == login ]]; then
  [[ -f $qa_mock_src ]] || fail "QA mock homeserver not found (login mode): $qa_mock_src — exact blocker, not running startup-only"
  sha256sum "$qa_mock_src" > "$out/qa-mock.sha256"
fi

flatpak_bin=$(command -v flatpak) || fail "flatpak not on PATH"
portal_bin=${FLATPAK_PORTAL_BIN:-$(dirname "$(dirname "$flatpak_bin")")/libexec/flatpak-portal}
[[ -x $portal_bin ]] || fail "flatpak-portal (Spawn broker) not found at $portal_bin; set FLATPAK_PORTAL_BIN"

find_tool() {
  local envv=$1 name=$2 nixpath=$3
  if [[ -n ${!envv:-} ]]; then echo "${!envv}";
  elif command -v "$name" >/dev/null 2>&1; then command -v "$name";
  elif [[ -x $nixpath ]]; then echo "$nixpath";
  else echo ""; fi
}
xdotool=$(find_tool XDOTOOL xdotool /nix/store/kp3h1i4rqqn58f6wcavi2hrvl5n4nzhq-xdotool-4.20260303.1/bin/xdotool)
capture=$(find_tool IMPORT_TOOL import /nix/store/8v793n92zi6apwmazy23gqhc8raszg6p-imagemagick-7.1.2-34/bin/import)
tess=$(find_tool TESSERACT tesseract /nix/store/zzr6g84ywcq2larlqw9scz9x5lnj98w3-tesseract-5.5.3/bin/tesseract)
[[ -n $xdotool && -n $capture && -n $tess ]] || fail "xdotool/import/tesseract required for welcome check (set XDOTOOL/IMPORT_TOOL/TESSERACT)"
xclip=""
if [[ $qa_login == login ]]; then
  xclip=$(find_tool XCLIP xclip "")
  if [[ -z $xclip ]]; then
    for cand in /nix/store/*-xclip-*/bin/xclip; do
      [[ -x $cand ]] && { xclip=$cand; break; }
    done
  fi
  [[ -n $xclip ]] || fail "xclip required for login clipboard paste (set XCLIP) — exact blocker"
fi

unset DISPLAY WAYLAND_DISPLAY DBUS_SESSION_BUS_ADDRESS DBUS_SYSTEM_BUS_ADDRESS XAUTHORITY \
      LD_LIBRARY_PATH CHROME_DEVEL_SANDBOX MUDRIX_WAYLAND
export HOME="$out/home" XDG_DATA_HOME="$out/home/data" XDG_CACHE_HOME="$out/home/cache"
export XDG_CONFIG_HOME="$out/home/config" XDG_RUNTIME_DIR="$out/runtime" FLATPAK_USER_DIR="$out/install"
mkdir -p "$HOME" "$XDG_DATA_HOME" "$XDG_CACHE_HOME" "$XDG_CONFIG_HOME" "$XDG_RUNTIME_DIR" "$FLATPAK_USER_DIR/runtime"
chmod 700 "$XDG_RUNTIME_DIR"

if ! flatpak info --user org.gnome.Platform//51 > "$out/runtime-info.txt" 2>&1; then
  runtime_deploy=${RUNTIME_DEPLOY:-/tmp/opencode/mudrix-flatpak-product-qa/home/.local/share/flatpak/runtime/org.gnome.Platform}
  [[ -d $runtime_deploy ]] || fail "GNOME 51 runtime not in private install and RUNTIME_DEPLOY missing: $runtime_deploy"
  cp -al -- "$runtime_deploy" "$FLATPAK_USER_DIR/runtime/" || fail "hardlinking runtime deploy failed"
  flatpak info --user org.gnome.Platform//51 > "$out/runtime-info.txt" 2>&1 \
    || fail "GNOME 51 runtime still unavailable after hardlink; see $out/runtime-info.txt"
fi

# --- assemble app files (upstream layout: ELF in bin/, CEF runtime in lib/mudrix/) ---
build="$out/build"
mkdir -p "$build/files/bin" "$build/files/lib/mudrix"
ln -- "$artifact/bin/mudrix-desktop" "$build/files/bin/mudrix-desktop"
cp -al -- "$artifact/lib/mudrix/." "$build/files/lib/mudrix/"
ayatana_dir=${AYATANA_LIB_DIR:-/tmp/opencode/mudrix-flatpak-product-qa/builds/v2/files/lib}
if [[ -d $ayatana_dir ]]; then
  cp -a -- "$ayatana_dir"/libayatana-*.so.* "$ayatana_dir"/libdbusmenu-*.so.* "$build/files/lib/" 2>/dev/null || true
else
  echo "note: AYATANA_LIB_DIR not found ($ayatana_dir); tray library missing may panic the app"
fi
install -Dm755 "$zypak_wrapper" "$build/files/bin/zypak-wrapper.sh"
ln -sf zypak-wrapper.sh "$build/files/bin/zypak-wrapper"
install -Dm755 "$zypak_build/zypak-helper" "$zypak_build/zypak-sandbox" "$build/files/bin/"
install -Dm755 "$zypak_build"/libzypak-preload-*.so "$build/files/lib/"
if [[ $qa_login == login ]]; then
  # QA-only stub: starts inside the outer sandbox (same private net
  # namespace as the browser/network utility) on loopback, so the kept
  # --unshare=network needs no host network, device or display sharing.
  # It lives only in this disposable QA package, never in production.
  mkdir -p "$build/files/lib/qa"
  install -Dm644 "$qa_mock_src" "$build/files/lib/qa/mock_homeserver.py"
  cat > "$build/files/bin/$id" <<'EOF'
#!/bin/sh
export ZYPAK_CEF_LIBRARY_PATH=/app/lib/mudrix/libcef.so
export ZYPAK_DEBUG=1
export SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt
python3 /app/lib/qa/mock_homeserver.py 8765 "$HOME/.var/app/chat.mudrix.qa.CefZypak/qa-mock-http.log" >/dev/null 2>&1 &
n=0
while [ "$n" -lt 50 ]; do
  python3 -c 'import socket; s=socket.socket(); s.settimeout(0.2); raise SystemExit(0 if s.connect_ex(("127.0.0.1", 8765)) == 0 else 1)' && break
  n=$((n + 1))
  sleep 0.1
done
exec /app/bin/zypak-wrapper /app/bin/mudrix-desktop "$@"
EOF
else
  cat > "$build/files/bin/$id" <<'EOF'
#!/bin/sh
export ZYPAK_CEF_LIBRARY_PATH=/app/lib/mudrix/libcef.so
export ZYPAK_DEBUG=1
exec /app/bin/zypak-wrapper /app/bin/mudrix-desktop "$@"
EOF
fi
chmod 755 "$build/files/bin/$id"
cat > "$build/metadata" <<EOF
[Application]
name=$id
runtime=org.gnome.Platform/x86_64/51
sdk=org.gnome.Sdk/x86_64/51
command=$id
EOF

# Fail closed before building anything installable.
"$checker" "$build/files" "$build/metadata" > "$out/preflight.log" 2>&1 \
  || { cat "$out/preflight.log" >&2; fail "package sandbox preflight rejected the assembled files"; }
cat "$out/preflight.log"

cat > "$out/dbus.conf" <<EOF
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
dbus-daemon --config-file="$out/dbus.conf" --nofork > "$out/dbus.log" 2>&1 &
bus_pid=$!
sleep 0.5
"$portal_bin" > "$out/portal.log" 2>&1 &
portal_pid=$!
sleep 1
kill -0 "$portal_pid" 2>/dev/null || fail "flatpak-portal died early; see $out/portal.log"

flatpak build-finish --command="$id" --share=ipc --socket=x11 \
  --talk-name=org.kde.StatusNotifierWatcher --talk-name=org.freedesktop.Notifications \
  "$build" > "$out/finish.log" 2>&1 || fail "flatpak build-finish failed; see $out/finish.log"
flatpak build-export "$out/remote" "$build" > "$out/export.log" 2>&1 || fail "flatpak build-export failed"
flatpak remote-add --user --no-gpg-verify cef-zypak-qa "file://$out/remote" > "$out/remote-add.log" 2>&1
flatpak install --user -y --no-deps --no-related cef-zypak-qa "$id" > "$out/install.log" 2>&1 \
  || fail "install into private installation failed; see $out/install.log"
flatpak info --user --show-metadata "$id" > "$out/app-metadata.ini" 2>&1
"$checker" "$build/files" "$build/metadata" > "$out/preflight2.log" 2>&1 \
  || fail "post-assembly preflight failed (should not happen)"
"$zypak_build/zypak-helper" version > "$out/zypak-version.txt" 2>&1 || true
sha256sum "$artifact/bin/mudrix-desktop" "$zypak_build/zypak-helper" > "$out/build.sha256" 2>&1

exec 3>"$out/displayfd"
Xvfb -displayfd 3 -screen 0 1440x960x24 -nolisten tcp > "$out/xvfb.log" 2>&1 &
x_pid=$!
exec 3>&-
for ((i=0;i<60;i++)); do if [[ -s "$out/displayfd" && -S "$XDG_RUNTIME_DIR/bus" ]]; then break; fi; sleep 0.2; done
number=$(cat "$out/displayfd"); [[ "$number" =~ ^[0-9]+$ ]] || fail "Xvfb display allocation failed"
export DISPLAY=":$number" GDK_BACKEND=x11

run_args=(--user --unshare=network --nodevice=all --env=MUDRIX_CEF_QA_RUN_ID="$run_token")
case "$mode" in
  spawn) run_args+=(--env=ZYPAK_ZYGOTE_STRATEGY_SPAWN=1) ;;
  mimic) run_args+=(--env=ZYPAK_ZYGOTE_STRATEGY_SPAWN=0) ;;
esac
# Prelaunch snapshot: anything already alive cannot belong to this run.
{ for d in /proc/[0-9]*; do basename "$d"; done | sort -n > "$out/pids-before.txt"; } 2>/dev/null || : > "$out/pids-before.txt"
timeout "$app_timeout" flatpak run "${run_args[@]}" "$id" > "$out/mudrix.log" 2>&1 &
app_pid=$!
capture_topology() {
  # Evidence is scoped to own_pid_set() only (ancestry of this run's
  # roots + unique-marker matches, minus prelaunch pids). No host-wide
  # ps/pgrep/flatpak-ps listings are recorded.
  local dest=$1
  local tsv="${dest%.txt}.tsv"
  local desc_app desc_portal own_list p cmd ppid filters nnp depth is_browser typ
  local marker_cmd marker_env nosandbox ancestry selfexe
  desc_app=$(mktemp "$out/.desc-app.XXXXXX")
  desc_portal=$(mktemp "$out/.desc-portal.XXXXXX")
  descendants_of "${app_pid:-}" > "$desc_app" 2>/dev/null || true
  descendants_of "${portal_pid:-}" > "$desc_portal" 2>/dev/null || true
  own_list=$(own_pid_set)
  {
    echo "run_token=$run_token mode=$mode app_root=${app_pid:-} portal_root=${portal_pid:-}"
    echo "marker=$marker"
    echo "own_pids=$(printf '%s\n' $own_list | grep -c . || true)"
  } > "$dest" 2>&1 || true
  printf 'pid\tppid\tbrowser\ttype\tfilters\tnnp\tpidns\tnetns\tmntns\tuserns\tdepth\tmarker_cmd\tmarker_env\tnosandbox\tancestry\tselfexe\n' > "$tsv" 2>/dev/null || true
  for p in $own_list; do
    [[ $p == $$ || ! -r /proc/$p/status || ! -r /proc/$p/cmdline ]] && continue
    cmd=$(tr '\0' ' ' < "/proc/$p/cmdline" 2>/dev/null)
    is_own_row "$cmd" || continue
    {
      echo "-- pid $p --"
      grep -E '^(Name|Pid|PPid|NSpid|Uid|Gid|CapEff|Seccomp|Seccomp_filters|NoNewPrivs):' "/proc/$p/status" 2>/dev/null
      echo -n "ns:"; for n in user pid net mnt ipc; do printf ' %s=%s' "$n" "$(readlink /proc/$p/ns/$n 2>/dev/null)"; done; echo
      printf '%s\n' "$cmd"
    } >> "$dest" 2>&1 || true
    ppid=$(awk '/^PPid:/{print $2}' "/proc/$p/status" 2>/dev/null)
    filters=$(awk '/^Seccomp_filters:/{print $2}' "/proc/$p/status" 2>/dev/null)
    nnp=$(awk '/^NoNewPrivs:/{print $2}' "/proc/$p/status" 2>/dev/null)
    depth=$(awk '/^NSpid:/{print NF-1}' "/proc/$p/status" 2>/dev/null)
    is_browser=0
    [[ $cmd == "/app/bin/mudrix-desktop " ]] && is_browser=1
    typ=$(printf '%s' "$cmd" | grep -oE -- '--type=[^ ]+' | head -1)
    marker_cmd=0
    [[ $cmd == *"$marker"* ]] && marker_cmd=1
    marker_env=0
    if (tr '\0' '\n' < "/proc/$p/environ") 2>/dev/null | grep -qxF "MUDRIX_CEF_QA_RUN_ID=$run_token"; then marker_env=1; fi
    nosandbox=0
    [[ $cmd == "--no-sandbox "* || $cmd == *" --no-sandbox "* || $cmd == *" --no-sandbox" ]] && nosandbox=1
    ancestry="-"
    if grep -qx "$p" "$desc_app" 2>/dev/null && grep -qx "$p" "$desc_portal" 2>/dev/null; then ancestry="AP";
    elif grep -qx "$p" "$desc_app" 2>/dev/null; then ancestry="A";
    elif grep -qx "$p" "$desc_portal" 2>/dev/null; then ancestry="P"; fi
    # selfexe distinguishes the real Chromium binary (argv0 is the app
    # itself) from bwrap/flatpak-spawn wrapper rows whose command lines
    # merely contain a child's --type=... argument.
    selfexe=0
    [[ $cmd == "/app/bin/mudrix-desktop"* || $cmd == "/proc/self/exe"* ]] && selfexe=1
    printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$p" "$ppid" "$is_browser" "$typ" "${filters:-}" "${nnp:-}" \
      "$(readlink /proc/$p/ns/pid 2>/dev/null)" "$(readlink /proc/$p/ns/net 2>/dev/null)" \
      "$(readlink /proc/$p/ns/mnt 2>/dev/null)" "$(readlink /proc/$p/ns/user 2>/dev/null)" "${depth:-}" \
      "$marker_cmd" "$marker_env" "$nosandbox" "$ancestry" "$selfexe" >> "$tsv" 2>/dev/null || true
  done
  rm -f "$desc_app" "$desc_portal" 2>/dev/null || true
  cp "$dest" "$out/topology-latest.txt" 2>/dev/null || true
  cp "$tsv" "$out/topology-latest.tsv" 2>/dev/null || true
}
# --- login-mode screenshot/input helpers (host-side, private Xvfb only) ---
screenshot_ocr() {
  local label=$1
  timeout 15 "$capture" -window "$window" "$out/$label.png" 2>>"$out/capture.log" || return 1
  timeout 15 "$tess" "$out/$label.png" stdout > "$out/$label-ocr.txt" 2>/dev/null || true
}
ocr_lower() { tr 'A-Z' 'a-z' < "$1" 2>/dev/null | tr '\n' ' '; }
wait_ocr_contains() {
  local label=$1 needle=$2 limit=$3 i=0
  while (( i < limit )); do
    screenshot_ocr "$label" || true
    ocr_lower "$out/$label-ocr.txt" | grep -q "$needle" && return 0
    sleep 1; i=$((i + 1))
  done
  return 1
}
is_signed_in() {
  # Home markers only (the welcome/login screen has none of these);
  # OCR of the reopened Home view may miss the literal word "home".
  local label=$1 text
  screenshot_ocr "$label" || return 1
  text=$(ocr_lower "$out/$label-ocr.txt")
  [[ $text != *"welcome to mudrix"* ]] \
    && { [[ $text == *home* ]] || [[ $text == *"search rooms"* ]] || [[ $text == *"get started"* ]]; }
}
wait_signed_in() {
  local label=$1 limit=$2 i=0
  while (( i < limit )); do
    is_signed_in "$label" && return 0
    sleep 1; i=$((i + 1))
  done
  return 1
}
wait_mock_contains() {
  local needle=$1 limit=$2 i=0
  while (( i < limit )); do
    [[ -f $qa_mock_log ]] && grep -q "$needle" "$qa_mock_log" 2>/dev/null && return 0
    sleep 1; i=$((i + 1))
  done
  return 1
}
mock_login_count() {
  if [[ -f $qa_mock_log ]]; then grep -c '^POST /_matrix/client/v3/login$' "$qa_mock_log" || true; else echo 0; fi
}
xd_click() { timeout 10 "$xdotool" mousemove --window "$window" "$1" "$2" click 1 2>>"$out/xdotool.log" || true; }
xd_replace() {
  timeout 10 "$xdotool" key --clearmodifiers ctrl+a 2>>"$out/xdotool.log" || true
  timeout 10 "$xdotool" type --clearmodifiers --delay 30 -- "$1" 2>>"$out/xdotool.log" || true
}
xd_paste() { timeout 10 "$xdotool" key --clearmodifiers ctrl+a ctrl+v 2>>"$out/xdotool.log" || true; }

welcome=0
for ((i=0;i<45;i++)); do
  if ! kill -0 "$app_pid" 2>/dev/null; then
    rc=0; wait "$app_pid" || rc=$?
    app_pid=
    echo "app exited $rc before welcome screen" >&2
    tail -n 40 "$out/mudrix.log" >&2
    exit 1
  fi
  if [[ $((i % 5)) -eq 2 ]]; then
    capture_topology "$out/topology-$i.txt"
  fi
  window=$({ "$xdotool" search --onlyvisible --name '^Mudrix' 2>>"$out/xdotool.log" || true; } | head -1)
  if [[ -n "$window" ]] && "$capture" -window "$window" "$out/welcome.png" 2>>"$out/capture.log"; then
    "$tess" "$out/welcome.png" stdout > "$out/welcome.txt" 2>/dev/null || true
    if grep -iq 'welcome to mudrix' "$out/welcome.txt"; then
      welcome=1
      break
    fi
  fi
  sleep 1
done
[[ $welcome -eq 1 ]] || { echo "FAIL: bounded hang — no welcome screen before timeout (124/hang is a failure, not a pass)" >&2; tail -n 40 "$out/mudrix.log" >&2; exit 1; }

if [[ $qa_login == login ]]; then
  # Known exact-build layout (same 1280x820 window as the Podman X11
  # login QA). Any other geometry is an exact blocker, not a guess.
  python3 - "$out/welcome.png" <<'PYEOF' || fail "unexpected welcome window layout (expected 1280x820 PNG) — login coordinates invalid"
import struct, sys
d = open(sys.argv[1], 'rb').read(24)
sys.exit(0 if struct.unpack('!II', d[16:24]) == (1280, 820) else 1)
PYEOF
  xd_click 780 300
  wait_ocr_contains edit-server 'server address' 15 || fail "server-address screen not reached after click (see $out/edit-server-ocr.txt)"
  server_value='http://127.0.0.1:8765'
  # xclip -in stays in the foreground serving selection requests (as in
  # the Podman QA driver, which keeps it as a managed process): launch
  # it backgrounded and record its pid for scoped cleanup.
  printf '%s' "$server_value" | timeout 30 "$xclip" -selection clipboard -quiet -in 2>>"$out/xclip.log" &
  clip_pid=$!
  clip_ok=0
  for ((i=0;i<8;i++)); do
    [[ $(timeout 5 "$xclip" -selection clipboard -out 2>/dev/null) == "$server_value" ]] && { clip_ok=1; break; }
    sleep 1
  done
  [[ $clip_ok -eq 1 ]] || fail "clipboard paste setup failed (xclip round-trip) — exact blocker"
  xd_click 630 300
  xd_paste
  screenshot_ocr server-after-paste || true
  if ! wait_mock_contains 'GET /_matrix/client/versions' 5; then
    # Artifact predates first-edit focus fix (#433): retype fallback,
    # same sequence the Podman login QA uses.
    xd_click 630 300; xd_replace "$server_value"; screenshot_ocr server-first-typing || true
    xd_click 630 300; xd_replace "$server_value"; screenshot_ocr server-second-typing || true
    wait_mock_contains 'GET /_matrix/client/versions' 12 \
      || fail "mock received no versions GET after paste+retype (in-sandbox loopback unreachable? see $out/mudrix.log and ${qa_mock_log:-no-mock-log})"
  fi
  if [[ -n ${clip_pid:-} ]]; then kill "$clip_pid" 2>/dev/null || true; wait "$clip_pid" 2>/dev/null || true; clip_pid=""; fi
  screenshot_ocr server-entered || true
  xd_click 814 251
  applied=0
  for ((i=0;i<15;i++)); do
    screenshot_ocr server-applied || true
    atext=$(ocr_lower "$out/server-applied-ocr.txt")
    if [[ $atext == *8765* && $atext != *"server address"* ]]; then applied=1; break; fi
    sleep 1
  done
  [[ $applied -eq 1 ]] || fail "server address not applied (see $out/server-applied-ocr.txt)"
  xd_click 635 406; xd_replace 'qa'
  xd_click 635 497; xd_replace 'public-fixture-password'
  xd_click 635 600
  wait_signed_in signed-in 45 || fail "not signed in within 45s (see $out/signed-in-ocr.txt, $out/mudrix.log, ${qa_mock_log:-no-mock-log})"
  [[ $(mock_login_count) -eq 1 ]] || fail "expected exactly 1 mock login POST after first login, got $(mock_login_count) (see ${qa_mock_log:-no-mock-log})"
  echo "ok: synthetic login reached Home, exactly one mock login POST"
  # Close first launch cleanly, then reopen externally (second flatpak
  # run, same private install/profile). Reopen must land on Home with
  # no second login POST.
  "$xdotool" windowclose "$window" 2>>"$out/xdotool.log" || true
  rc=0; wait "$app_pid" || rc=$?; app_pid=
  [[ $rc -eq 0 ]] || fail "first (login) launch did not exit cleanly: rc=$rc"
  timeout 120 flatpak run "${run_args[@]}" "$id" > "$out/mudrix-reopen.log" 2>&1 &
  app_pid=$!
  window=""
  for ((i=0;i<45;i++)); do
    if ! kill -0 "$app_pid" 2>/dev/null; then
      rc=0; wait "$app_pid" || rc=$?; app_pid=
      echo "reopen launch exited $rc before window" >&2; tail -n 40 "$out/mudrix-reopen.log" >&2; exit 1
    fi
    window=$({ "$xdotool" search --onlyvisible --name '^Mudrix' 2>>"$out/xdotool.log" || true; } | head -1)
    [[ -n $window ]] && break
    sleep 1
  done
  [[ -n $window ]] || fail "reopen launch produced no window within 45s"
  wait_signed_in reopened 45 || fail "reopened app did not land on Home (see $out/reopened-ocr.txt, $out/mudrix-reopen.log)"
  [[ $(mock_login_count) -eq 1 ]] || fail "reopen triggered another login POST (count=$(mock_login_count), expected 1)"
  echo "ok: external reopen landed on Home with no second login POST"
fi

capture_topology "$out/topology-final.txt"
"$xdotool" windowclose "$window" 2>>"$out/xdotool.log" || true
rc=0; wait "$app_pid" || rc=$?; app_pid=
echo "app exit: $rc"
[[ $rc -eq 0 ]] || fail "app did not exit cleanly after welcome: rc=$rc (124 = bounded timeout hang) — failing closed"

# --- isolation assertions (fail closed, this run only) ---
# TSV columns: 1 pid 2 ppid 3 browser 4 type 5 filters 6 nnp 7 pidns
# 8 netns 9 mntns 10 userns 11 depth 12 marker_cmd 13 marker_env
# 14 nosandbox 15 ancestry (A=app subtree, P=portal subtree)
# 16 selfexe (argv0 is the Chromium binary itself, not a wrapper)
topo=$out/topology-final.txt
tsv=$out/topology-final.tsv
[[ -f $topo && -f $tsv ]] || fail "no scoped topology capture for this run ($out)"
# Exact --no-sandbox token on ANY own-row command line fails, even when
# --no-zygote-sandbox is also present on the same command line.
nosb=$(awk -F'\t' 'NR>1 && $14==1{c++} END{print c+0}' "$tsv")
[[ $nosb -eq 0 ]] || fail "exact --no-sandbox token found on $nosb own process command line(s) (see $tsv)"
grep -q 'No usable sandbox' "$out/mudrix.log" && fail "Chromium reported 'No usable sandbox'"
grep -q 'SUID sandbox helper binary was found, but is not configured correctly' "$out/mudrix.log" \
  && fail "Chromium rejected the non-setuid helper despite Zypak"
grep -q 'Failed to send spawn request to supervisor' "$out/mudrix.log" && fail "Zypak spawn supervisor request failed"
# Sole browser: exact main-process cmdline AND descendant of this run's
# app root. Rows from any other launch cannot satisfy both.
browser_count=$(awk -F'\t' '$3==1 && $15~/A/{c++} END{print c+0}' "$tsv")
[[ $browser_count -eq 1 ]] || fail "expected exactly one own browser pid (exact cmdline + app ancestry), found $browser_count (see $tsv)"
browser_pid=$(awk -F'\t' '$3==1 && $15~/A/{print $1; exit}' "$tsv")
browser_pidns=$(awk -F'\t' -v b="$browser_pid" '$1==b{print $7; exit}' "$tsv")
browser_netns=$(awk -F'\t' -v b="$browser_pid" '$1==b{print $8; exit}' "$tsv")
[[ -n $browser_pidns && -n $browser_netns ]] || fail "own browser pid $browser_pid has no pid/net namespace in topology"
echo "ok: sole own browser pid=$browser_pid pidns=$browser_pidns netns=$browser_netns (ancestry A, run_token=$run_token)"
# Dedicated renderer/content pid: ONE pid must satisfy ALL conditions
# (marker cmdline, distinct pid+net ns vs own browser, added seccomp,
# NoNewPrivs=1) — never separate conditions from arbitrary rows.
cand=""
if [[ $mode == mimic ]]; then
  cand=$(awk -F'\t' -v b="$browser_pid" -v bp="$browser_pidns" -v bn="$browser_netns" \
    'NR>1 && $4=="--type=renderer" && $16==1 && $1!=b && $7!="" && $8!="" && $7!=bp && $8!=bn && $5>=2 && $6==1 && $12==1 {print $1; exit}' "$tsv")
  [[ -n $cand ]] || fail "no dedicated own renderer pid satisfies all: --type=renderer + selfexe + marker_cmd + pid/net ns != own browser + filters>=2 + NoNewPrivs=1 (same pid; see $tsv)"
else
  # Spawn/auto: find a candidate by joining its parent row. The parent
  # must be the REAL nested zygote (selfexe, --type=zygote, filters<2,
  # marker_cmd, in the SAME nested pid ns as the candidate and distinct
  # from the browser) — wrapper rows (bwrap/flatpak-spawn host stages)
  # that merely carry --type=zygote in their arguments never qualify.
  zygote_pid=""
  while IFS=$'\t' read -r cpid cppid cbr ctyp cfilt cnnp cpidns cnetns cmntns cunserns cdepth cmarkerc cmarkere cnosb canc cself; do
    [[ $cpid == pid || -z ${cpid:-} ]] && continue
    [[ $ctyp == --type=zygote && $cself == 1 && $cpid != "$browser_pid" \
       && $cfilt =~ ^[0-9]+$ && $cfilt -ge 2 && $cnnp == 1 && $cmarkerc == 1 \
       && -n $cpidns && -n $cnetns && $cpidns != "$browser_pidns" && $cnetns != "$browser_netns" ]] || continue
    prow=$(awk -F'\t' -v p="$cppid" '$1==p{print; exit}' "$tsv")
    [[ -n $prow ]] || continue
    IFS=$'\t' read -r ppid2 pppid pbr ptyp pfilt pnnp ppidns pnetns pmntns punserns pdepth pmarkerc pmarkere pnosb panc pself <<< "$prow"
    if [[ $ptyp == --type=zygote && $pself == 1 && $pfilt =~ ^[0-9]+$ && $pfilt -lt 2 \
          && $pmarkerc == 1 && $ppidns == "$cpidns" && $ppidns != "$browser_pidns" ]]; then
      cand=$cpid; zygote_pid=$cppid; break
    fi
  done < "$tsv"
  [[ -n $cand ]] || fail "no dedicated child pid of an own nested zygote satisfies all same-pid conditions: selfexe + marker_cmd + pid/net ns != own browser + filters>=2 + NoNewPrivs=1, with parent row = nested zygote in same nested pid ns (see $tsv)"
  echo "ok: own nested zygote pid=$zygote_pid (candidate parent, same nested pid ns)"
fi
echo "ok: dedicated renderer/content pid=$cand satisfies all same-pid conditions:"
awk -F'\t' -v c="$cand" '$1==c' "$tsv"
case "$mode" in
  auto)
    grep -q 'Spawn strategy is enabled' "$out/mudrix.log" \
      || fail "auto mode did not enable the spawn strategy (portal missing/version too old?); run mimic explicitly to test fallback"
    echo "ok: spawn strategy enabled via org.freedesktop.portal.Flatpak Spawn"
    ;;
  spawn)
    grep -q 'Using spawn strategy test 1' "$out/mudrix.log" || fail "spawn mode not actually used"
    ;;
  mimic)
    grep -q 'Using spawn strategy test 0' "$out/mudrix.log" || fail "mimic mode not actually used"
    grep -q 'flatpak-spawn --no-network' "$topo" || fail "mimic mode did not use flatpak-spawn --no-network --sandbox"
    echo "ok: mimic strategy used flatpak-spawn --sandbox --no-network per child"
    ;;
esac
if [[ $qa_login == login ]]; then
  [[ -f $qa_mock_log ]] || fail "in-sandbox mock log missing at $qa_mock_log (mock never started or HOME mapping differs)"
  [[ $(mock_login_count) -eq 1 ]] || fail "mock login POST count != 1 (got $(mock_login_count); see $qa_mock_log)"
  grep -q 'POST /_matrix/client/v3/login$' "$qa_mock_log" || fail "no login POST recorded by in-sandbox mock"
  echo "ok: exactly one mock login POST across login + reopen (mock log: $qa_mock_log)"
fi
cleanup_run || fail "leftover processes of this run remain after cleanup (see $out/cleanup.log)"
echo "PASS: disposable CEF+Zypak Flatpak ($mode) reached welcome, clean exit 0, same-pid renderer isolation, no own leftovers. Evidence: $out"
