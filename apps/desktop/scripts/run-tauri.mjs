#!/usr/bin/env node
// Runs the Tauri CLI with the Linux CEF build environment applied.
//
// Non-Linux platforms and non-build subcommands pass through unchanged. On
// Linux, `dev`/`build`/`bundle` (the subcommands that invoke Cargo) get, before
// Cargo runs:
//   - $CEF_PATH set to the canonical workspace `.cef` directory when unset or
//     empty (an explicit $CEF_PATH always wins). cef-dll-sys resolves the CEF
//     distribution from $CEF_PATH; unset, it downloads a private copy under the
//     crate's OUT_DIR that pin verification and staging cannot see.
//   - a pin check via scripts/verify-cef-distribution.mjs (existing tooling):
//     refuses $FLATPAK/$NIX_CEF_BINARY redirects and untrusted download URLs;
//     in MUDRIX_CEF_DIST_MODE=custom it requires the pre-provisioned canonical
//     distribution at $CEF_PATH to hash-match the pin and never downloads.
//   - Tauri loads tauri.linux.conf.json automatically. Its beforeBundleCommand
//     stages cef-dist after Cargo, before bundling.
//   - $LD_LIBRARY_PATH prefixed with the staged cef-dist directory so
//     linuxdeploy (AppImage bundling) can resolve libcef.so.
// Linux `dev`/`build` only (never `bundle`): a build-time generated,
// patched tauri-runtime-cef copy (the temporary Wayland app-id, frameless
// drag-region, native-Wayland drag-and-drop, CEF popup scheme,
// native-Wayland window-state geometry and window icon fixes in patches/, see
// wayland-appid-patch.mjs) is injected via a temporary Cargo
// paths override after the first `--`. No vendoring, no Cargo.lock changes.
// Each patch auto-skips when the pinned runtime already carries the
// equivalent upstream fix.
// $MUDRIX_CEF_WAYLAND_FRAMELESS=1 (the `wayland_frameless` cfg in
// src-tauri/build.rs) is set only for a Linux dev/build in custom
// distribution mode whose pin marks the custom CEF as frameless-capable
// (`custom.waylandFrameless === true` AND the hosted archive itself is marked
// `hostedArchive.waylandFrameless === true`, so an old pre-patch archive
// never enables native frameless); it is cleared in every other case.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  generatePatchedRuntime,
  insertPathsOverride,
  waylandFramelessEnvValue,
} from './wayland-appid-patch.mjs';

const scriptsDir = dirname(fileURLToPath(import.meta.url));
const desktopDir = resolve(scriptsDir, '..');
const root = resolve(desktopDir, '../..');
const args = process.argv.slice(2);
const command = args[0];
const env = { ...process.env };
const isLinuxCefBuild =
  process.platform === 'linux' && ['dev', 'build', 'bundle'].includes(command);
let patchedRuntime = null;
let finalArgs = args;

if (isLinuxCefBuild) {
  env.CEF_PATH = env.CEF_PATH ? resolve(env.CEF_PATH) : join(root, '.cef');
  const verify = spawnSync(process.execPath, [join(scriptsDir, 'verify-cef-distribution.mjs')], {
    env,
    stdio: 'inherit',
    cwd: root,
  });
  if (verify.status !== 0) process.exit(verify.status ?? 1);
  if (command !== 'dev') {
    const cefDist = join(desktopDir, 'src-tauri/cef-dist');
    env.LD_LIBRARY_PATH = [cefDist, env.LD_LIBRARY_PATH].filter(Boolean).join(':');
  }
}

let distribution = null;
try {
  distribution = JSON.parse(readFileSync(join(desktopDir, 'cef-distribution.json'), 'utf8'));
} catch {
  distribution = null;
}
if (
  waylandFramelessEnvValue({
    platform: process.platform,
    command,
    distMode: env.MUDRIX_CEF_DIST_MODE,
    distribution,
  })
) {
  env.MUDRIX_CEF_WAYLAND_FRAMELESS = '1';
} else {
  delete env.MUDRIX_CEF_WAYLAND_FRAMELESS;
}

if (isLinuxCefBuild && command !== 'bundle') {
  try {
    patchedRuntime = generatePatchedRuntime({
      manifestPath: join(desktopDir, 'src-tauri/Cargo.toml'),
      patchPath: join(scriptsDir, '..', 'patches', 'wayland-appid.patch'),
      framelessPatchPath: join(scriptsDir, '..', 'patches', 'wayland-frameless.patch'),
      dragDropPatchPath: join(scriptsDir, '..', 'patches', 'wayland-drag-drop.patch'),
      popupPatchPath: join(scriptsDir, '..', 'patches', 'cef-popup-schemes.patch'),
      windowStatePatchPath: join(scriptsDir, '..', 'patches', 'wayland-window-state.patch'),
      windowIconPatchPath: join(scriptsDir, '..', 'patches', 'wayland-window-icon.patch'),
    });
    if (patchedRuntime.upstream) {
      console.log(
        'Linux CEF: pinned runtime already carries the temporary fixes; no patches applied'
      );
    } else {
      console.log(
        `Linux CEF: applied temporary runtime patches (${patchedRuntime.applied.join(', ')})`
      );
      finalArgs = insertPathsOverride(args, patchedRuntime.dir, { command });
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

const entry = createRequire(import.meta.url).resolve('@tauri-apps/cli/tauri.js');
const child = spawnSync(process.execPath, [entry, ...finalArgs], {
  env,
  stdio: 'inherit',
  cwd: desktopDir,
});
patchedRuntime?.cleanup();
if (child.error) {
  console.error(`failed to run the Tauri CLI: ${child.error.message}`);
  process.exit(1);
}
process.exit(child.status ?? 1);
