import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadPin } from '../../apps/desktop/scripts/cef-distribution.mjs';
import {
  DISK_FLOOR_BYTES,
  FRAMELESS_WAYLAND_PATCH_FILE,
  FRAMELESS_WAYLAND_TARGET_FILE,
  SOURCE_PATCH_STATUS_FILE,
  applySourcePatches,
  assessTools,
  automateArgs,
  buildAutomateArgs,
  buildEnv,
  buildSteps,
  checkDisk,
  checkRam,
  classifySourcePatch,
  composeGnDefines,
  fetchAutomateArgs,
  findMinimalDistribution,
  hasWaylandFramelessFix,
  mergeLayout,
  parseArgsGn,
  readSourcePatchStatus,
  selectSourcePatches,
  sha256Hex,
  sourcePatchFilePath,
  writeSourcePatchStatus,
} from './build-cef-source.mjs';

const pinPath = new URL('../../apps/desktop/cef-distribution.json', import.meta.url).pathname;
const pin = loadPin(pinPath);
const sb = pin.custom.sourceBuild;

test('pin carries the exact CEF/Chromium revisions of the 158.0.7 build', () => {
  assert.equal(sb.commit, '89004482e7003e635a6178275ac8c294c1512103');
  assert.equal(sb.branch, '8127');
  assert.equal(sb.chromiumCheckout, 'refs/tags/158.0.8127.108');
  assert.equal(sb.chromiumCommit, '5ff9b21a37fbc784561076fb23670ae4694bb605');
  assert.equal(pin.cefBinaryVersion, '158.0.7+g8900448+chromium-158.0.8127.108');
  assert.deepEqual(sb.runnerLabels, ['self-hosted', 'linux', 'mudrix-cef-source-build']);
  // Build-wrapper capability for the next rebuild; the hosted archive pinned
  // alongside it is the pre-patch build until a rebuilt one is published.
  assert.equal(pin.custom.waylandFrameless, true);
  assert.match(pin.custom.hostedArchive.downloadUrl, /kapsikkum\/mudrix-cef\/releases/);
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
    // Fetch phase: sources only, on fresh dirs (no clean-checkout pass).
    const fetchArgs = fetchAutomateArgs({ arch, downloadDir: '/build/dl', pin }).join(' ');
    assert.ok(fetchArgs.includes(`--checkout=${sb.commit}`), fetchArgs);
    assert.ok(fetchArgs.includes(`--branch=${sb.branch}`), fetchArgs);
    assert.ok(fetchArgs.includes('--no-build') && fetchArgs.includes('--no-distrib'), fetchArgs);
    assert.ok(
      !fetchArgs.includes('--force-build') &&
        !fetchArgs.includes('--force-distrib') &&
        !fetchArgs.includes('--no-update') &&
        !fetchArgs.includes('--minimal-distrib-only'),
      fetchArgs
    );
    // Build phase: patched tree only, no re-update.
    const buildArgs = buildAutomateArgs({ arch, downloadDir: '/build/dl', pin }).join(' ');
    assert.ok(buildArgs.includes(`--checkout=${sb.commit}`), buildArgs);
    assert.ok(buildArgs.includes(`--branch=${sb.branch}`), buildArgs);
    assert.ok(buildArgs.includes('--no-update'), buildArgs);
    assert.ok(
      buildArgs.includes('--force-build') && buildArgs.includes('--force-distrib'),
      buildArgs
    );
    assert.ok(
      buildArgs.includes('--minimal-distrib-only') && buildArgs.includes('--no-debug-build'),
      buildArgs
    );
    assert.ok(!buildArgs.includes('--no-build') && !buildArgs.includes('--no-distrib'), buildArgs);
    for (const args of [fetchArgs, buildArgs]) {
      assert.ok(
        !args.includes('--chromium-checkout') &&
          !args.includes('--url=') &&
          !args.includes('--depot-tools-archive'),
        args
      );
      assert.ok(!/upload|publish/.test(args), args);
      assert.ok(!args.includes('--force-clean'), args);
    }
    // Back-compat alias names the build phase.
    assert.deepEqual(
      automateArgs({ arch, downloadDir: '/build/dl', pin }),
      buildAutomateArgs({ arch, downloadDir: '/build/dl', pin })
    );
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
  assert.ok(!rendered.includes('--force-clean'), rendered);
});

