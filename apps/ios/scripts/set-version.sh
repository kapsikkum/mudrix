#!/bin/sh
# The app's version is the monorepo's (root package.json), without any pre-release suffix.
# CFBundleVersion is major*1000000 + minor*10000 + patch*100 + next, with next the -<label>.N
# number (next, rc, beta, ...) or 99 for a stable build: 26.12.2-next.1 -> 26120201,
# 26.12.2 -> 26120299. Android's versionCode
# is built differently (apps/android/app/build.gradle.kts).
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
plutil -replace CFBundleShortVersionString -string "$release" "$TARGET_BUILD_DIR/$INFOPLIST_PATH"
plutil -replace CFBundleVersion -string "$build" "$TARGET_BUILD_DIR/$INFOPLIST_PATH"
