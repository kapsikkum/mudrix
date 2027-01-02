import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  MANIFEST_FILES,
  checkDownloadUrl,
  computeManifest,
  loadPin,
  verifyDistribution,
} from './cef-distribution.mjs';

const pinPath = new URL('../cef-distribution.json', import.meta.url).pathname;
const pin = loadPin(pinPath);
const sha = (buf) => createHash('sha256').update(buf).digest('hex');

// A fake distribution directory with every manifest file + build inputs.
function fakeDistribution(t, archive, { contents = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'mudrix-cef-dist-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const name of MANIFEST_FILES) {
    const path = join(dir, name);
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, contents[name] ?? `${name}-content`);
  }
  mkdirSync(join(dir, 'libcef_dll'));
  if (archive !== null) writeFileSync(join(dir, 'archive.json'), JSON.stringify(archive));
  return dir;
}

function customPinFor(dir, overrides = {}) {
  return {
    ...pin,
    custom: {
      archiveName: `cef_binary_${pin.cefVersion}+g8900448+chromium-158.0.8127.108_linux64_minimal.tar.bz2`,
      archiveSha1: 'a'.repeat(40),
      archiveSha256Provenance: 'b'.repeat(64),
      stagedFilesSha256: computeManifest(dir),
      ...overrides,
    },
  };
}

const officialArchive = () => {
  const e = pin.official.linux64.minimal;
  return { type: 'minimal', name: e.name, sha1: e.sha1 };
};

test('official mode checks archive.json metadata only (byteValidated:false)', (t) => {
  const dir = fakeDistribution(t, officialArchive());
  const result = verifyDistribution({
    mode: 'official',
    explicitDir: dir,
    pin,
    arch: 'linux64',
    env: {},
  });
  assert.equal(result.archive.name, pin.official.linux64.minimal.name);
  // archive.json is self-reported: matching it proves nothing about the bytes.
  assert.equal(result.byteValidated, false);
  assert.equal(result.archiveJsonTrusted, false);
});

test('official mode rejects a different archive', (t) => {
  const standard = pin.official.linux64.standard;
  const dir = fakeDistribution(t, { type: 'standard', name: standard.name, sha1: standard.sha1 });
  assert.throws(
    () => verifyDistribution({ mode: 'official', explicitDir: dir, pin, arch: 'linux64', env: {} }),
    /expected "cef_binary_158\.0\.7/
  );
});

test('official mode without a directory reports the trusted download', () => {
  const result = verifyDistribution({ mode: 'official', pin, arch: 'linux64', env: {} });
  assert.equal(result.willDownload, true);
  assert.equal(result.byteValidated, false);
});

test('an untrusted CEF_DOWNLOAD_URL is refused everywhere', () => {
  assert.throws(
    () => checkDownloadUrl({ CEF_DOWNLOAD_URL: 'https://example.invalid/cef' }),
    /only https:\/\/cef-builds\.spotifycdn\.com is trusted/
  );
  assert.equal(
    checkDownloadUrl({ CEF_DOWNLOAD_URL: 'https://cef-builds.spotifycdn.com/' }),
    'https://cef-builds.spotifycdn.com'
  );
});

test('provider env overrides are refused on presence, even empty (build.rs env::var().is_ok())', (t) => {
  const dir = fakeDistribution(t, officialArchive());
  for (const env of [{ FLATPAK: '' }, { NIX_CEF_BINARY: '' }, { FLATPAK: '1', CEF_PATH: dir }]) {
    assert.throws(
      () => verifyDistribution({ mode: 'official', explicitDir: dir, pin, arch: 'linux64', env }),
      /redirect away from \$CEF_PATH/
    );
    assert.throws(
      () =>
        verifyDistribution({
          mode: 'custom',
          explicitDir: dir,
          pin: customPinFor(dir),
          arch: 'linux64',
          env: { CEF_PATH: dir, ...env },
        }),
      /redirect away from \$CEF_PATH/
    );
  }
});

test('custom mode requires $CEF_PATH canonical; --dir alone proves nothing', (t) => {
  const dir = fakeDistribution(t, officialArchive());
  assert.throws(
    () =>
      verifyDistribution({
        mode: 'custom',
        explicitDir: dir,
        pin: customPinFor(dir),
        arch: 'linux64',
        env: {},
      }),
    /one canonical distribution path/
  );
});

test('custom mode refuses an explicit dir that differs from the $CEF_PATH resolution', (t) => {
  const canonical = fakeDistribution(t, officialArchive());
  const other = fakeDistribution(t, officialArchive());
  assert.throws(
    () =>
      verifyDistribution({
        mode: 'custom',
        explicitDir: other,
        pin: customPinFor(canonical),
        arch: 'linux64',
        env: { CEF_PATH: canonical },
      }),
    /does not match the canonical \$CEF_PATH resolution/
  );
});

