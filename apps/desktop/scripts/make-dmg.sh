#!/usr/bin/env bash
# Builds the macOS disk image with dmgbuild (pip install "dmgbuild>=1.6.7") after the app bundle
# exists: a fixed window with the Mudrix background, the app on the left and Applications on the
# right. Tauri's own dmg step lays the window out by scripting Finder, which does not happen on
# headless CI runners; dmgbuild writes the window layout into the image directly.
#
#   apps/desktop/scripts/make-dmg.sh [target-triple]
#
# Reads target[/<triple>]/release/bundle, or MUDRIX_BUNDLE_DIR (for example target/debug/bundle).
# A dmg Tauri already made is replaced under the same name; otherwise it writes
# dmg/Mudrix_<version>_<arch>.dmg. DMGBUILD points to the dmgbuild binary (default: dmgbuild).
set -euo pipefail

root="$(cd "$(dirname "$0")/../../.." && pwd)"
desktop="$root/apps/desktop"
bundle="${MUDRIX_BUNDLE_DIR:-$root/target${1:+/$1}/release/bundle}"
app=$(ls -d "$bundle"/macos/*.app | head -1)
dmg=$(ls "$bundle"/dmg/*.dmg 2>/dev/null | head -1 || true)
if [ -z "$dmg" ]; then
  version=$(node -p "require('$root/package.json').version")
  case "${1:-$(uname -m)}" in
    *x86_64*) arch=x64 ;;
    *) arch=aarch64 ;;
  esac
  mkdir -p "$bundle/dmg"
  dmg="$bundle/dmg/Mudrix_${version}_${arch}.dmg"
fi

rm -f "$dmg"
"${DMGBUILD:-dmgbuild}" -s "$desktop/scripts/dmg-settings.py" \
  -D app="$app" \
  -D background="$desktop/src-tauri/dmg/background.png" \
  -D volume_icon="$desktop/src-tauri/icons/icon.icns" \
  "Mudrix" "$dmg"
echo "$dmg"
