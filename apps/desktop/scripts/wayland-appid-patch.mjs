// Generates a patched tauri-runtime-cef copy at build time (no vendoring):
// cargo metadata (locked) -> git archive of the pinned rev -> git apply.
// Six temporary patches (Wayland app-id, Wayland frameless drag regions,
// native-Wayland drag-and-drop, CEF popup scheme registration, native-Wayland
// window-state geometry, native-Wayland window icon) are applied
// to the copy; each auto-skips when the pinned source already carries an
// equivalent upstream fix (marker check, then reverse-apply check) and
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

/** Pinned-runtime sources the native-Wayland drag-drop patch touches. */
export const DRAG_DROP_SOURCE_FILES = {
  waylandMod: 'src/wayland/mod.rs',
  waylandWebview: 'src/wayland/webview.rs',
};

/**
 * Whether the pinned source already delivers native-Wayland drag-drop
 * upstream: the script events are converted and emitted as window events,
 * and the webview build no longer forces the handler off. A partial match
 * still tries to apply (and then fails clearly on drift).
 */
export function dragDropPatchAction(sources) {
  const text = typeof sources === 'string' ? sources : Object.values(sources ?? {}).join('\n');
  const handled = /event_from_script_event/.test(text) && /WindowEvent::DragDrop/.test(text);
  const enabled = !/drag_drop_handler_enabled\s*=\s*false/.test(text);
  if (handled && enabled) return 'skip';
  return 'apply';
}

/** The one pinned-runtime source the CEF popup patch touches. */
export const POPUP_SOURCE_FILE = 'src/cef_impl/client/life_span.rs';

/**
 * Whether the pinned source already registers custom schemes for native
 * popup browsers upstream (the marker is the registration helper itself).
 */
export function popupPatchAction(source) {
  const text = typeof source === 'string' ? source : Object.values(source ?? {}).join('\n');
  return /register_popup_schemes/.test(text) ? 'skip' : 'apply';
}

/** The one pinned-runtime source the native-Wayland window-state patch touches. */
export const WINDOW_STATE_SOURCE_FILE = 'src/wayland/window.rs';

/**
 * Whether the pinned source already restores size and maximized state on
 * native Wayland upstream: `set_size` resizes the native window
 * (`set_bounds`), and the unminimize arm is guarded by the native minimized
 * state so showing a maximized window does not restore it to normal.
 * Partial matches still try to apply (and then fail clearly on drift).
 */
export function windowStatePatchAction(source) {
  const text = typeof source === 'string' ? source : Object.values(source ?? {}).join('\n');
  const resizes = /set_bounds\(Some\(&bounds\)\)/.test(text);
  const guardedUnminimize = /Unminimize => \{[^}]*is_minimized\(\) != 0/s.test(text);
  if (resizes && guardedUnminimize) return 'skip';
  return 'apply';
}

/** The one pinned-runtime source the native-Wayland window-icon patch touches. */
export const WINDOW_ICON_SOURCE_FILE = 'src/wayland/window.rs';

/**
 * Whether the pinned source already gives the native Wayland window its icon
 * upstream: the CEF window gets `set_window_icon`/`set_window_app_icon` from
 * the window attributes. Partial matches still try to apply (and then fail
 * clearly on drift).
 */
