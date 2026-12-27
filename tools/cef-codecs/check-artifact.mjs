#!/usr/bin/env node
// Offline preflight for a staged CEF artifact tree (bin/ + lib/mudrix/, the
// layout .github/workflows/cef-spike.yml produces): every runtime file the
// stage step ships must be present, and the binary executable. An expected
// libcef.so sha256 may be given, but it must be the hash of the *staged*
// (post-strip) artifact file recorded at staging time — not the distribution
// pin's pre-strip hash (byte trust in the distribution itself is the
// stagedFilesSha256 manifest checked pre-build, see docs/CEF_CODECS.md).
// This is a build/artifact check only; codec playback itself is the
// acceptance procedure in docs/CEF_CODECS.md.
import { accessSync, constants, existsSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { sha256File } from '../../apps/desktop/scripts/cef-distribution.mjs';
import { pathToFileURL } from 'node:url';

export const REQUIRED_ARTIFACT_FILES = [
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
  'locales/en-US.pak',
];

export function checkArtifact(dir, { expectedLibcefSha256 = null } = {}) {
  const bin = join(dir, 'bin/mudrix-desktop');
  const lib = join(dir, 'lib/mudrix');
  const missing = REQUIRED_ARTIFACT_FILES.filter((name) => !existsSync(join(lib, name)));
  let binaryExecutable = false;
  try {
    accessSync(bin, constants.X_OK);
    binaryExecutable = statSync(bin).isFile();
  } catch {
    binaryExecutable = false;
  }
  const libcefSha256 = existsSync(join(lib, 'libcef.so'))
    ? sha256File(join(lib, 'libcef.so'))
    : null;
  const problems = [];
  if (missing.length > 0) problems.push(`missing lib/mudrix files: ${missing.join(', ')}`);
  if (!binaryExecutable) problems.push(`bin/mudrix-desktop is missing or not executable`);
  if (expectedLibcefSha256 && libcefSha256 !== expectedLibcefSha256) {
    problems.push(`libcef.so sha256 is ${libcefSha256}, expected ${expectedLibcefSha256}`);
  }
  return { ok: problems.length === 0, dir, binaryExecutable, libcefSha256, missing, problems };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  const [dir, ...rest] = process.argv.slice(2);
  if (!dir)
    throw new Error(
      'usage: node tools/cef-codecs/check-artifact.mjs <artifact-dir> [--libcef-sha256 <hex>]'
    );
  const flag = rest.indexOf('--libcef-sha256');
  const result = checkArtifact(dir, {
    expectedLibcefSha256: flag >= 0 ? rest[flag + 1] : null,
  });
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) process.exit(1);
}
