import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadPin } from '../../apps/desktop/scripts/cef-distribution.mjs';
import {
  DISK_FLOOR_BYTES,
  assessTools,
  automateArgs,
  buildEnv,
  buildSteps,
  checkDisk,
  checkRam,
  composeGnDefines,
  findMinimalDistribution,
  mergeLayout,
  parseArgsGn,
} from './build-cef-source.mjs';

const pinPath = new URL('../../apps/desktop/cef-distribution.json', import.meta.url).pathname;
const pin = loadPin(pinPath);
const sb = pin.custom.sourceBuild;

test('pin carries the exact CEF/Chromium revisions of the 152.0.6 build', () => {
  assert.equal(sb.commit, '708dc140cbc3286826a8abef89dc23a44ff9ea72');
  assert.equal(sb.branch, '7977');
  assert.equal(sb.chromiumCheckout, 'refs/tags/152.0.7977.83');
  assert.equal(sb.chromiumCommit, '79460ebecaa5625e57a5fb679a735659e73dc687');
  assert.equal(pin.cefBinaryVersion, '152.0.6+g708dc14+chromium-152.0.7977.83');
  assert.deepEqual(sb.runnerLabels, ['self-hosted', 'linux', 'mudrix-cef-source-build']);
});

test('GN composition = official CEF Linux base + pin codec flags, pin wins', () => {
  const x64 = composeGnDefines('linux64', pin);
  assert.ok(x64.includes('proprietary_codecs=true'));
  assert.ok(x64.includes('ffmpeg_branding=Chrome'));
  assert.ok(x64.includes('use_sysroot=true') && x64.includes('is_cfi=false'));
  assert.ok(x64.includes('symbol_level=0') && !x64.includes('symbol_level=1'));
  const arm = composeGnDefines('linuxarm64', pin);
  assert.ok(arm.includes('use_thin_lto=false') && arm.includes('chrome_pgo_phase=0'));
  assert.equal(buildEnv('linuxarm64', pin, {}).CEF_INSTALL_SYSROOT, 'arm64');
  assert.equal(buildEnv('linux64', pin, {}).CEF_ARCHIVE_FORMAT, 'tar.bz2');
});

test('automate invocation pins checkout, never overrides URLs, never uploads', () => {
  for (const arch of ['linux64', 'linuxarm64']) {
    const args = automateArgs({ arch, downloadDir: '/build/dl', pin }).join(' ');
    assert.ok(args.includes(`--checkout=${sb.commit}`), args);
    assert.ok(args.includes(`--branch=${sb.branch}`), args);
    assert.ok(args.includes('--minimal-distrib-only') && args.includes('--no-debug-build'), args);
    assert.ok(
      !args.includes('--chromium-checkout') &&
        !args.includes('--url=') &&
        !args.includes('--depot-tools-archive'),
      args
    );
    assert.ok(!/upload|publish|release/.test(args), args);
  }
  const steps = buildSteps({
    arch: 'linux64',
    downloadDir: '/build/dl',
    outDir: '/build/out',
    pin,
  });
  const rendered = steps
    .map((s) => `${s.cmd} ${(s.args ?? []).join(' ')} ${JSON.stringify(s.env ?? {})}`)
    .join('\n');
  assert.ok(rendered.includes('proprietary_codecs=true'));
  assert.ok(!/upload-artifact|curl|wget|gh release|publish/.test(rendered), rendered);
});

test('disk and RAM preflight thresholds (Chromium >=100GB floor, pin margin, CEF 16GB RAM)', () => {
  assert.equal(checkDisk(160e9, { minFreeBytes: sb.minFreeDiskBytes }).ok, true);
  assert.equal(checkDisk(120e9, { minFreeBytes: sb.minFreeDiskBytes }).ok, false);
  assert.equal(
    checkDisk(120e9, { minFreeBytes: sb.minFreeDiskBytes }).marginBytes,
    120e9 - sb.minFreeDiskBytes
  );
  assert.throws(
    () => checkDisk(999e9, { minFreeBytes: DISK_FLOOR_BYTES - 1 }),
    /below the .* floor/
  );
  assert.equal(checkRam(32e9, { minRamBytes: sb.minRamBytes }).ok, true);
  assert.equal(checkRam(8e9, { minRamBytes: sb.minRamBytes }).ok, false);
});

test('assessTools distinguishes required launch tools from other build prerequisites', () => {
  const hosted = assessTools({ git: 'git 2.x', python3: 'Python 3.14' });
  assert.equal(hosted.ok, true);
  assert.deepEqual(hosted.missingBundledOnHost, ['gn', 'ninja', 'clang']);
  assert.match(hosted.hostBuildDependenciesNote, /pkg-config/);
  assert.match(hosted.bundledNote, /bundled copies/);
  const bare = assessTools({ python3: 'Python 3.14' });
  assert.equal(bare.ok, false);
  assert.deepEqual(bare.missingRequired, ['git']);
  assert.equal(
    assessTools({ git: 'x', python3: 'y', gn: '1', ninja: '1', clang: '1', 'pkg-config': '1' })
      .bundledNote,
    null
  );
});

test('parseArgsGn extracts actual values from a built args.gn', () => {
  const text = [
    'is_official_build = true',
    'proprietary_codecs = true',
    'ffmpeg_branding = "Chrome"',
    'symbol_level = 0',
    'use_sysroot = true',
    'target_os = "linux" # comment',
    ' unrelated = 1',
  ].join('\n');
  assert.deepEqual(parseArgsGn(text), {
    is_official_build: 'true',
    proprietary_codecs: 'true',
    ffmpeg_branding: '"Chrome"',
    symbol_level: '0',
    use_sysroot: 'true',
  });
});

test('upstream minimal output contains both archive and directory; layout promotes Release and Resources', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'mudrix-distrib-'));
  t.after(() => rmSync(root, { recursive: true }));
  const name = `cef_binary_${pin.cefBinaryVersion}_linux64_minimal`;
  const distrib = join(root, name);
  mkdirSync(join(distrib, 'Release'), { recursive: true });
  mkdirSync(join(distrib, 'Resources/locales'), { recursive: true });
  mkdirSync(join(distrib, 'include'), { recursive: true });
  writeFileSync(join(distrib, 'CMakeLists.txt'), 'root');
  writeFileSync(join(distrib, 'include/cef_api_versions.h'), 'hdr');
  writeFileSync(join(distrib, 'Release/libcef.so'), 'so');
  writeFileSync(join(distrib, 'Resources/locales/en-US.pak'), 'pak');
  writeFileSync(join(distrib, 'Resources/icudtl.dat'), 'icu');
  assert.throws(
    () => findMinimalDistribution(root, 'linux64', pin.cefBinaryVersion),
    /and its .tar.bz2 archive/
  );
  writeFileSync(`${distrib}.tar.bz2`, 'archive');
  assert.deepEqual(findMinimalDistribution(root, 'linux64', pin.cefBinaryVersion), {
    name,
    directory: distrib,
    archive: `${distrib}.tar.bz2`,
  });
  const layout = mergeLayout(distrib, join(root, 'layout'));
  assert.equal(layout, join(root, 'layout'));
  for (const [f, want] of [
    ['CMakeLists.txt', 'root'],
    ['include/cef_api_versions.h', 'hdr'],
    ['libcef.so', 'so'],
    ['locales/en-US.pak', 'pak'],
    ['icudtl.dat', 'icu'],
  ]) {
    const path = join(layout, f);
    assert.ok(existsSync(path), path);
    assert.equal(readFileSync(path, 'utf8'), want);
  }
});
