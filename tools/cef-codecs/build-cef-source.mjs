#!/usr/bin/env node
// Manual-only CEF source-build preparation for the #434 codec candidate.
// Dry-run by default: prints the exact pinned upstream invocation and runs
// preflights (disk/RAM/tools). --execute actually runs it in three ordered
// phases: fetch pinned sources (automate-git.py, no build/distrib), apply
// local source patches to the fetched chromium/src/cef copy (git apply,
// auto-skip when upstream already carries the equivalent fix), then build
// (automate-git.py, no update). This script never uploads or publishes
// anything; its only outputs are files under --out-dir on this machine
// (distribution layout, hashes, args.gn record, patch status). Building
// or distributing a codec-enabled CEF still needs the gates in
// docs/CEF_CODECS.md (licence review before distributing, acceptance test).
//
// Pinned inputs come from apps/desktop/cef-distribution.json (custom.sourceBuild
// + custom.gnDefines) — the CEF commit/branch is the exact 158.0.7+g8900448
// build's revision on CEF branch 8127, whose CHROMIUM_BUILD_COMPATIBILITY.txt
// pins Chromium refs/tags/158.0.8127.108 (automate-git.py's default; we never
// pass --chromium-checkout/--url overrides). Trusted sources only: CEF and
// depot_tools/Chromium from their official git URLs, as automate-git.py itself
// fetches them. This script installs no software; missing host tools fail the
// preflight (OS build deps are the host owner's manual prep, per CEF docs).
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  createReadStream,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statfsSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { computeManifest, loadPin } from '../../apps/desktop/scripts/cef-distribution.mjs';

export const DISK_FLOOR_BYTES = 100_000_000_000; // Chromium building guidance: >=100GB free
export const CEF_RECOMMENDED_DISK_BYTES = 200_000_000_000; // CEF Automated Build Setup (full official configs)

// Official CEF Automated Build Setup Linux GN bases (chromiumembedded.github.io/cef/automated_build_setup),
// into which the pin's gnDefines are merged (pin wins per-key).
export const OFFICIAL_GN_BASE = {
  linux64: ['is_official_build=true', 'use_sysroot=true', 'symbol_level=1', 'is_cfi=false'],
  linuxarm64: [
    'is_official_build=true',
    'use_sysroot=true',
    'symbol_level=1',
    'is_cfi=false',
    'use_thin_lto=false',
    'chrome_pgo_phase=0',
  ],
};

export function composeGnDefines(arch, pin) {
  const merged = new Map();
  for (const define of [...(OFFICIAL_GN_BASE[arch] ?? []), ...pin.custom.gnDefines]) {
    merged.set(define.split('=')[0], define);
  }
  const gnDefines = merged.get('proprietary_codecs');
  const branding = merged.get('ffmpeg_branding');
  if (gnDefines !== 'proprietary_codecs=true' || branding !== 'ffmpeg_branding=Chrome') {
    throw new Error(
      `refusing to build: composed GN_DEFINES lacks the codec flags (proprietary_codecs=${gnDefines}, ffmpeg_branding=${branding})`
    );
  }
  return [...merged.values()];
}

// --- Source patches applied between the fetch and build phases -------------
//
// Local patches in ./patches/ are applied with `git apply` to the fetched
// CEF copy at <downloadDir>/chromium/src/cef (never to the pristine
// <downloadDir>/cef checkout automate-git.py manages, and never via any
// network fetch). Selection is gated by the pin: a patch runs only when its
// capability flag in cef-distribution.json is true, so an upstream pin bump
// can drop/keep patches by pin data alone.
export const FRAMELESS_WAYLAND_PATCH_FILE = 'frameless-wayland.patch';
export const FRAMELESS_WAYLAND_TARGET_FILE = 'libcef/browser/views/window_view.cc';
export const SOURCE_PATCH_STATUS_FILE = 'cef-source-patches.json';
export const SOURCE_PATCH_STATUS_APPLIED = 'applied';
export const SOURCE_PATCH_STATUS_SKIPPED_UPSTREAM = 'skipped-upstream';

const PATCHES_DIR = join(dirname(fileURLToPath(import.meta.url)), 'patches');

