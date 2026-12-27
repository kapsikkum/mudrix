#!/usr/bin/env node
// Manual-only CEF source-build preparation for the #434 codec candidate.
// Dry-run by default: prints the exact pinned upstream invocation and runs
// preflights (disk/RAM/tools). --execute actually runs it. This script never
// uploads or publishes anything; its only outputs are files under --out-dir
// on this machine (distribution layout, hashes, args.gn record). Building
// or distributing a codec-enabled CEF still needs the gates in
// docs/CEF_CODECS.md (licence review before distributing, acceptance test).
//
// Pinned inputs come from apps/desktop/cef-distribution.json (custom.sourceBuild
// + custom.gnDefines) — the CEF commit/branch is the exact 152.0.6+g708dc14
// build's revision on CEF branch 7977, whose CHROMIUM_BUILD_COMPATIBILITY.txt
// pins Chromium refs/tags/152.0.7977.83 (automate-git.py's default; we never
// pass --chromium-checkout/--url overrides). Trusted sources only: CEF and
// depot_tools/Chromium from their official git URLs, as automate-git.py itself
// fetches them. This script installs no software; missing host tools fail the
// preflight (OS build deps are the host owner's manual prep, per CEF docs).
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  createReadStream,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  statfsSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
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

// The exact automate-git.py argv (official Linux config shape, verified
// against the pinned commit's tools/automate/automate-git.py). Deviations
// from the full official config, all deliberate and documented in
// docs/CEF_CODECS.md: --minimal-distrib-only + --no-debug-build (release
// minimal is the only layout cef-dll-sys consumes), pinned --checkout, and
// symbol_level=0 via the pin. No --url/--chromium-url/--depot-tools-archive:
// CEF, Chromium (compat-file tag) and depot_tools come from official URLs.
export function automateArgs({ arch, downloadDir, pin }) {
  const sb = pin.custom.sourceBuild;
  const args = [
    `--download-dir=${downloadDir}`,
    `--branch=${sb.branch}`,
    `--checkout=${sb.commit}`,
    '--minimal-distrib-only',
    '--force-clean',
    '--no-chromium-history',
    '--no-debug-build',
    '--build-target=cefsimple',
    arch === 'linux64' ? '--x64-build' : '--arm64-build',
  ];
  if (arch === 'linux64') args.push('--with-pgo-profiles'); // official linux64 config
  return args;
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
export function buildSteps({ arch, downloadDir, outDir, pin }) {
  const sb = pin.custom.sourceBuild;
  const env = buildEnv(arch, pin, {});
  const previewEnv = { GN_DEFINES: env.GN_DEFINES, CEF_ARCHIVE_FORMAT: env.CEF_ARCHIVE_FORMAT };
  if (env.CEF_INSTALL_SYSROOT) previewEnv.CEF_INSTALL_SYSROOT = env.CEF_INSTALL_SYSROOT;
  return [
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
        'automate-git.py: depot_tools + Chromium (compat tag) + CEF (pinned checkout), release minimal distribution',
      cmd: 'python3',
      args: [join(outDir, 'automate-git.py'), ...automateArgs({ arch, downloadDir, pin })],
      env: previewEnv,
    },
    {
      label:
        'record: layout merge + args.gn values + hashes into cef-source-build-record.json (local only, no upload)',
      cmd: 'node',
      args: ['(this script, post-build record step)'],
    },
  ];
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

// Post-build local record. Writes only under outDir.
export async function writeRecord({ arch, downloadDir, outDir, pin }) {
  const { commit, chromiumCheckout, chromiumCommit } = pin.custom.sourceBuild;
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
  for (const step of buildSteps({ arch, downloadDir, outDir, pin }).slice(0, 3)) runStep(step);
  const record = await writeRecord({ arch, downloadDir, outDir, pin });
  console.log(`\nRecord written (local only): ${join(outDir, 'cef-source-build-record.json')}`);
  console.log(
    JSON.stringify(
      { argsGnActual: record.argsGnActual, archive: record.archive, layoutDir: record.layoutDir },
      null,
      2
    )
  );
}
