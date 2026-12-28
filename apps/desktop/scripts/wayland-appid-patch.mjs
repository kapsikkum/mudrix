// Generates a patched tauri-runtime-cef copy at build time (no vendoring):
// cargo metadata (locked) -> git archive of the pinned rev -> git apply.
// Two temporary patches (Wayland app-id, Wayland frameless drag regions) are
// applied to the copy; each auto-skips when the pinned source already carries
// an equivalent upstream fix (marker check, then reverse-apply check) and
// fails clearly on drift. Caller cleans up via the returned cleanup().
// Linux dev/build only.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

export function linuxTargetTriple(arch = process.arch) {
  if (arch === 'x64') return 'x86_64-unknown-linux-gnu';
  if (arch === 'arm64') return 'aarch64-unknown-linux-gnu';
  throw new Error(`unsupported Linux arch "${arch}" for cargo metadata --filter-platform`);
}

export function parsePinnedRuntime(metadata) {
  const pkg = metadata?.packages?.find((p) => p.name === 'tauri-runtime-cef');
  if (!pkg || !pkg.source?.startsWith('git+') || !pkg.source.includes('#')) {
    throw new Error('cargo metadata: tauri-runtime-cef git pin not found');
  }
  return { pkg, rev: pkg.source.split('#').pop(), repoDir: dirname(pkg.manifest_path) };
}

const APP_ID_ASSIGNMENT = /properties\.wayland_app_id\s*=\s*CefString::from\(/;
const RAW_APP_ID = 'cef_string_utf8_to_utf16';

/** Whether the pinned Wayland source still needs the app-id workaround. */
export function runtimePatchAction(source) {
  if (source.includes(RAW_APP_ID)) return 'skip';
  if (APP_ID_ASSIGNMENT.test(source)) return 'apply';
  if (/properties\.wayland_app_id\s*=/.test(source)) return 'skip';
  throw new Error(
    'cannot locate wayland_app_id assignment in pinned src/wayland/window.rs; inspect the new runtime'
  );
}

/** Pinned-runtime sources the frameless patch touches. */
export const FRAMELESS_SOURCE_FILES = {
  drag: 'src/cef_impl/client/drag.rs',
  client: 'src/cef_impl/client/mod.rs',
  waylandMod: 'src/wayland/mod.rs',
  waylandWindow: 'src/wayland/window.rs',
};

/**
 * Whether the pinned source already has the frameless fix upstream: the
 * drag-region handler forwarding to `set_draggable_regions`, plus
 * bounds/`Resized` support. Partial matches still try to apply (and then
 * fail clearly on drift) rather than being mistaken for the full fix.
 * Accepts the FRAMELESS_SOURCE_FILES contents object, or one joined string.
 */
export function framelessPatchAction(sources) {
  const text = typeof sources === 'string' ? sources : Object.values(sources ?? {}).join('\n');
  const hasDragHandler =
    /draggable_regions_changed/.test(text) && /set_draggable_regions/.test(text);
  const hasBoundsSupport = /window_bounds_changed/.test(text) && /Resized/.test(text);
  if (hasDragHandler && hasBoundsSupport) return 'skip';
  return 'apply';
}

/**
 * The `MUDRIX_CEF_WAYLAND_FRAMELESS=1` value for run-tauri, or null when it
 * must not be set: only a Linux dev/build in custom distribution mode whose
 * pin marks the custom CEF as carrying the frameless fix
 * in both the source configuration and the hosted archive. Missing flags mean off.
 */
export function waylandFramelessEnvValue({
  platform = process.platform,
  command,
  distMode,
  distribution,
} = {}) {
  const eligible =
    platform === 'linux' &&
    (command === 'dev' || command === 'build') &&
    distMode === 'custom' &&
    distribution?.custom?.waylandFrameless === true &&
    distribution?.custom?.hostedArchive?.waylandFrameless === true;
  return eligible ? '1' : null;
}

export function insertPathsOverride(
  args,
  patchedDir,
  { platform = process.platform, command } = {}
) {
  const next = [...args];
  if (platform !== 'linux' || !['dev', 'build'].includes(command)) return next;
  if (next.some((a) => a.startsWith('paths='))) return next;
  const value = `paths=["${resolve(patchedDir).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"]`;
  const at = next.indexOf('--');
  return at === -1
    ? [...next, '--', '--config', value]
    : [...next.slice(0, at + 1), '--config', value, ...next.slice(at + 1)];
}

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, {
    encoding: opts.buffer ? undefined : 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    ...opts.spawnOpts,
  });
  if (r.error) throw new Error(`${cmd} ${args[0]} failed: ${r.error.message}`);
  if (r.status !== 0) {
    throw new Error(
      `${cmd} ${args.join(' ')} failed (exit ${r.status}):\n${String(r.stderr ?? '')
        .trim()
        .split('\n')
        .slice(-5)
        .join('\n')}`
    );
  }
  return r;
}

function applyCheck(patchPath, cwd, reverse = false) {
  const r = spawnSync(
    'git',
    ['apply', '--no-index', ...(reverse ? ['--reverse'] : []), '--check', resolve(patchPath)],
    { cwd, encoding: 'utf8' }
  );
  return r.status === 0;
}