export function sourcePatchFilePath(file) {
  return join(PATCHES_DIR, file);
}

// The CEF copy inside the Chromium checkout: the tree automate-git.py copies
// from <downloadDir>/cef and the tree the build actually compiles.
export function cefSourceDir(downloadDir) {
  return join(downloadDir, 'chromium', 'src', 'cef');
}

export function sha256Hex(value) {
  return createHash('sha256').update(value).digest('hex');
}

// Pure patch selection from pin data. `custom.waylandFrameless: true` is the
// capability flag for the frameless-Wayland patch (upstream CEF PR 4274
// against the pinned 89004482 window_view.cc; the ozone_platform.h header it
// relies on is already included there under IS_OZONE). Any other value
// (absent/false) selects no patches.
export function selectSourcePatches(pin) {
  if (pin?.custom?.waylandFrameless !== true) return [];
  return [
    {
      file: FRAMELESS_WAYLAND_PATCH_FILE,
      targetFile: FRAMELESS_WAYLAND_TARGET_FILE,
      verify: 'wayland-frameless',
    },
  ];
}

// Does this window_view.cc source already carry the frameless-Wayland fix?
// True only when BOTH halves are present: a Wayland platform check tied to
// Ozone, and a frameless branch conditioned on that check. The pinned
// (unpatched) source has neither the helper nor the `"wayland"` platform
// comparison, so this cannot false-positive on it; an upstream rewording of
// the same fix still matches. Pure string logic, no I/O.
export function hasWaylandFramelessFix(sourceText = '') {
  const waylandPlatformCheck =
    /IsRunningOnWayland\s*\(/.test(sourceText) ||
    /OzonePlatform[\s\S]{0,240}["']wayland["']/.test(sourceText) ||
    /GetPlatformName\w*\s*\(\s*\)\s*==\s*["']wayland["']/.test(sourceText);
  const framelessWaylandBranch =
    /is_frameless_\s*&&\s*[A-Za-z_]\w*[Ww]ayland\w*\s*\(/.test(sourceText) ||
    /[A-Za-z_]\w*[Ww]ayland\w*\s*\(\s*\)\s*&&\s*is_frameless_/.test(sourceText) ||
    /is_frameless_\s*&&[\s\S]{0,160}["']wayland["']/.test(sourceText);
  return waylandPlatformCheck && framelessWaylandBranch;
}

// Pure classification of a patch against the fetched source:
// - 'skipped-upstream': the fix is already there — either the patch reverse-
//   applies exactly, or the source carries the equivalent Wayland frameless
//   branch. Skip takes precedence over a forward apply.
// - 'apply': not present yet, and the patch forward-applies cleanly.
// - 'drift': neither present nor applicable — the caller must fail clearly
//   instead of building against drifted pinned source.
export function classifySourcePatch({
  forwardApplies = false,
  reverseApplies = false,
  sourceText = '',
} = {}) {
  if (reverseApplies || hasWaylandFramelessFix(sourceText)) return 'skipped-upstream';
  if (forwardApplies) return 'apply';
  return 'drift';
}

// The exact automate-git.py argv (official Linux config shape, verified
// against the pinned commit's tools/automate/automate-git.py), split into the
// two invocations the patch step sits between. Deviations from the full
// official config, all deliberate and documented in docs/CEF_CODECS.md:
// --minimal-distrib-only + --no-debug-build (release minimal is the only
// layout cef-dll-sys consumes), pinned --checkout, and symbol_level=0 via
// the pin. No --url/--chromium-url/--depot-tools-archive: CEF, Chromium
// (compat-file tag) and depot_tools come from official URLs.
//
// Phase 1 (fetch) runs on the fresh download dir this script creates and
// enforces, so no clean-checkout pass is needed: it checks out depot_tools,
// Chromium at the compat tag and CEF at the pinned commit, and copies CEF
// into chromium/src/cef — then stops (--no-build/--no-distrib) so the patch
// step below edits that copy before anything compiles it. The arch flag and
// pgo-profiles flag ride along here too: they shape the gclient config/hooks
// the fetch creates. Phase 2 (build) repeats the pinned config with
// --no-update (the fetched trees, patches included, are left untouched) plus
// --force-build/--force-distrib so the patched sources actually rebuild and
// re-distribute; automate-git.py also forces a distribution whenever it
// builds, so the explicit distrib flag is belt-and-braces, never harmful.
function pinnedAutomateBase({ arch, downloadDir, pin }) {
  const sb = pin.custom.sourceBuild;
  const args = [
    `--download-dir=${downloadDir}`,
    `--branch=${sb.branch}`,
    `--checkout=${sb.commit}`,
    '--no-chromium-history',
    arch === 'linux64' ? '--x64-build' : '--arm64-build',
  ];
  if (arch === 'linux64') args.push('--with-pgo-profiles'); // official linux64 config
  return args;
}

export function fetchAutomateArgs({ arch, downloadDir, pin }) {
  return [...pinnedAutomateBase({ arch, downloadDir, pin }), '--no-build', '--no-distrib'];
}

export function buildAutomateArgs({ arch, downloadDir, pin }) {
  return [
    ...pinnedAutomateBase({ arch, downloadDir, pin }),
    '--no-update',
    '--force-build',
    '--force-distrib',
    '--minimal-distrib-only',
    '--no-debug-build',
    '--build-target=cefsimple',
  ];
}

// Back-compat alias: the single-invocation argv of the old one-shot flow is
// gone; this now names the build-phase argv (phase 2 above).
export function automateArgs({ arch, downloadDir, pin }) {
  return buildAutomateArgs({ arch, downloadDir, pin });
}

export function buildEnv(arch, pin, baseEnv = process.env) {
  const env = {
    ...baseEnv,
    GN_DEFINES: composeGnDefines(arch, pin).join(' '),
    CEF_ARCHIVE_FORMAT: 'tar.bz2',
  };
  if (arch === 'linuxarm64') env.CEF_INSTALL_SYSROOT = 'arm64';
  return env;
}

// Ordered steps for --execute (also printed by --dry-run). Pure: no I/O.
// Order is the contract: extract automate-git.py, fetch pinned sources
// (no build/distrib), apply selected source patches to chromium/src/cef,
// build+distribute the patched tree (no update), then record. The patch
// step appears only when selectSourcePatches(pin) is non-empty; its
// executor is applySourcePatches (per-patch checks, see there), of which
// this git-apply argv is the dry-run representation.
export function buildSteps({ arch, downloadDir, outDir, pin, patches }) {
  const sb = pin.custom.sourceBuild;
  const selected = patches ?? selectSourcePatches(pin);
  const env = buildEnv(arch, pin, {});
  const previewEnv = { GN_DEFINES: env.GN_DEFINES, CEF_ARCHIVE_FORMAT: env.CEF_ARCHIVE_FORMAT };
  if (env.CEF_INSTALL_SYSROOT) previewEnv.CEF_INSTALL_SYSROOT = env.CEF_INSTALL_SYSROOT;
  const steps = [
    {
      label: 'fetch pinned automate-git.py from the pinned CEF commit (git, official CEF repo)',
      cmd: 'git',
      args: [
        'clone',
        '--quiet',
        '--filter=blob:none',
        '--no-checkout',
        sb.repo,
        join(outDir, 'cef-meta'),
      ],
    },
    {
      label: `verify + extract ${sb.automateScript} at ${sb.commit}`,
      cmd: 'git',
      args: ['-C', join(outDir, 'cef-meta'), 'show', `${sb.commit}:${sb.automateScript}`],
      stdoutTo: join(outDir, 'automate-git.py'),
    },
    {
      label:
        'automate-git.py fetch: depot_tools + Chromium (compat tag) + CEF (pinned checkout) into chromium/src/cef; --no-build --no-distrib on fresh dirs',
      cmd: 'python3',
      args: [join(outDir, 'automate-git.py'), ...fetchAutomateArgs({ arch, downloadDir, pin })],
      env: previewEnv,
    },
  ];
  if (selected.length > 0) {
    steps.push({
      kind: 'source-patches',
      label:
        `apply source patch(es) ${selected.map((p) => p.file).join(', ')} to ${cefSourceDir(downloadDir)} ` +
        'with git apply (auto-skip when upstream already carries the equivalent fix; forward-check otherwise; drift fails)',
      cmd: 'git',
      args: [
        '-C',
        cefSourceDir(downloadDir),
        'apply',
        ...selected.map((p) => sourcePatchFilePath(p.file)),
      ],
      sourcePatches: selected.map((p) => p.file),
    });
  }
  steps.push(
    {
      label:
        'automate-git.py build: patched tree, --no-update --force-build --force-distrib, release minimal distribution',
      cmd: 'python3',
      args: [join(outDir, 'automate-git.py'), ...buildAutomateArgs({ arch, downloadDir, pin })],
      env: previewEnv,
    },
    {
      kind: 'record',
      label:
        'record: layout merge + args.gn values + hashes + sourcePatches into cef-source-build-record.json (local only, no upload)',
      cmd: 'node',
      args: ['(this script, post-build record step)'],
    }
  );
  return steps;
}

export function checkDisk(freeBytes, { minFreeBytes }) {
  if (!Number.isFinite(minFreeBytes) || minFreeBytes < DISK_FLOOR_BYTES) {
    throw new Error(`min free disk ${minFreeBytes} is below the ${DISK_FLOOR_BYTES}-byte floor`);
  }
  return {
    ok: freeBytes >= minFreeBytes,
    freeBytes,
    minFreeBytes,
    marginBytes: freeBytes - minFreeBytes,
    cefRecommendedBytes: CEF_RECOMMENDED_DISK_BYTES,
  };
}

export function checkRam(totalBytes, { minRamBytes }) {
  return { ok: totalBytes >= minRamBytes, totalBytes, minRamBytes };
}

// Extract the actual GN values automate recorded in args.gn (post-build
// evidence, never invented pre-build). Keys we gate on are reported verbatim.
export function parseArgsGn(text) {
  const wanted = [
    'is_official_build',
    'proprietary_codecs',
    'ffmpeg_branding',
    'symbol_level',
    'use_sysroot',
  ];
  const found = {};
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*([A-Za-z_][\w]*)\s*=\s*(.+?)\s*(?:#.*)?$/);
    if (m && wanted.includes(m[1])) found[m[1]] = m[2];
  }
  return found;
}

// Match download-cef: both Release and Resources are promoted to the root.
export function mergeLayout(distribDir, layoutDir) {
  mkdirSync(layoutDir);
  for (const dir of [distribDir, join(distribDir, 'Release'), join(distribDir, 'Resources')]) {
    for (const name of readdirSync(dir)) {
      if (dir === distribDir && (name === 'Release' || name === 'Resources')) continue;
      cpSync(join(dir, name), join(layoutDir, name), {
        recursive: true,
        force: false,
        errorOnExist: true,
      });
    }
  }
  return layoutDir;
}

function freeDiskBytes(dir) {
  try {
    const s = statfsSync(dir);
    return s.bavail * s.bsize;
  } catch {
    const out = spawnSync('df', ['-PB1', dir], { encoding: 'utf8' }).stdout ?? '';
    const fields = out.trim().split('\n').pop()?.split(/\s+/);
    return fields ? Number(fields[3]) : NaN;
  }
}

function totalRamBytes() {
  try {
    const m = readFileSync('/proc/meminfo', 'utf8').match(/^MemTotal:\s+(\d+)\s+kB/m);
    return m ? Number(m[1]) * 1024 : NaN;
  } catch {
    return NaN;
  }
}

function toolVersion(cmd) {
  const r = spawnSync(cmd, ['--version'], { encoding: 'utf8' });
  return !r.error && r.status === 0 ? (r.stdout || r.stderr).split('\n')[0].trim() : null;
}

// git/python3 must be on the host PATH to start automate. Report other
// toolchain probes for diagnosis: Chromium can provision GN/Ninja/Clang,
// but the host owner still needs to install OS build dependencies.
export const REQUIRED_HOST_TOOLS = ['git', 'python3'];
export const BUNDLED_TOOLS = ['gn', 'ninja', 'clang'];

export function assessTools(versions) {
  const missingRequired = REQUIRED_HOST_TOOLS.filter((name) => !versions[name]);
  const missingBundled = BUNDLED_TOOLS.filter((name) => !versions[name]);
  return {
    ok: missingRequired.length === 0,
    missingRequired,
    missingBundledOnHost: missingBundled,
    bundledNote:
      missingBundled.length === 0
        ? null
        : `${missingBundled.join(', ')} absent from host PATH: expected on minimal hosts; depot_tools/gclient sync provisions Chromium's bundled copies during the build`,
    hostBuildDependenciesNote: versions['pkg-config']
      ? null
      : 'pkg-config is not on PATH; check host build prerequisites before executing',
  };
}

export function preflight({ arch, downloadDir, outDir, pin, minFreeBytes }) {
  const sb = pin.custom.sourceBuild;
  const problems = [];
  const disk = checkDisk(freeDiskBytes(resolve(downloadDir, '..')), {
    minFreeBytes: minFreeBytes ?? sb.minFreeDiskBytes,
  });
  if (!disk.ok) problems.push(`free disk ${disk.freeBytes}B < required ${disk.minFreeBytes}B`);
  const outputFreeBytes = freeDiskBytes(resolve(outDir, '..'));
  if (!(outputFreeBytes >= 5e9))
    problems.push(`output filesystem free disk ${outputFreeBytes}B < required 5000000000B`);
  const ramBytes = totalRamBytes();
  const ram = checkRam(ramBytes, { minRamBytes: sb.minRamBytes });
  if (!ram.ok)
    problems.push(`RAM ${ram.totalBytes}B < required ${ram.minRamBytes}B (CEF Linux config: 16GB)`);
  const tools = {
    git: toolVersion('git'),
    python3: toolVersion('python3'),
    gn: toolVersion('gn'),
    ninja: toolVersion('ninja'),
    clang: toolVersion('clang'),
    'pkg-config': toolVersion('pkg-config'),
  };
  const toolAssessment = assessTools(tools);
  for (const name of toolAssessment.missingRequired) {
    problems.push(
      `missing tool: ${name} (install nothing here — host prep is manual, see docs/CEF_CODECS.md)`
    );
  }
  return {
    ok: problems.length === 0,
    problems,
    disk,
    outputFreeBytes,
    ram,
    tools,
    toolAssessment,
    arch,
    sb,
  };
}

function runStep(step) {
  console.log(`\n$ ${step.cmd} ${(step.args ?? []).join(' ')}`);
  const r = spawnSync(step.cmd, step.args ?? [], {
    stdio: step.stdoutTo ? ['ignore', 'pipe', 'inherit'] : 'inherit',
    env: step.env ? { ...process.env, ...step.env } : process.env,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`${step.label} failed (${r.status})`);
  if (step.stdoutTo) writeFileSync(step.stdoutTo, r.stdout);
}

// --- Source-patch execution (the buildSteps 'source-patches' step) --------
// Local-only: `git apply` against the fetched tree, no network. Per patch:
// reverse-apply check + equivalent-fix detection first (auto-skip when
// upstream already has the fix), forward check only when not already there,
// drift (neither) fails loudly before any build starts. After apply/skip the
// target source is re-read and verified to actually carry the fix.
function gitApplyCheck(cefDir, patchPath, { reverse = false } = {}) {
  const r = spawnSync(
    'git',
    ['-C', cefDir, 'apply', '--check', ...(reverse ? ['--reverse'] : []), patchPath],
    { encoding: 'utf8' }
  );
  if (r.error) throw r.error;
  return { ok: r.status === 0, output: (r.stderr || r.stdout || '').trim() };
}

function gitApply(cefDir, patchPath) {
  const r = spawnSync('git', ['-C', cefDir, 'apply', patchPath], { encoding: 'utf8' });
  if (r.error) throw r.error;
  return { ok: r.status === 0, output: (r.stderr || r.stdout || '').trim() };
}

export function sourcePatchStatusPath(outDir) {
  return join(outDir, SOURCE_PATCH_STATUS_FILE);
}

export function writeSourcePatchStatus(outDir, sourcePatches) {
  mkdirSync(outDir, { recursive: true });
  const path = sourcePatchStatusPath(outDir);
  writeFileSync(path, JSON.stringify({ sourcePatches }, null, 2) + '\n');
  return path;
}

export function readSourcePatchStatus(outDir) {
  const path = sourcePatchStatusPath(outDir);
  if (!existsSync(path)) return [];
  const parsed = JSON.parse(readFileSync(path, 'utf8'));
  const list = Array.isArray(parsed) ? parsed : parsed.sourcePatches;
  if (!Array.isArray(list)) {
    throw new Error(`source patch status ${path} does not contain a sourcePatches array`);
  }
  return list;
}

// Apply (or skip) every selected patch under <downloadDir>/chromium/src/cef,
// write the status file under outDir, and return [{file, sha256, status}]
// for the build record. `patches`/`patchesDir` are injectable for tests.
export function applySourcePatches({ downloadDir, outDir, pin, patches, patchesDir } = {}) {
  const selected = patches ?? selectSourcePatches(pin);
  if (selected.length === 0) {
    writeSourcePatchStatus(outDir, []);
    return [];
  }
  const cefDir = cefSourceDir(downloadDir);
  if (!existsSync(cefDir)) {
    throw new Error(
      `fetched CEF source not found at ${cefDir}; run the fetch step (--no-build --no-distrib) first`
    );
  }
  const sourcePatches = [];
  for (const patch of selected) {
    const patchPath = patchesDir ? join(patchesDir, patch.file) : sourcePatchFilePath(patch.file);
    if (!existsSync(patchPath)) throw new Error(`source patch not found: ${patchPath}`);
    const sha256 = sha256Hex(readFileSync(patchPath));
    const targetPath = join(cefDir, patch.targetFile);
    const before = existsSync(targetPath) ? readFileSync(targetPath, 'utf8') : '';
    const reverse = gitApplyCheck(cefDir, patchPath, { reverse: true });

    let classification;
    if (reverse.ok || (patch.verify === 'wayland-frameless' && hasWaylandFramelessFix(before))) {
      // Upstream already carries the equivalent fix: skip without touching
      // the tree (and without needing a forward check).
      classification = classifySourcePatch({
        reverseApplies: reverse.ok,
        sourceText: before,
      });
    } else {
      const forward = gitApplyCheck(cefDir, patchPath);
      classification = classifySourcePatch({
        forwardApplies: forward.ok,
        reverseApplies: false,
        sourceText: before,
      });
      if (classification === 'drift') {
        throw new Error(
          `source patch drift: ${patch.file} does not apply cleanly to ${targetPath} ` +
            `and no equivalent upstream fix was detected (reverse apply failed: ${reverse.output || 'patch does not apply'}; ` +
            `forward check failed: ${forward.output || 'patch does not apply'}). ` +
            'Refusing to build against drifted pinned source; update the patch or the pin deliberately.'
        );
      }
      const applied = gitApply(cefDir, patchPath);
      if (!applied.ok) {
        throw new Error(`git apply ${patchPath} failed in ${cefDir}: ${applied.output}`);
      }
    }
    const status =
      classification === 'skipped-upstream'
        ? SOURCE_PATCH_STATUS_SKIPPED_UPSTREAM
        : SOURCE_PATCH_STATUS_APPLIED;

    // Verify the post-patch source really carries the fix, whichever path
    // got us here. A status that cannot be re-detected in the tree fails.
    const after = existsSync(targetPath) ? readFileSync(targetPath, 'utf8') : '';
    if (patch.verify === 'wayland-frameless' && !hasWaylandFramelessFix(after)) {
      throw new Error(
        `verifying source patch ${patch.file}: Wayland frameless fix not present in ${targetPath} ` +
          `after ${status}; refusing to build`
      );
    }
    if (
      status === SOURCE_PATCH_STATUS_APPLIED &&
      !gitApplyCheck(cefDir, patchPath, { reverse: true }).ok
    ) {
      throw new Error(
        `verifying source patch ${patch.file}: reverse apply no longer succeeds in ${cefDir} after apply; refusing to build`
      );
    }
    sourcePatches.push({ file: patch.file, sha256, status });
    console.log(`source patch ${patch.file}: ${status} (sha256 ${sha256}) in ${cefDir}`);
  }
  writeSourcePatchStatus(outDir, sourcePatches);
  return sourcePatches;
}

export function findMinimalDistribution(distribRoot, arch, version) {
  const name = `cef_binary_${version}_${arch}_minimal`;
  const directory = join(distribRoot, name);
  const archive = `${directory}.tar.bz2`;
  if (
    !lstatSync(directory, { throwIfNoEntry: false })?.isDirectory() ||
    !lstatSync(archive, { throwIfNoEntry: false })?.isFile()
  ) {
    throw new Error(`expected ${directory} and its .tar.bz2 archive`);
  }
  return { name, directory, archive };
}

async function hashArchive(path) {
  const sha1 = createHash('sha1'); // Archive metadata only, not the trust anchor.
  const sha256 = createHash('sha256');
  for await (const chunk of createReadStream(path)) {
    sha1.update(chunk);
    sha256.update(chunk);
  }
  return { sha1: sha1.digest('hex'), sha256Provenance: sha256.digest('hex') };
}

function gitRevision(dir, rev = 'HEAD') {
  const result = spawnSync('git', ['-C', dir, 'rev-parse', '--verify', `${rev}^{commit}`], {
    encoding: 'utf8',
  });
  if (result.status !== 0)
    throw new Error(`cannot resolve ${rev} in ${dir}: ${result.stderr || result.error}`);
  return result.stdout.trim();
}

// Post-build local record. Writes only under outDir. `sourcePatches`
// ([{file, sha256, status}]) comes from the patch step; when omitted it is
// read back from the status file the patch step wrote under outDir, so the
// record stays complete even if the two steps ran in separate processes.
// Note the CEF revision is read from the pristine <downloadDir>/cef
// checkout: patches were applied to the chromium/src/cef copy the build
// compiled, which does not move that revision.
export async function writeRecord({ arch, downloadDir, outDir, pin, sourcePatches }) {
  const { commit, chromiumCheckout, chromiumCommit } = pin.custom.sourceBuild;
  const patchesForRecord = sourcePatches ?? readSourcePatchStatus(outDir);
  const cefCommitActual = gitRevision(join(downloadDir, 'cef'));
  const chromiumRoot = join(downloadDir, 'chromium/src');
  const chromiumCommitActual = gitRevision(chromiumRoot);
  if (cefCommitActual !== commit || chromiumCommitActual !== chromiumCommit) {
    throw new Error('source checkouts do not match the pinned CEF/Chromium revisions');
  }
  const distribRoot = join(downloadDir, 'chromium/src/cef/binary_distrib');
  const dist = findMinimalDistribution(distribRoot, arch, pin.cefBinaryVersion);
  const buildDirName = arch === 'linux64' ? 'Release_GN_x64' : 'Release_GN_arm64';
  const argsGnPath = join(downloadDir, `chromium/src/out/${buildDirName}/args.gn`);
  const argsGn = parseArgsGn(readFileSync(argsGnPath, 'utf8'));
  if (argsGn.proprietary_codecs !== 'true' || argsGn.ffmpeg_branding !== '"Chrome"') {
    throw new Error(`args.gn does not carry the codec flags: ${JSON.stringify(argsGn)}`);
  }
  const layoutDir = mergeLayout(dist.directory, join(outDir, 'layout'));
  const archive = { name: `${dist.name}.tar.bz2`, ...(await hashArchive(dist.archive)) };
  const stagedFilesSha256 = computeManifest(layoutDir);
  writeFileSync(
    join(layoutDir, 'archive.json'),
    JSON.stringify({ type: 'minimal', name: archive.name, sha1: archive.sha1 }) + '\n',
    { flag: 'wx' }
  );
  const record = {
    cefCommit: cefCommitActual,
    chromiumCheckout,
    chromiumCommit: chromiumCommitActual,
    depotToolsCommit: gitRevision(join(downloadDir, 'depot_tools')),
    arch,
    gnDefinesComposed: composeGnDefines(arch, pin),
    argsGnActual: argsGn,
    argsGnPath,
    sourcePatches: patchesForRecord,
    distributionDir: dist.directory,
    layoutDir,
    archive,
    stagedFilesSha256,
    note: 'Local build record only. Nothing uploaded. Review licence/distribution gates in docs/CEF_CODECS.md before any use beyond local QA.',
  };
  writeFileSync(
    join(outDir, 'cef-source-build-record.json'),
    JSON.stringify(record, null, 2) + '\n'
  );
  return record;
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  const argv = process.argv.slice(2);
  const valueOf = (flag) => {
    const i = argv.indexOf(flag);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  if (argv.some((a) => a.startsWith('--upload') || a.startsWith('--publish'))) {
    throw new Error('refusing: this script never uploads or publishes codec-enabled binaries');
  }
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const pin = loadPin(join(root, 'apps/desktop/cef-distribution.json'));
  const arch = valueOf('--arch') ?? 'linux64';
  if (arch !== 'linux64' && arch !== 'linuxarm64')
    throw new Error(`--arch must be linux64 or linuxarm64, got ${arch}`);
  const downloadDir = resolve(valueOf('--download-dir') ?? join(tmpdir(), 'mudrix-cef-download'));
  const outDir = resolve(valueOf('--out-dir') ?? join(tmpdir(), 'mudrix-cef-source-out'));
  const execute = argv.includes('--execute');
  const minFreeBytes = valueOf('--min-free-gb')
    ? Number(valueOf('--min-free-gb')) * 1e9
    : undefined;

  if (
    execute &&
    minFreeBytes !== undefined &&
    minFreeBytes < pin.custom.sourceBuild.minFreeDiskBytes
  ) {
    throw new Error('execute requires at least the pinned free disk threshold');
  }
  const pf = preflight({ arch, downloadDir, outDir, pin, minFreeBytes });
  console.log(JSON.stringify({ preflight: pf }, null, 2));
  console.log(
    `\nCEF ${pin.custom.sourceBuild.commit} (branch ${pin.custom.sourceBuild.branch}), Chromium ${pin.custom.sourceBuild.chromiumCheckout}`
  );
  console.log(`GN_DEFINES=${buildEnv(arch, pin, {}).GN_DEFINES}`);
  console.log(
    `CEF_ARCHIVE_FORMAT=tar.bz2${arch === 'linuxarm64' ? ' CEF_INSTALL_SYSROOT=arm64' : ''}`
  );
  for (const step of buildSteps({ arch, downloadDir, outDir, pin })) {
    console.log(
      `\n[step] ${step.label}\n$ ${step.cmd} ${(step.args ?? []).join(' ')}${step.env ? `\n  env: ${JSON.stringify(step.env)}` : ''}`
    );
  }
  if (!pf.ok) {
    console.error(`\npreflight FAILED:\n${pf.problems.map((p) => ` - ${p}`).join('\n')}`);
    process.exit(2);
  }
  if (!execute) {
    console.log(
      '\nDry run only. Re-run with --execute on an approved build host to build. Nothing was downloaded or built.'
    );
    process.exit(0);
  }
  for (const dir of [downloadDir, outDir]) {
    if (lstatSync(dir, { throwIfNoEntry: false }))
      throw new Error(`${dir} already exists; use a fresh path`);
  }
  if (
    downloadDir === outDir ||
    downloadDir.startsWith(`${outDir}/`) ||
    outDir.startsWith(`${downloadDir}/`)
  ) {
    throw new Error('download and output paths must be separate directories');
  }
  mkdirSync(outDir);
  mkdirSync(downloadDir);
  // Ordered execution: fetch sources, patch chromium/src/cef, build the
  // patched tree, then record. The record step is writeRecord below, not a
  // spawnable command.
  let sourcePatches;
  for (const step of buildSteps({ arch, downloadDir, outDir, pin })) {
    if (step.kind === 'record') continue;
    if (step.kind === 'source-patches') {
      sourcePatches = applySourcePatches({ downloadDir, outDir, pin });
      console.log(`Source patch status written (local only): ${sourcePatchStatusPath(outDir)}`);
      continue;
    }
    runStep(step);
  }
  const record = await writeRecord({ arch, downloadDir, outDir, pin, sourcePatches });
  console.log(`\nRecord written (local only): ${join(outDir, 'cef-source-build-record.json')}`);
  console.log(
    JSON.stringify(
      {
        argsGnActual: record.argsGnActual,
        archive: record.archive,
        layoutDir: record.layoutDir,
        sourcePatches: record.sourcePatches,
      },
      null,
      2
    )
  );
}
