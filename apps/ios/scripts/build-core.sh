#!/usr/bin/env bash
# Builds mudrix-core for iOS: the XCFramework, UniFFI's Swift bindings and the generated
# API (Api.gen.swift). `--debug` builds faster, unoptimised libraries for development;
# `--simulator` leaves out the device slice.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../../.." && pwd)"
PKG="$ROOT/apps/ios/MudrixCore"
OUT="$PKG/build"
PROFILE=release
PROFILE_DIR=release
DEVICE=1
for arg in "$@"; do
  case "$arg" in
    --debug)
      PROFILE=dev
      PROFILE_DIR=debug
      ;;
    --simulator) DEVICE= ;;
    *)
      echo "unknown option: $arg" >&2
      exit 2
      ;;
  esac
done
TARGETS=(aarch64-apple-ios-sim)
[[ -z "$DEVICE" ]] || TARGETS+=(aarch64-apple-ios)
# An Intel Mac's simulator is x86_64, and the XCFramework needs a slice for it or the app links
# for arm64 and dies on that simulator. Apple's runners are arm64, so only Intel adds this.
if [[ "$(uname -m)" == "x86_64" ]]; then
  TARGETS+=(x86_64-apple-ios)
fi

cd "$ROOT"
for target in "${TARGETS[@]}"; do
  rustup target add "$target" >/dev/null
  IPHONEOS_DEPLOYMENT_TARGET=18.0 cargo build -p mudrix-core-ffi --lib --profile "$PROFILE" --target "$target"
done

# The bindings come from the metadata in the simulator library that was just built, so the core
# isn't built a second time for the host
rm -rf "$OUT" && mkdir -p "$OUT/bindings" "$OUT/headers"
cargo run -q -p uniffi-bindgen -- \
  generate --library "$ROOT/target/aarch64-apple-ios-sim/$PROFILE_DIR/libmudrix_core_ffi.a" --language swift --out-dir "$OUT/bindings"
# The noise filter (crates/denoise) is plain C ABI in the same library: its header joins the module
cp "$OUT/bindings/"*.h "$ROOT/crates/denoise/include/mudrix_denoise.h" "$OUT/headers/"
awk '{ print } /header "mudrix_core_ffiFFI.h"/ { sub(/header .*/, "header \"mudrix_denoise.h\""); print }' \
  "$OUT/bindings/mudrix_core_ffiFFI.modulemap" > "$OUT/headers/module.modulemap"
cp "$OUT/bindings/mudrix_core_ffi.swift" "$PKG/Sources/MudrixCore/Bridge.gen.swift"

# `create-xcframework` takes one library per platform, so both simulator slices become one fat file
SIM_LIBS=("$ROOT/target/aarch64-apple-ios-sim/$PROFILE_DIR/libmudrix_core_ffi.a")
if [[ "${TARGETS[*]}" == *x86_64-apple-ios* ]]; then
  SIM_LIBS+=("$ROOT/target/x86_64-apple-ios/$PROFILE_DIR/libmudrix_core_ffi.a")
  lipo -create "${SIM_LIBS[@]}" -output "$OUT/libmudrix_core_ffi_sim.a"
  SIM_LIBS=("$OUT/libmudrix_core_ffi_sim.a")
fi

SLICES=(-library "${SIM_LIBS[0]}" -headers "$OUT/headers")
if [[ -n "$DEVICE" ]]; then
  SLICES+=(-library "$ROOT/target/aarch64-apple-ios/$PROFILE_DIR/libmudrix_core_ffi.a" -headers "$OUT/headers")
fi
rm -rf "$PKG/MudrixCoreFFI.xcframework"
xcodebuild -create-xcframework "${SLICES[@]}" \
  -output "$PKG/MudrixCoreFFI.xcframework" >/dev/null

echo "MudrixCore is ready ($PROFILE_DIR)"
