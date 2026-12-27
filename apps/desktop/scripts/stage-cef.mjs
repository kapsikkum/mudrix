// Stages the CEF runtime files downloaded by cef-dll-sys during `cargo build` into
// `apps/desktop/src-tauri/cef-dist/` for packaging (prototype branch #312; ported from
// upstream `apps/desktop/scripts/stage-cef.mjs`, `4b4829151` + `ec37929f3` strip step).
// Only en-US locale ships; the .so files are stripped to keep the bundle size down.
//
// Before staging, the distribution is checked against
// `apps/desktop/cef-distribution.json` (docs/CEF_CODECS.md): $FLATPAK /
// $NIX_CEF_BINARY (which would redirect cef-dll-sys away from $CEF_PATH) and
// a non-Spotify CEF_DOWNLOAD_URL are refused, an archive.json that does not
// match the pin is refused, and MUDRIX_CEF_DIST_MODE=custom stages ONLY the
// canonical $CEF_PATH resolution (no search fallbacks) after requiring the
// pinned stagedFilesSha256 manifest to match byte-for-byte. Nothing here
// downloads anything.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  archKey,
  checkDownloadUrl,
  loadPin,
  readArchiveJson,
  rejectProviderEnv,
  verifyDistribution,
} from './cef-distribution.mjs';

const root = new URL('../../../', import.meta.url).pathname;
const search = [process.env.CEF_PATH, join(root, '.cef'), join(homedir(), '.cache/tauri-cef')]
  .filter(Boolean)
  .map((path) => resolve(path));
const out = join(root, 'apps/desktop/src-tauri/cef-dist');

function findCef(dir, depth = 0) {
  if (!existsSync(dir) || depth > 4) return undefined;
  if (existsSync(join(dir, 'libcef.so'))) return dir;
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      const found = findCef(path, depth + 1);
      if (found) return found;
    }
  }
  return undefined;
}

const distMode = process.env.MUDRIX_CEF_DIST_MODE || 'official';
if (distMode !== 'official' && distMode !== 'custom') {
  throw new Error(`unknown MUDRIX_CEF_DIST_MODE "${distMode}" (expected "official" or "custom")`);
}
checkDownloadUrl(process.env, { forbid: distMode === 'custom' });
rejectProviderEnv(process.env);
const pin = loadPin(join(root, 'apps/desktop/cef-distribution.json'));

let cef;
if (distMode === 'custom') {
  // One canonical path: exactly what cef-dll-sys resolved from $CEF_PATH at
  // cargo time. Search fallbacks could stage a different distribution than
  // the one Cargo built against, so they do not exist in custom mode.
  cef = verifyDistribution({
    mode: 'custom',
    explicitDir: process.env.MUDRIX_CEF_DIST_DIR || null,
    pin,
    arch: archKey(),
    env: process.env,
  }).dir;
} else {
  cef = search.map((dir) => findCef(dir)).find(Boolean);
  if (!cef) throw new Error(`no libcef.so in ${search.join(', ')}; build the desktop app first`);
  if (readArchiveJson(cef)) {
    verifyDistribution({
      mode: 'official',
      explicitDir: cef,
      pin,
      arch: archKey(),
      env: process.env,
    });
  }
}

const files = [
  'libcef.so',
  'libEGL.so',
  'libGLESv2.so',
  'libvk_swiftshader.so',
  'libvulkan.so.1',
  'vk_swiftshader_icd.json',
  'icudtl.dat',
  'v8_context_snapshot.bin',
  'resources.pak',
  'chrome_100_percent.pak',
  'chrome_200_percent.pak',
  'chrome-sandbox',
];
rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'locales'), { recursive: true });
for (const name of files) {
  if (existsSync(join(cef, name))) cpSync(join(cef, name), join(out, name));
}
for (const name of files.filter((file) => file.endsWith('.so') || file.includes('.so.'))) {
  const path = join(out, name);
  if (existsSync(path)) spawnSync('strip', ['--strip-unneeded', path], { stdio: 'inherit' });
}
cpSync(join(cef, 'locales/en-US.pak'), join(out, 'locales/en-US.pak'));
console.log(`staged Chromium from ${cef} to ${out}`);
