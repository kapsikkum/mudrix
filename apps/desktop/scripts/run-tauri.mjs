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
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptsDir = dirname(fileURLToPath(import.meta.url));
const desktopDir = resolve(scriptsDir, '..');
const root = resolve(desktopDir, '../..');
const args = process.argv.slice(2);
const command = args[0];
const env = { ...process.env };
const isLinuxCefBuild =
  process.platform === 'linux' && ['dev', 'build', 'bundle'].includes(command);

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

const entry = createRequire(import.meta.url).resolve('@tauri-apps/cli/tauri.js');
const child = spawnSync(process.execPath, [entry, ...args], {
  env,
  stdio: 'inherit',
  cwd: desktopDir,
});
if (child.error) {
  console.error(`failed to run the Tauri CLI: ${child.error.message}`);
  process.exit(1);
}
process.exit(child.status ?? 1);
