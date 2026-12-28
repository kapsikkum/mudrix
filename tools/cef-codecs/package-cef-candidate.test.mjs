import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { computeManifest, loadPin } from '../../apps/desktop/scripts/cef-distribution.mjs';
import {
  buildCandidatePin,
  candidateArchiveName,
  packageCandidate,
  reproducibleTarArgs,
  sha256File,
  validateBuildRecord,
} from './package-cef-candidate.mjs';

const root = resolve(join(dirname(fileURLToPath(import.meta.url)), '..', '..'));
const pinPath = join(root, 'apps/desktop/cef-distribution.json');
const pin = loadPin(pinPath);

// A layout with the verifier's required shape: every pin manifest file plus
// an (empty) libcef_dll/ directory. Contents are dummies; the manifest is
// recomputed over them, exactly like a real build record would carry.
function makeFixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'cef-candidate-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const layoutDir = join(dir, 'layout');
  mkdirSync(join(layoutDir, 'libcef_dll'), { recursive: true });
  for (const file of Object.keys(pin.custom.stagedFilesSha256)) {
    const path = join(layoutDir, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `fixture:${file}\n`);
  }
  chmodSync(join(layoutDir, 'chrome-sandbox'), 0o755);
  const manifest = computeManifest(layoutDir);
  const archive = {
    name: pin.custom.archiveName,
    sha1: '0123456789abcdef0123456789abcdef01234567',
    sha256Provenance: 'b'.repeat(64),
  };
  writeFileSync(
    join(layoutDir, 'archive.json'),
    JSON.stringify({ type: 'minimal', name: archive.name, sha1: archive.sha1 }) + '\n'
  );
  const record = { arch: 'linux64', layoutDir, archive, stagedFilesSha256: manifest };
  const recordPath = join(dir, 'cef-source-build-record.json');
  writeFileSync(recordPath, JSON.stringify(record, null, 2) + '\n');
  return { dir, layoutDir, manifest, archive, record, recordPath };
}

test('candidateArchiveName is linux64-only and derived from the pin version', () => {
  assert.equal(candidateArchiveName(pin), `mudrix-cef-custom-${pin.cefVersion}-linux64.tar.bz2`);
  assert.throws(() => candidateArchiveName(pin, 'linuxarm64'), /linux64-only/);
  assert.throws(() => candidateArchiveName({}), /cefVersion/);
});

test('buildCandidatePin updates the pin fields without mutating the base pin', () => {
  const fakeRecord = {
    archive: {
      name: pin.custom.archiveName,
      sha1: 'a'.repeat(40),
      sha256Provenance: 'c'.repeat(64),
    },
  };
  const fakeManifest = { 'libcef.so': 'd'.repeat(64) };
  const candidate = buildCandidatePin({
    pin,
    record: fakeRecord,
    manifest: fakeManifest,
    hostedArchive: { name: 'x.tar.bz2', sha256: 'e'.repeat(64), size: 42 },
  });
  assert.equal(candidate.custom.status, 'candidate');
  assert.equal(candidate.custom.archiveName, fakeRecord.archive.name);
  assert.equal(candidate.custom.archiveSha1, 'a'.repeat(40));
  assert.equal(candidate.custom.archiveSha256Provenance, 'c'.repeat(64));
  assert.deepEqual(candidate.custom.stagedFilesSha256, fakeManifest);
  assert.deepEqual(candidate.custom.hostedArchive, {
    name: 'x.tar.bz2',
    sha256: 'e'.repeat(64),
    size: 42,
  });
  assert.ok(
    !('downloadUrl' in candidate.custom.hostedArchive),
    'candidate must not look published'
  );
  // Base pin untouched.
  assert.equal(pin.custom.status, 'shipped');
  assert.ok(pin.custom.hostedArchive.downloadUrl);
  assert.throws(
    () =>
      buildCandidatePin({
        pin,
        record: fakeRecord,
        manifest: fakeManifest,
        hostedArchive: { name: 'x', sha256: 'not-a-hash', size: 1 },
      }),
    /SHA-256/
  );
});

test('validateBuildRecord rejects wrong arch, bad hashes and bad archive names', (t) => {
  const { record } = makeFixture(t);
  assert.throws(() => validateBuildRecord({ ...record, arch: 'linuxarm64' }, pin), /arch/);
  assert.throws(
    () => validateBuildRecord({ ...record, archive: { ...record.archive, sha1: 'xyz' } }, pin),
    /SHA-1/
  );
  assert.throws(
    () =>
      validateBuildRecord(
        { ...record, archive: { ...record.archive, name: 'other.tar.bz2' } },
        pin
      ),
    /archive name/
  );
  assert.throws(() => validateBuildRecord({ ...record, stagedFilesSha256: {} }, pin), /manifest/);
  assert.throws(
    () => validateBuildRecord({ ...record, stagedFilesSha256: { 'libcef.so': 'nope' } }, pin),
    /SHA-256/
  );
});

