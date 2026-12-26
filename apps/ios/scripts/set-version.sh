#!/bin/sh
# The app's version is the monorepo's (root package.json), without any pre-release suffix.
# CFBundleVersion is major*1000000 + minor*10000 + patch*100 + next, with next the -<label>.N
# number (next, rc, beta, ...) or 99 for a stable build: 26.12.2-next.1 -> 26120201,
# 26.12.2 -> 26120299. Android's versionCode
# is built differently (apps/android/app/build.gradle.kts).
# CFBundleShortVersionString can only hold numbers, so the full version, suffix included, also
# goes into WZFullVersion for the app itself to read (the What's new notes match on it exactly).
set -e
version=$(plutil -extract version raw -o - "$SRCROOT/../../package.json")
release=${version%%-*}
major=${release%%.*}
rest=${release#*.}
minor=${rest%%.*}
patch=${rest#*.}
case "$version" in
  *-[A-Za-z]*.*) next=${version##*.} ;;
  *) next=99 ;;
esac
build=$((major * 1000000 + minor * 10000 + patch * 100 + next))
plist="$TARGET_BUILD_DIR/$INFOPLIST_PATH"
plutil -replace CFBundleShortVersionString -string "$release" "$plist"
plutil -replace CFBundleVersion -string "$build" "$plist"
if plutil -extract WZFullVersion raw -o - "$plist" >/dev/null 2>&1; then
  plutil -replace WZFullVersion -string "$version" "$plist"
else
  plutil -insert WZFullVersion -string "$version" "$plist"
fi