test('buildSteps order: fetch sources, patch chromium/src/cef, build patched tree, record', () => {
  const steps = buildSteps({
    arch: 'linux64',
    downloadDir: '/build/dl',
    outDir: '/build/out',
    pin,
  });
  const rendered = steps.map(
    (s) => `${s.cmd} ${(s.args ?? []).join(' ')} ${JSON.stringify(s.env ?? {})}`
  );
  const idxFetch = rendered.findIndex(
    (r) => r.includes('--no-build') && r.includes('--no-distrib')
  );
  const idxPatch = steps.findIndex((s) => s.kind === 'source-patches');
  const idxBuild = rendered.findIndex(
    (r, i) => i > idxFetch && r.includes('--no-update') && r.includes('--force-build')
  );
  const idxRecord = steps.findIndex((s) => s.kind === 'record');
  assert.ok(idxFetch >= 0, rendered.join('\n'));
  assert.ok(idxPatch > idxFetch, `patch step after fetch: ${idxPatch} > ${idxFetch}`);
  assert.ok(idxBuild > idxPatch, `build step after patch: ${idxBuild} > ${idxPatch}`);
  assert.equal(idxRecord, steps.length - 1);
  assert.ok(rendered[idxBuild].includes('--force-distrib'));
  // Patch step targets the fetched CEF copy with git apply on the repo patch.
  assert.equal(steps[idxPatch].cmd, 'git');
  assert.ok(steps[idxPatch].args.includes(join('/build/dl', 'chromium/src/cef')));
  assert.ok(steps[idxPatch].args.join(' ').includes(FRAMELESS_WAYLAND_PATCH_FILE));
  // Codec GN flags ride on both automate phases.
  assert.ok(rendered[idxFetch].includes('proprietary_codecs=true'));
  assert.ok(rendered[idxBuild].includes('proprietary_codecs=true'));
  assert.ok(rendered[idxBuild].includes('ffmpeg_branding=Chrome'));
  for (const line of rendered) assert.ok(!line.includes('--force-clean'), line);
  // No pin capability -> no patch step between fetch and build.
  const off = structuredClone(pin);
  off.custom.waylandFrameless = false;
  const offSteps = buildSteps({
    arch: 'linux64',
    downloadDir: '/build/dl',
    outDir: '/build/out',
    pin: off,
  });
  assert.ok(!offSteps.some((s) => s.kind === 'source-patches'));
});

// window_view.cc shapes for the pure detector/classifier tests: the pinned
// (unpatched) snippet around CreateWidget, and the same tree after the fix.
const WINDOW_VIEW_PINNED = [
  '#if BUILDFLAG(IS_WIN)',
  '  if (is_frameless_) {',
  '    params.remove_standard_frame = true;',
  '  }',
  '#endif',
  '  widget->Init(std::move(params));',
].join('\n');
const WINDOW_VIEW_FIXED = [
  '#if BUILDFLAG(IS_OZONE)',
  'bool IsRunningOnWayland() {',
  '  return ui::OzonePlatform::GetPlatformNameForTest() == "wayland";',
  '}',
  '#endif',
  '#if BUILDFLAG(IS_WIN)',
  '  if (is_frameless_) {',
  '    params.remove_standard_frame = true;',
  '  }',
  '#elif BUILDFLAG(IS_OZONE)',
  '  if (is_frameless_ && IsRunningOnWayland()) {',
  '    params.remove_standard_frame = true;',
  '  }',
  '#endif',
].join('\n');

test('selectSourcePatches gates the frameless patch on custom.waylandFrameless', () => {
  assert.deepEqual(selectSourcePatches(pin), [
    {
      file: FRAMELESS_WAYLAND_PATCH_FILE,
      targetFile: FRAMELESS_WAYLAND_TARGET_FILE,
      verify: 'wayland-frameless',
    },
  ]);
  assert.equal(FRAMELESS_WAYLAND_PATCH_FILE, 'frameless-wayland.patch');
  assert.equal(FRAMELESS_WAYLAND_TARGET_FILE, 'libcef/browser/views/window_view.cc');
  const off = structuredClone(pin);
  off.custom.waylandFrameless = false;
  assert.deepEqual(selectSourcePatches(off), []);
  const absent = structuredClone(pin);
  delete absent.custom.waylandFrameless;
  assert.deepEqual(selectSourcePatches(absent), []);
  assert.deepEqual(selectSourcePatches({}), []);
  assert.deepEqual(selectSourcePatches(undefined), []);
});

