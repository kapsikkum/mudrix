#!/usr/bin/env node
// Package a finished CEF source build (tools/cef-codecs/build-cef-source.mjs
// --execute) into an unpublished CI candidate: a reproducible linux64 layout
// tar.bz2, its .sha256 checksum, a candidate pin (cef-distribution.json shape
// with custom.status "candidate" and no hostedArchive.downloadUrl), and a copy
// of the build record. Promotion to mudrix-cef and updating the checked-in
// pin are separate maintainer actions (see docs/CEF_CODECS.md).
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  createReadStream,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  closeSync,
  readFileSync,
  readSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { computeManifest, loadPin } from '../../apps/desktop/scripts/cef-distribution.mjs';

export const CANDIDATE_PIN_FILE = 'cef-distribution.candidate.json';
export const CANDIDATE_RECORD_FILE = 'cef-source-build-record.json';
// Fixed tarball timestamp so identical layouts package byte-identically
// (1980-01-01T00:00:00Z, the classic reproducible-builds epoch).
export const REPRODUCIBLE_TAR_MTIME = '@315532800';

export function candidateArchiveName(pin, arch = 'linux64') {
  if (arch !== 'linux64') {
    throw new Error(
      `candidate packaging is linux64-only (the hosted pin arch), got ${arch}; refusing to package`
    );
  }
  if (!pin || typeof pin.cefVersion !== 'string' || !/^\d+\.\d+\.\d+$/.test(pin.cefVersion)) {
    throw new Error(`pin has no usable cefVersion: ${pin?.cefVersion}`);
  }
  return `mudrix-cef-custom-${pin.cefVersion}-linux64.tar.bz2`;
}

function isHex(value, length) {
  return typeof value === 'string' && new RegExp(`^[0-9a-f]{${length}}$`).test(value);
}

// Validate the build record before trusting any of it for a candidate pin.
// Pure except for the layoutDir existence check.
export function validateBuildRecord(record, pin, arch = 'linux64') {
  if (arch !== 'linux64') {
    throw new Error(`candidate packaging is linux64-only, got ${arch}`);
  }
  if (!record || typeof record !== 'object') throw new Error('build record is not an object');
  if (record.arch !== arch) {
    throw new Error(`build record arch ${record.arch} does not match requested arch ${arch}`);
  }
  const archive = record.archive ?? {};
  const expectedPrefix = `cef_binary_${pin?.cefVersion}+`;
  if (
    typeof archive.name !== 'string' ||
    !archive.name.startsWith(expectedPrefix) ||
    !archive.name.endsWith('_linux64_minimal.tar.bz2')
  ) {
    throw new Error(
      `build record archive name ${archive.name} is not a linux64 minimal archive for pin CEF ${pin?.cefVersion}`
    );
  }
  if (!isHex(archive.sha1, 40))
    throw new Error(`build record archive.sha1 is not a SHA-1: ${archive.sha1}`);
  if (!isHex(archive.sha256Provenance, 64)) {
    throw new Error('build record archive.sha256Provenance is not a SHA-256');
  }
  const manifest = record.stagedFilesSha256;
  if (
    !manifest ||
    typeof manifest !== 'object' ||
    Array.isArray(manifest) ||
    Object.keys(manifest).length === 0
  ) {
    throw new Error('build record carries no stagedFilesSha256 manifest');
  }
  for (const [file, hash] of Object.entries(manifest)) {
    if (!isHex(hash, 64))
      throw new Error(`build record manifest hash for ${file} is not a SHA-256`);
  }
  if (typeof record.layoutDir !== 'string' || !record.layoutDir) {
    throw new Error('build record carries no layoutDir');
  }
  const layoutDir = resolve(record.layoutDir);
  if (!lstatSync(layoutDir, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`layout directory from build record does not exist: ${layoutDir}`);
  }
  return { archive, layoutDir, manifest };
}

export function manifestsEqual(a, b) {
  const canonical = (m) =>
    JSON.stringify(
      Object.fromEntries(Object.entries(m ?? {}).sort(([x], [y]) => (x < y ? -1 : 1)))
    );
  return canonical(a) === canonical(b);
}

// The candidate pin: a clone of the base pin with the built archive's
// metadata/manifest and the new tarball's hostedArchive name/hash/size.
// downloadUrl is deleted on purpose: nothing is published yet, so the
// candidate must not look downloadable. Promotion re-adds it with the real
// mudrix-cef release URL in the reviewed pin update.
export function buildCandidatePin({ pin, record, manifest, hostedArchive }) {
  if (
    !isHex(hostedArchive?.sha256, 64) ||
    !Number.isInteger(hostedArchive?.size) ||
    hostedArchive.size <= 0
  ) {
    throw new Error(
      `hostedArchive needs a SHA-256 and a positive size: ${JSON.stringify(hostedArchive)}`
    );
  }
  const candidate = structuredClone(pin);
  candidate.custom.archiveName = record.archive.name;
  candidate.custom.archiveSha1 = record.archive.sha1;
  candidate.custom.archiveSha256Provenance = record.archive.sha256Provenance;
  candidate.custom.stagedFilesSha256 = structuredClone(manifest);
  candidate.custom.hostedArchive = {
    name: hostedArchive.name,
    sha256: hostedArchive.sha256,
    size: hostedArchive.size,
  };
  candidate.custom.status = 'candidate';
  return candidate;
}