/**
 * Applies one patch to the temp copy. Returns true when applied, false when
 * the patch is already present upstream (forward apply fails but reverse
 * check passes). Throws a drift error when neither works.
 */
function applyRuntimePatch(patch, cwd) {
  try {
    run('git', ['apply', '--no-index', resolve(patch.path)], { spawnOpts: { cwd } });
    return true;
  } catch (e) {
    if (applyCheck(patch.path, cwd, true)) return false;
    throw new Error(
      `${patch.label} no longer applies to the pinned runtime (forward and reverse apply both fail):\n${e.message}\n` +
        patch.driftHint
    );
  }
}

const PATCH_DEFS = {
  'wayland-appid': {
    label: 'wayland-app-id workaround',
    driftHint:
      'Check whether upstream fixed app_id; otherwise refresh apps/desktop/patches/wayland-appid.patch.',
  },
  'wayland-frameless': {
    label: 'wayland-frameless workaround',
    driftHint:
      'Check whether upstream added the drag-region handler (set_draggable_regions) and Resized/bounds support; otherwise refresh apps/desktop/patches/wayland-frameless.patch.',
  },
};

function normalizePatches({ patchPath, framelessPatchPath, patchPaths }) {
  const entries = [];
  const add = (id, path) => {
    if (!path) return;
    const def = PATCH_DEFS[id] ?? {
      label: `${basename(path)} workaround`,
      driftHint: `Refresh ${path}.`,
    };
    entries.push({ id, path: resolve(path), ...def });
  };
  if (patchPaths?.length) {
    for (const entry of patchPaths) {
      if (typeof entry === 'string') {
        add(entry.includes('frameless') ? 'wayland-frameless' : 'wayland-appid', entry);
      } else {
        const entryPath = entry.path ?? entry.patchPath;
        add(
          entry.id ?? (entryPath?.includes('frameless') ? 'wayland-frameless' : 'wayland-appid'),
          entryPath
        );
      }
    }
    return entries;
  }
  add('wayland-appid', patchPath);
  add('wayland-frameless', framelessPatchPath);
  return entries;
}

function readIfExists(path) {
  return existsSync(path) ? readFileSync(path, 'utf8') : '';
}

export function generatePatchedRuntime({
  manifestPath,
  patchPath,
  framelessPatchPath,
  patchPaths,
  triple = linuxTargetTriple(),
}) {
  const meta = run('cargo', [
    'metadata',
    '--locked',
    '--filter-platform',
    triple,
    '--format-version',
    '1',
    '--manifest-path',
    resolve(manifestPath),
  ]);
  let pinned;
  try {
    pinned = parsePinnedRuntime(JSON.parse(meta.stdout));
  } catch (e) {
    throw new Error(
      `cargo metadata: ${e.message} (a present Cargo.lock is required; it is never modified)`
    );
  }
  const patches = normalizePatches({ patchPath, framelessPatchPath, patchPaths });
  const root = mkdtempSync(join(tmpdir(), 'mudrix-runtime-patches-'));
  const dir = join(root, 'tauri-runtime-cef');
  try {
    mkdirSync(dir, { recursive: true });
    const tar = run('git', ['-C', pinned.repoDir, 'archive', pinned.rev, 'Cargo.toml', 'src'], {
      buffer: true,
    });
    run('tar', ['-x', '-C', dir], { spawnOpts: { input: tar.stdout } });
    const win = join(dir, 'src/wayland/window.rs');
    if (!existsSync(win)) {
      throw new Error('pinned runtime is missing src/wayland/window.rs; inspect the new runtime');
    }
    // Decide every patch against the pristine pinned source, before applying any.
    const winSource = readFileSync(win, 'utf8');
    const framelessSources = Object.fromEntries(
      Object.entries(FRAMELESS_SOURCE_FILES).map(([key, rel]) => [
        key,
        key === 'waylandWindow' ? winSource : readIfExists(join(dir, rel)),
      ])
    );
    const pristineSkip = new Set();
    for (const patch of patches) {
      if (patch.id === 'wayland-appid' && runtimePatchAction(winSource) === 'skip') {
        pristineSkip.add(patch.id);
      }
      if (patch.id === 'wayland-frameless' && framelessPatchAction(framelessSources) === 'skip') {
        pristineSkip.add(patch.id);
      }
    }
    const applied = [];
    const skipped = [];
    for (const patch of patches) {
      if (pristineSkip.has(patch.id)) {
        skipped.push(patch.id);
        continue;
      }
      if (applyRuntimePatch(patch, dir)) applied.push(patch.id);
      else skipped.push(patch.id);
    }
    if (applied.length === 0) {
      rmSync(root, { recursive: true, force: true });
      return { dir: null, rev: pinned.rev, upstream: true, applied, skipped, cleanup: () => {} };
    }
    return {
      dir,
      rev: pinned.rev,
      upstream: false,
      applied,
      skipped,
      cleanup: () => rmSync(root, { recursive: true, force: true }),
    };
  } catch (e) {
    rmSync(root, { recursive: true, force: true });
    throw e;
  }
}