test('hasWaylandFramelessFix distinguishes pinned source from fixed source', () => {
  assert.equal(hasWaylandFramelessFix(WINDOW_VIEW_PINNED), false);
  assert.equal(hasWaylandFramelessFix(WINDOW_VIEW_FIXED), true);
  assert.equal(hasWaylandFramelessFix(''), false);
  assert.equal(hasWaylandFramelessFix(undefined), false);
  // Half a fix (platform helper/check with no frameless branch) is not the fix.
  assert.equal(
    hasWaylandFramelessFix(
      'bool IsRunningOnWayland() { return ui::OzonePlatform::GetPlatformNameForTest() == "wayland"; }'
    ),
    false
  );
  // The frameless branch calling the Wayland helper counts even when the
  // helper definition itself lives elsewhere in the tree.
  assert.equal(hasWaylandFramelessFix('if (is_frameless_ && IsRunningOnWayland()) {}'), true);
  // A reworded upstream equivalent still counts.
  const reworded = [
    'bool IsWayland() { return ui::OzonePlatform::GetInstance()->GetPlatformNameForTest() == "wayland"; }',
    'if (is_frameless_ && IsWayland()) { params.remove_standard_frame = true; }',
  ].join('\n');
  assert.equal(hasWaylandFramelessFix(reworded), true);
});

test('classifySourcePatch: skip precedence, apply, drift', () => {
  // Exact upstream presence (reverse applies) skips even on pinned-looking text.
  assert.equal(
    classifySourcePatch({
      reverseApplies: true,
      forwardApplies: false,
      sourceText: WINDOW_VIEW_PINNED,
    }),
    'skipped-upstream'
  );
  // Equivalent fix detected in source skips, and beats a forward apply.
  assert.equal(
    classifySourcePatch({
      reverseApplies: false,
      forwardApplies: true,
      sourceText: WINDOW_VIEW_FIXED,
    }),
    'skipped-upstream'
  );
  assert.equal(
    classifySourcePatch({
      reverseApplies: false,
      forwardApplies: false,
      sourceText: WINDOW_VIEW_FIXED,
    }),
    'skipped-upstream'
  );
  // Not there yet but cleanly applicable.
  assert.equal(
    classifySourcePatch({
      reverseApplies: false,
      forwardApplies: true,
      sourceText: WINDOW_VIEW_PINNED,
    }),
    'apply'
  );
  // Neither there nor applicable: drift.
  assert.equal(
    classifySourcePatch({
      reverseApplies: false,
      forwardApplies: false,
      sourceText: WINDOW_VIEW_PINNED,
    }),
    'drift'
  );
  assert.equal(classifySourcePatch(), 'drift');
});

test('frameless-wayland.patch on disk is the exact upstream patch for the pinned target', () => {
  const path = sourcePatchFilePath(FRAMELESS_WAYLAND_PATCH_FILE);
  assert.ok(existsSync(path), path);
  const text = readFileSync(path, 'utf8');
  // sha256 of the byte-exact PR 4274 patch this pipeline ships.
  assert.equal(
    sha256Hex(Buffer.from(text)),
    '7d6ed5c141af2bef24699b24db11a5993dc0dd834ff5e7d184d06e54ea53b78f'
  );
  assert.equal(
    sha256Hex(readFileSync(path)),
    '7d6ed5c141af2bef24699b24db11a5993dc0dd834ff5e7d184d06e54ea53b78f'
  );
  assert.ok(text.includes('--- a/libcef/browser/views/window_view.cc'));
  assert.ok(text.includes('+++ b/libcef/browser/views/window_view.cc'));
  assert.ok(text.includes('bool IsRunningOnWayland()'));
  assert.ok(text.includes('#elif BUILDFLAG(IS_OZONE)'));
  assert.ok(text.includes('is_frameless_ && IsRunningOnWayland()'));
});