export async function sha256File(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

// Reproducible tar argv: sorted entries, fixed mtime/owner/group, bzip2.
// GNU tar only (the CI runner and this repo's Linux build hosts have it).
export function reproducibleTarArgs(layoutDir) {
  return [
    '--sort=name',
    `--mtime=${REPRODUCIBLE_TAR_MTIME}`,
    '--owner=0',
    '--group=0',
    '--numeric-owner',
    '--bzip2',
    '-cf',
    '-',
    '-C',
    layoutDir,
    '.',
  ];
}

export function createReproducibleTarBz2(layoutDir, tarPath) {
  const fd = openSync(tarPath, 'w');
  try {
    const r = spawnSync('tar', reproducibleTarArgs(layoutDir), {
      stdio: ['ignore', fd, 'inherit'],
    });
    if (r.error) throw r.error;
    if (r.status !== 0) throw new Error(`tar failed (${r.status}) packaging ${layoutDir}`);
  } finally {
    closeSync(fd);
  }
  const head = Buffer.alloc(3);
  const readFd = openSync(tarPath, 'r');
  try {
    readSync(readFd, head, 0, 3, 0);
  } finally {
    closeSync(readFd);
  }
  if (head.toString('latin1') !== 'BZh')
    throw new Error(`packaged archive is not bzip2: ${tarPath}`);
  if (!statSync(tarPath).isFile() || statSync(tarPath).size <= 0) {
    throw new Error(`packaged archive is empty: ${tarPath}`);
  }
  return tarPath;
}

// Orchestration: record + pin + layout -> candidate dir holding the tarball,
// its .sha256, the candidate pin, and a copy of the build record.
export async function packageCandidate({ recordPath, pinPath, outDir, arch = 'linux64' }) {
  const pin = loadPin(pinPath);
  const archiveName = candidateArchiveName(pin, arch); // arch gate before any output
  const recordFile = resolve(recordPath);
  const record = JSON.parse(readFileSync(recordFile, 'utf8'));
  const { layoutDir, manifest: recordManifest } = validateBuildRecord(record, pin, arch);

  // The layout on disk must still hash to exactly what the build recorded.
  const manifest = computeManifest(layoutDir);
  if (!manifestsEqual(manifest, recordManifest)) {
    const drifted = Object.keys(manifest)
      .filter((key) => manifest[key] !== recordManifest[key])
      .concat(Object.keys(recordManifest).filter((key) => !(key in manifest)));
    throw new Error(
      `stagedFilesSha256 mismatch between build record and layout ${layoutDir} (files: ${drifted.join(', ')}); refusing to package a drifted layout`
    );
  }

  // Cross-check the layout's self-reported archive.json (metadata only; the
  // manifest above is the trust anchor, exactly as in the verifier).
  const archiveJsonPath = join(layoutDir, 'archive.json');
  if (!existsSync(archiveJsonPath))
    throw new Error(`layout is missing archive.json: ${archiveJsonPath}`);
  const archiveJson = JSON.parse(readFileSync(archiveJsonPath, 'utf8'));
  if (
    archiveJson.type !== 'minimal' ||
    archiveJson.name !== record.archive.name ||
    archiveJson.sha1 !== record.archive.sha1
  ) {
    throw new Error(
      `archive.json in ${layoutDir} does not match the build record archive (${archiveJson.name}/${archiveJson.sha1}); refusing to package`
    );
  }

  const out = resolve(outDir);
  mkdirSync(out, { recursive: true });
  const tarPath = join(out, archiveName);
  const pinOutPath = join(out, CANDIDATE_PIN_FILE);
  const recordOutPath = join(out, CANDIDATE_RECORD_FILE);
  const checksumPath = `${tarPath}.sha256`;
  for (const existing of [tarPath, pinOutPath, recordOutPath, checksumPath]) {
    if (existsSync(existing))
      throw new Error(`refusing to overwrite existing candidate file: ${existing}`);
  }

  createReproducibleTarBz2(layoutDir, tarPath);
  const sha256 = await sha256File(tarPath);
  const size = statSync(tarPath).size;
  writeFileSync(checksumPath, `${sha256}  ${archiveName}\n`);

  const candidatePin = buildCandidatePin({
    pin,
    record,
    manifest,
    hostedArchive: { name: archiveName, sha256, size },
  });
  writeFileSync(pinOutPath, JSON.stringify(candidatePin, null, 2) + '\n');

  if (resolve(recordOutPath) !== recordFile) cpSync(recordFile, recordOutPath);

  return {
    archiveName,
    archivePath: tarPath,
    sha256,
    size,
    checksumPath,
    candidatePinPath: pinOutPath,
    recordPath: recordOutPath,
    manifest,
  };
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  const argv = process.argv.slice(2);
  const valueOf = (flag) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  if (argv.some((a) => a.startsWith('--upload') || a.startsWith('--publish'))) {
    throw new Error('refusing: this script never uploads or publishes candidate archives');
  }
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const recordPath = valueOf('--record');
  const outDir = valueOf('--out-dir');
  if (!recordPath || !outDir) {
    throw new Error(
      'usage: package-cef-candidate.mjs --record <cef-source-build-record.json> --out-dir <dir> [--pin <cef-distribution.json>] [--arch linux64]'
    );
  }
  const result = await packageCandidate({
    recordPath,
    pinPath: valueOf('--pin') ?? join(root, 'apps/desktop/cef-distribution.json'),
    outDir,
    arch: valueOf('--arch') ?? 'linux64',
  });
  console.log(JSON.stringify({ candidate: result }, null, 2));
}