test('custom mode fails closed while the pin is unfilled (incl. staged manifest)', (t) => {
  const dir = fakeDistribution(t, officialArchive());
  const unfilled = structuredClone(pin);
  unfilled.custom.status = 'not-built';
  unfilled.custom.archiveName = null;
  unfilled.custom.archiveSha1 = null;
  unfilled.custom.archiveSha256Provenance = null;
  unfilled.custom.stagedFilesSha256 = {};
  assert.throws(
    () =>
      verifyDistribution({
        mode: 'custom',
        pin: unfilled,
        arch: 'linux64',
        env: { CEF_PATH: dir },
      }),
    /custom CEF distribution is not pinned \(missing: archiveName, archiveSha1, archiveSha256Provenance, stagedFilesSha256\.libcef\.so/
  );
});

test('custom mode accepts the versioned $CEF_PATH/<version>/cef_linux_x86_64 layout build.rs uses', (t) => {
  const base = mkdtempSync(join(tmpdir(), 'mudrix-cef-ver-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const dir = join(base, pin.cefVersion, 'cef_linux_x86_64');
  mkdirSync(dir, { recursive: true });
  for (const name of MANIFEST_FILES) {
    const path = join(dir, name);
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, `${name}-content`);
  }
  mkdirSync(join(dir, 'libcef_dll'));
  const custom = customPinFor(dir);
  writeFileSync(
    join(dir, 'archive.json'),
    JSON.stringify({
      type: 'minimal',
      name: custom.custom.archiveName,
      sha1: custom.custom.archiveSha1,
    })
  );
  const result = verifyDistribution({
    mode: 'custom',
    explicitDir: base, // resolves through 158.0.7/cef_linux_x86_64, same canonical dir
    pin: custom,
    arch: 'linux64',
    env: { CEF_PATH: base },
  });
  assert.equal(result.dir, dir);
  assert.equal(result.byteValidated, true);
  assert.equal(result.stagedFilesSha256['libcef.so'], sha(Buffer.from('libcef.so-content')));
});

test('custom mode rejects an archiveName cef-dll-sys check_archive_json would not accept', (t) => {
  const dir = fakeDistribution(t, officialArchive());
  const custom = customPinFor(dir, { archiveName: 'cef_binary_custom_linux64_minimal.tar.bz2' });
  writeFileSync(
    join(dir, 'archive.json'),
    JSON.stringify({
      type: 'minimal',
      name: custom.custom.archiveName,
      sha1: custom.custom.archiveSha1,
    })
  );
  assert.throws(
    () =>
      verifyDistribution({ mode: 'custom', pin: custom, arch: 'linux64', env: { CEF_PATH: dir } }),
    /check_archive_json would reject/
  );
});

test('custom mode byte-checks every manifest file, not just libcef', (t) => {
  const dir = fakeDistribution(t, officialArchive());
  const custom = customPinFor(dir);
  writeFileSync(
    join(dir, 'archive.json'),
    JSON.stringify({
      type: 'minimal',
      name: custom.custom.archiveName,
      sha1: custom.custom.archiveSha1,
    })
  );
  writeFileSync(join(dir, 'libvulkan.so.1'), 'tampered');
  assert.throws(
    () =>
      verifyDistribution({ mode: 'custom', pin: custom, arch: 'linux64', env: { CEF_PATH: dir } }),
    /libvulkan\.so\.1 sha256 is .* expected/
  );
});

test('custom mode rejects a manifest with a missing entry', (t) => {
  const dir = fakeDistribution(t, officialArchive());
  const stagedFilesSha256 = computeManifest(dir);
  delete stagedFilesSha256['icudtl.dat'];
  const custom = customPinFor(dir, { stagedFilesSha256 });
  writeFileSync(
    join(dir, 'archive.json'),
    JSON.stringify({
      type: 'minimal',
      name: custom.custom.archiveName,
      sha1: custom.custom.archiveSha1,
    })
  );
  assert.throws(
    () =>
      verifyDistribution({ mode: 'custom', pin: custom, arch: 'linux64', env: { CEF_PATH: dir } }),
    /stagedFilesSha256\.icudtl\.dat/
  );
});

test('custom mode never accepts a download URL', (t) => {
  const dir = fakeDistribution(t, officialArchive());
  assert.throws(
    () =>
      verifyDistribution({
        mode: 'custom',
        pin: customPinFor(dir),
        arch: 'linux64',
        env: { CEF_PATH: dir, CEF_DOWNLOAD_URL: 'https://cef-builds.spotifycdn.com' },
      }),
    /never downloaded/
  );
});

test('computeManifest covers MANIFEST_FILES and refuses partial directories', (t) => {
  const dir = fakeDistribution(t, null);
  const manifest = computeManifest(dir);
  assert.deepEqual(Object.keys(manifest).sort(), [...MANIFEST_FILES].sort());
  assert.equal(manifest['libcef.so'], sha(Buffer.from('libcef.so-content')));
  const empty = mkdtempSync(join(tmpdir(), 'mudrix-cef-empty-'));
  t.after(() => rmSync(empty, { recursive: true, force: true }));
  assert.throws(() => computeManifest(empty), /missing files: libcef\.so/);
});
