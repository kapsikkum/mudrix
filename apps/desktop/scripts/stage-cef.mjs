// Stages the CEF runtime files from the ONE canonical distribution directory
// cef-dll-sys resolved from $CEF_PATH during `cargo build` into
// `apps/desktop/src-tauri/cef-dist/` for packaging (prototype branch #312; ported from
// upstream `apps/desktop/scripts/stage-cef.mjs`, `4b4829151` + `ec37929f3` strip step).
// Only en-US locale ships; the .so files are stripped to keep the bundle size down.
//
// Before staging, the distribution is checked against
// `apps/desktop/cef-distribution.json` (docs/CEF_CODECS.md): $FLATPAK /
// $NIX_CEF_BINARY (which would redirect cef-dll-sys away from $CEF_PATH) and
// a non-Spotify CEF_DOWNLOAD_URL are refused, an archive.json that does not
// match the pin is refused, and MUDRIX_CEF_DIST_MODE=custom additionally
// requires the pinned stagedFilesSha256 manifest to match byte-for-byte.
// Both modes stage ONLY the canonical $CEF_PATH resolution (no search
// fallbacks — they could stage a different distribution than the one Cargo
// built against), require every STAGED_FILES entry to be present, and strip
// setuid/setgid bits from the output (Flatpak/AppImage payloads must not
// carry them; Zypak fakes the setuid helper at runtime). Nothing here
// downloads anything.
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  archKey,
  canonicalCefDir,
  checkDownloadUrl,
  loadPin,
  rejectProviderEnv,
  STAGED_FILES,
  verifyDistribution,
} from './cef-distribution.mjs';

const root = new URL('../../../', import.meta.url).pathname;
const out = join(root, 'apps/desktop/src-tauri/cef-dist');

const distMode = process.env.MUDRIX_CEF_DIST_MODE || 'official';
if (distMode !== 'official' && distMode !== 'custom') {
  throw new Error(`unknown MUDRIX_CEF_DIST_MODE "${distMode}" (expected "official" or "custom")`);
}
checkDownloadUrl(process.env, { forbid: distMode === 'custom' });
rejectProviderEnv(process.env);
const pin = loadPin(join(root, 'apps/desktop/cef-distribution.json'));
const arch = archKey();

let cef;
if (distMode === 'custom') {
  cef = verifyDistribution({
    mode: 'custom',
    explicitDir: process.env.MUDRIX_CEF_DIST_DIR || null,
    pin,
    arch,
    env: process.env,
  }).dir;
} else {
  const dir = canonicalCefDir({ env: process.env, pin, arch });
  if (!dir) {
    throw new Error(
      'CEF_PATH is not set: stage-cef.mjs stages only the canonical $CEF_PATH distribution ' +
        '(the npm Tauri wrapper and CI set it to the workspace .cef directory)'
    );
  }
  const verified = verifyDistribution({
    mode: 'official',
    explicitDir: dir,
    pin,
    arch,
    env: process.env,
  });
  if (verified.willDownload || !verified.dir) {
    throw new Error(
      `no CEF distribution at the canonical $CEF_PATH resolution ${dir}; ` +
        'build the desktop app first (cef-dll-sys downloads/verifies it there during cargo build)'
    );
  }
  cef = verified.dir;
}

// Fail before touching the previous output: every staged file must be present.
const missing = STAGED_FILES.filter((name) => !existsSync(join(cef, name)));
if (missing.length > 0) {
  throw new Error(
    `canonical CEF distribution ${cef} is missing staged files: ${missing.join(', ')}`
  );
}

rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'locales'), { recursive: true });
for (const name of STAGED_FILES) {
  cpSync(join(cef, name), join(out, name));
}

function walkFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? walkFiles(path) : [path];
  });
}

// No staged file may carry setuid/setgid bits into a bundle.
for (const path of walkFiles(out)) {
  const mode = statSync(path).mode;
  if (mode & 0o6000) chmodSync(path, mode & 0o777);
}
for (const name of STAGED_FILES.filter((file) => file.endsWith('.so') || file.includes('.so.'))) {
  spawnSync('strip', ['--strip-unneeded', join(out, name)], { stdio: 'inherit' });
}
const missingOut = STAGED_FILES.filter((name) => !existsSync(join(out, name)));
if (missingOut.length > 0) {
  throw new Error(`staged cef-dist is missing files: ${missingOut.join(', ')}`);
}
const privileged = walkFiles(out).filter((path) => statSync(path).mode & 0o6000);
if (privileged.length > 0) {
  throw new Error(
    `staged cef-dist contains setuid/setgid files (refusing): ${privileged.join(', ')}`
  );
}
console.log(`staged Chromium from ${cef} to ${out}`);