test('source patch status file round-trips [{file, sha256, status}]', (t) => {
  const outDir = mkdtempSync(join(tmpdir(), 'mudrix-patch-status-'));
  t.after(() => rmSync(outDir, { recursive: true }));
  assert.deepEqual(readSourcePatchStatus(outDir), []);
  const entry = {
    file: FRAMELESS_WAYLAND_PATCH_FILE,
    sha256: 'a'.repeat(64),
    status: 'applied',
  };
  writeSourcePatchStatus(outDir, [entry]);
  assert.ok(existsSync(join(outDir, SOURCE_PATCH_STATUS_FILE)));
  assert.deepEqual(readSourcePatchStatus(outDir), [entry]);
  assert.deepEqual(JSON.parse(readFileSync(join(outDir, SOURCE_PATCH_STATUS_FILE), 'utf8')), {
    sourcePatches: [entry],
  });
});

function gitOrSkip(t, cwd) {
  const probe = spawnSync('git', ['--version'], { encoding: 'utf8' });
  if (probe.status !== 0) {
    t.skip?.('git unavailable');
    return false;
  }
  const run = (...args) => {
    const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
    assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
    return r;
  };
  return run;
}

// Minimal window_view.cc carrying exactly the patch context (both hunks).
const WINDOW_VIEW_FIXTURE = `
namespace {

// Specialize ClientView to handle Widget-related events.
class ClientViewEx : public views::ClientView {
  METADATA_HEADER(ClientViewEx, views::ClientView)

void f() {
#if BUILDFLAG(IS_WIN)
  if (is_frameless_) {
    // Don't show the native window caption. Setting this value on Linux will
    // result in window resize artifacts.
    params.remove_standard_frame = true;
  }
#endif

  widget->Init(std::move(params));
}
`;

function fakeFetchedTree(t, { mutate } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'mudrix-patch-tree-'));
  t.after(() => rmSync(root, { recursive: true }));
  const cefDir = join(root, 'chromium', 'src', 'cef');
  const target = join(cefDir, FRAMELESS_WAYLAND_TARGET_FILE);
  mkdirSync(join(target, '..'), { recursive: true });
  writeFileSync(target, mutate ? mutate(WINDOW_VIEW_FIXTURE) : WINDOW_VIEW_FIXTURE);
  const outDir = join(root, 'out');
  mkdirSync(outDir);
  const run = gitOrSkip(t, cefDir);
  if (!run) return null;
  run('init', '-q');
  run('-c', 'user.email=test@example.invalid', '-c', 'user.name=test', 'add', '.');
  run(
    '-c',
    'user.email=test@example.invalid',
    '-c',
    'user.name=test',
    'commit',
    '-qm',
    'pinned fixture'
  );
  return { root, cefDir, target, outDir };
}

test('applySourcePatches applies, verifies, records status, then auto-skips on rerun', (t) => {
  const tree = fakeFetchedTree(t);
  if (!tree) return;
  const sha256 = sha256Hex(readFileSync(sourcePatchFilePath(FRAMELESS_WAYLAND_PATCH_FILE)));
  const first = applySourcePatches({ downloadDir: tree.root, outDir: tree.outDir, pin });
  assert.deepEqual(first, [{ file: FRAMELESS_WAYLAND_PATCH_FILE, sha256, status: 'applied' }]);
  const patched = readFileSync(tree.target, 'utf8');
  assert.equal(hasWaylandFramelessFix(patched), true);
  assert.deepEqual(readSourcePatchStatus(tree.outDir), first);
  // Rerun against the already-fixed tree: reverse apply detects upstream
  // presence and the patch is skipped without changing a byte.
  const second = applySourcePatches({ downloadDir: tree.root, outDir: tree.outDir, pin });
  assert.deepEqual(second, [
    { file: FRAMELESS_WAYLAND_PATCH_FILE, sha256, status: 'skipped-upstream' },
  ]);
  assert.equal(readFileSync(tree.target, 'utf8'), patched);
});

test('applySourcePatches fails clearly on drift (neither fixed nor applicable)', (t) => {
  const tree = fakeFetchedTree(t, {
    mutate: (text) => text.replace('widget->Init(std::move(params));', 'widget->Init(other);'),
  });
  if (!tree) return;
  const before = readFileSync(tree.target, 'utf8');
  assert.throws(
    () => applySourcePatches({ downloadDir: tree.root, outDir: tree.outDir, pin }),
    /source patch drift: frameless-wayland\.patch does not apply cleanly/
  );
  assert.equal(readFileSync(tree.target, 'utf8'), before);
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