export function windowIconPatchAction(source) {
  const text = typeof source === 'string' ? source : Object.values(source ?? {}).join('\n');
  const setsIcons = /set_window_icon\(/.test(text) && /set_window_app_icon\(/.test(text);
  const usesAttrs = /window_icon/.test(text.replace(/set_window_(app_)?icon/g, ''));
  if (setsIcons && usesAttrs) return 'skip';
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
  'wayland-drag-drop': {
    label: 'wayland-drag-drop workaround',
    driftHint:
      'Check whether upstream stopped forcing drag_drop_handler_enabled off on Wayland and forwards DragDropScriptEvent as WindowEvent::DragDrop; otherwise refresh apps/desktop/patches/wayland-drag-drop.patch.',
  },
  'cef-popup-schemes': {
    label: 'cef-popup-schemes workaround',
    driftHint:
      'Check whether upstream registers custom schemes for native popup browsers (register_popup_schemes in life_span.rs); otherwise refresh apps/desktop/patches/cef-popup-schemes.patch.',
  },
  'wayland-window-state': {
    label: 'wayland-window-state workaround',
    driftHint:
      'Check whether upstream made set_size resize the native Wayland window (set_bounds) and guarded unminimize against maximized windows; otherwise refresh apps/desktop/patches/wayland-window-state.patch.',
  },
  'wayland-window-icon': {
    label: 'wayland-window-icon workaround',
    driftHint:
      'Check whether upstream passes the window icon to the native Wayland CEF window (set_window_icon / set_window_app_icon, and WindowMessage::SetIcon); otherwise refresh apps/desktop/patches/wayland-window-icon.patch.',
  },
};

function idFromPatchPath(path) {
  if (path.includes('frameless')) return 'wayland-frameless';
  if (path.includes('drag-drop')) return 'wayland-drag-drop';
  if (path.includes('popup')) return 'cef-popup-schemes';
  if (path.includes('window-state')) return 'wayland-window-state';
  if (path.includes('window-icon')) return 'wayland-window-icon';
  return 'wayland-appid';
}

function normalizePatches({
  patchPath,
  framelessPatchPath,
  dragDropPatchPath,
  popupPatchPath,
  windowStatePatchPath,
  windowIconPatchPath,
  patchPaths,
}) {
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
        add(idFromPatchPath(entry), entry);
      } else {
        const entryPath = entry.path ?? entry.patchPath;
        add(entry.id ?? idFromPatchPath(entryPath ?? ''), entryPath);
      }
    }
    return entries;
  }
  add('wayland-appid', patchPath);
  add('wayland-frameless', framelessPatchPath);
  add('wayland-drag-drop', dragDropPatchPath);
  add('cef-popup-schemes', popupPatchPath);
  add('wayland-window-state', windowStatePatchPath);
  add('wayland-window-icon', windowIconPatchPath);
  return entries;
}

function readIfExists(path) {
  return existsSync(path) ? readFileSync(path, 'utf8') : '';
}

export function generatePatchedRuntime({
  manifestPath,
  patchPath,
  framelessPatchPath,
  dragDropPatchPath,
  popupPatchPath,
  windowStatePatchPath,
  windowIconPatchPath,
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
  const patches = normalizePatches({
    patchPath,
    framelessPatchPath,
    dragDropPatchPath,
    popupPatchPath,
    windowStatePatchPath,
    windowIconPatchPath,
    patchPaths,
  });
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
    const dragDropSources = Object.fromEntries(
      Object.entries(DRAG_DROP_SOURCE_FILES).map(([key, rel]) => [
        key,
        readIfExists(join(dir, rel)),
      ])
    );
    const popupSource = readIfExists(join(dir, POPUP_SOURCE_FILE));
    const pristineSkip = new Set();
    for (const patch of patches) {
      if (patch.id === 'wayland-appid' && runtimePatchAction(winSource) === 'skip') {
        pristineSkip.add(patch.id);
      }
      if (patch.id === 'wayland-frameless' && framelessPatchAction(framelessSources) === 'skip') {
        pristineSkip.add(patch.id);
      }
      if (patch.id === 'wayland-drag-drop' && dragDropPatchAction(dragDropSources) === 'skip') {
        pristineSkip.add(patch.id);
      }
      if (patch.id === 'cef-popup-schemes' && popupPatchAction(popupSource) === 'skip') {
        pristineSkip.add(patch.id);
      }
      if (patch.id === 'wayland-window-state' && windowStatePatchAction(winSource) === 'skip') {
        pristineSkip.add(patch.id);
      }
      if (patch.id === 'wayland-window-icon' && windowIconPatchAction(winSource) === 'skip') {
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