test('reproducible tar args pin sort order, mtime and ownership', () => {
  const args = reproducibleTarArgs('/some/layout');
  assert.ok(args.includes('--sort=name'));
  assert.ok(args.includes('--numeric-owner'));
  assert.ok(args.some((a) => a.startsWith('--mtime=@') && Number(a.slice('--mtime=@'.length)) > 0));
  assert.ok(args.includes('--bzip2'));
});

test('packageCandidate emits tarball, checksum, candidate pin and record copy; re-extraction validates', async (t) => {
  const { dir, recordPath } = makeFixture(t);
  const outDir = join(dir, 'candidate');
  const result = await packageCandidate({ recordPath, pinPath, outDir, arch: 'linux64' });

  assert.equal(result.archiveName, candidateArchiveName(pin));
  assert.ok(existsSync(result.archivePath));
  assert.equal(await sha256File(result.archivePath), result.sha256);
  assert.equal(statSync(result.archivePath).size, result.size);
  assert.equal(
    readFileSync(result.checksumPath, 'utf8'),
    `${result.sha256}  ${result.archiveName}\n`
  );
  assert.deepEqual(readFileSync(result.recordPath), readFileSync(recordPath));

  const candidatePin = loadPin(result.candidatePinPath);
  assert.equal(candidatePin.custom.status, 'candidate');
  assert.deepEqual(candidatePin.custom.hostedArchive, {
    name: result.archiveName,
    sha256: result.sha256,
    size: result.size,
  });
  assert.ok(!('downloadUrl' in candidatePin.custom.hostedArchive));

  // Re-extract like the consuming workflows do, then byte-validate against
  // the candidate pin (not the shipped pin).
  const cefPath = join(dir, 'cef-path');
  const canonical = join(cefPath, pin.cefVersion, 'cef_linux_x86_64');
  mkdirSync(canonical, { recursive: true });
  const extract = spawnSync('tar', ['-xjf', result.archivePath, '-C', canonical], {
    encoding: 'utf8',
  });
  assert.equal(extract.status, 0, extract.stderr);

  const env = { ...process.env, CEF_PATH: cefPath };
  for (const name of ['FLATPAK', 'NIX_CEF_BINARY', 'CEF_DOWNLOAD_URL', 'MUDRIX_CEF_DIST_DIR'])
    delete env[name];
  const verify = spawnSync(
    process.execPath,
    [
      join(root, 'apps/desktop/scripts/verify-cef-distribution.mjs'),
      '--pin',
      result.candidatePinPath,
      '--mode',
      'custom',
      '--arch',
      'linux64',
    ],
    { cwd: root, env, encoding: 'utf8' }
  );
  assert.equal(verify.status, 0, verify.stderr || verify.stdout);
  assert.equal(JSON.parse(verify.stdout).byteValidated, true);
});

test('packaging is reproducible across mtime changes', async (t) => {
  const { dir, layoutDir, recordPath } = makeFixture(t);
  const first = await packageCandidate({ recordPath, pinPath, outDir: join(dir, 'one') });
  const later = new Date('2030-01-01T00:00:00Z');
  for (const file of Object.keys(pin.custom.stagedFilesSha256)) {
    utimesSync(join(layoutDir, file), later, later);
  }
  const second = await packageCandidate({ recordPath, pinPath, outDir: join(dir, 'two') });
  assert.equal(second.sha256, first.sha256);
  assert.deepEqual(readFileSync(second.archivePath), readFileSync(first.archivePath));
});

test('packageCandidate refuses a layout drifted from the build record', async (t) => {
  const { dir, layoutDir, recordPath } = makeFixture(t);
  writeFileSync(join(layoutDir, 'libcef.so'), 'tampered\n');
  await assert.rejects(
    packageCandidate({ recordPath, pinPath, outDir: join(dir, 'candidate') }),
    /stagedFilesSha256 mismatch/
  );
});

test('packageCandidate refuses an archive.json that disagrees with the record', async (t) => {
  const { dir, layoutDir, record, recordPath } = makeFixture(t);
  writeFileSync(
    join(layoutDir, 'archive.json'),
    JSON.stringify({ type: 'minimal', name: record.archive.name, sha1: 'f'.repeat(40) }) + '\n'
  );
  await assert.rejects(
    packageCandidate({ recordPath, pinPath, outDir: join(dir, 'candidate') }),
    /archive\.json/
  );
});

test('packageCandidate refuses non-linux64 before writing output', async (t) => {
  const { dir, recordPath } = makeFixture(t);
  const outDir = join(dir, 'candidate-arm64');
  await assert.rejects(
    packageCandidate({ recordPath, pinPath, outDir, arch: 'linuxarm64' }),
    /linux64-only/
  );
  assert.ok(!existsSync(outDir));
});
