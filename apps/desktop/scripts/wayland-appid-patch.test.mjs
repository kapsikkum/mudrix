import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  dragDropPatchAction,
  framelessPatchAction,
  generatePatchedRuntime,
  insertPathsOverride,
  linuxTargetTriple,
  parsePinnedRuntime,
  popupPatchAction,
  runtimePatchAction,
  waylandFramelessEnvValue,
  windowIconPatchAction,
  windowStatePatchAction,
} from './wayland-appid-patch.mjs';

const scriptsDir = dirname(fileURLToPath(import.meta.url));
const patchPath = join(scriptsDir, '..', 'patches', 'wayland-appid.patch');
const framelessPatchPath = join(scriptsDir, '..', 'patches', 'wayland-frameless.patch');
const dragDropPatchPath = join(scriptsDir, '..', 'patches', 'wayland-drag-drop.patch');
const popupPatchPath = join(scriptsDir, '..', 'patches', 'cef-popup-schemes.patch');
const windowStatePatchPath = join(scriptsDir, '..', 'patches', 'wayland-window-state.patch');
const windowIconPatchPath = join(scriptsDir, '..', 'patches', 'wayland-window-icon.patch');
const DIR = '/tmp/with space/tauri-runtime-cef';

test('insertPathsOverride: after first --, app args preserved, spaces safe', () => {
  assert.deepEqual(
    insertPathsOverride(['dev', '--', 'app-arg'], DIR, { platform: 'linux', command: 'dev' }),
    ['dev', '--', '--config', `paths=["${DIR}"]`, 'app-arg']
  );
  assert.deepEqual(
    insertPathsOverride(['build', '--release'], DIR, { platform: 'linux', command: 'build' }),
    ['build', '--release', '--', '--config', `paths=["${DIR}"]`]
  );
});

test('insertPathsOverride: non-linux and bundle unchanged, idempotent', () => {
  for (const opts of [
    { platform: 'darwin', command: 'dev' },
    { platform: 'linux', command: 'bundle' },
    { platform: 'linux', command: 'info' },
  ]) {
    assert.deepEqual(insertPathsOverride(['dev', '--', 'x'], DIR, opts), ['dev', '--', 'x']);
  }
  const once = insertPathsOverride(['dev', '--'], DIR, { platform: 'linux', command: 'dev' });
  assert.deepEqual(insertPathsOverride(once, DIR, { platform: 'linux', command: 'dev' }), once);
});

test('parsePinnedRuntime: rev after #, repoDir from manifest_path', () => {
  const source =
    'git+https://github.com/kapsikkum/tauri-runtime-cef?rev=99c8a619f32091b1bcaac9ec1e2dc9a4f5011a46#99c8a619f32091b1bcaac9ec1e2dc9a4f5011a46';
  const metadata = {
    packages: [
      { name: 'other', source: 'registry+https://github.com/rust-lang/crates.io-index' },
      {
        name: 'tauri-runtime-cef',
        version: '0.1.0',
        source,
        manifest_path: '/ck/tauri-runtime-cef-abc/99c8a61/Cargo.toml',
      },
    ],
  };
  const { rev, repoDir, pkg } = parsePinnedRuntime(metadata);
  assert.equal(rev, '99c8a619f32091b1bcaac9ec1e2dc9a4f5011a46');
  assert.equal(repoDir, '/ck/tauri-runtime-cef-abc/99c8a61');
  assert.equal(pkg.version, '0.1.0');
  assert.throws(() => parsePinnedRuntime({ packages: [] }), /git pin not found/);
});

test('linuxTargetTriple', () => {
  assert.equal(linuxTargetTriple('x64'), 'x86_64-unknown-linux-gnu');
  assert.equal(linuxTargetTriple('arm64'), 'aarch64-unknown-linux-gnu');
  assert.throws(() => linuxTargetTriple('ia32'), /unsupported Linux arch/);
});

test('patch file: single window.rs hunk, SAFETY note, no eprintln', () => {
  const patch = readFileSync(patchPath, 'utf8');
  assert.match(patch, /cef_string_utf8_to_utf16/);
  assert.match(patch, /SAFETY ownership/);
  assert.ok(!patch.includes('eprintln'));
  const files = [...patch.matchAll(/^diff --git a\/(\S+) b\/(\S+)$/gm)].map((m) => m[1]);
  assert.deepEqual(files, ['src/wayland/window.rs']);
});

test('runtimePatchAction skips fixed upstream source and fails closed on unknown source', () => {
  assert.equal(
    runtimePatchAction('properties.wayland_app_id = CefString::from(self.config.app_id.as_str());'),
    'apply'
  );
  assert.equal(
    runtimePatchAction('properties.wayland_app_id = raw_upstream_string.into();'),
    'skip'
  );
  assert.equal(
    runtimePatchAction('properties.wayland_app_id = raw.into(); // cef_string_utf8_to_utf16'),
    'skip'
  );
  assert.throws(() => runtimePatchAction('fn unrelated() {}'), /cannot locate wayland_app_id/);
});

test('frameless patch file: drag-region handler and bounds support, no eprintln', () => {
  const patch = readFileSync(framelessPatchPath, 'utf8');
  assert.match(patch, /on_draggable_regions_changed/);
  assert.match(patch, /set_draggable_regions/);
  assert.match(patch, /on_window_bounds_changed/);
  assert.match(patch, /Resized/);
  assert.ok(!patch.includes('eprintln'));
});

test('framelessPatchAction skips only when handler and bounds support are both present', () => {
  const fixed =
    'fn on_draggable_regions_changed(..) { window.set_draggable_regions(regions); } ' +
    'fn on_window_bounds_changed(..) { emit(Event::Resized(size)); }';
  assert.equal(framelessPatchAction(fixed), 'skip');
  assert.equal(
    framelessPatchAction({ drag: fixed, client: '', waylandMod: '', waylandWindow: '' }),
    'skip'
  );
  // Partial upstream fixes are not the full fix: still apply (then drift-check).
  assert.equal(framelessPatchAction('window.set_draggable_regions(regions);'), 'apply');
  assert.equal(framelessPatchAction('fn on_window_bounds_changed(..) {}'), 'apply');
  assert.equal(framelessPatchAction('fn unrelated() {}'), 'apply');
});

test('drag-drop patch file: enables the handler and emits WindowEvent::DragDrop, no eprintln', () => {
  const patch = readFileSync(dragDropPatchPath, 'utf8');
  assert.match(patch, /event_from_script_event/);
  assert.match(patch, /WindowEvent::DragDrop/);
  assert.match(patch, /pending\.webview_attributes\.drag_drop_handler_enabled,/);
  // The forced-off line must be removed, never added.
  assert.ok(!/^\+.*drag_drop_handler_enabled = false/m.test(patch));
  assert.ok(!patch.includes('eprintln'));
  const files = [...patch.matchAll(/^diff --git a\/(\S+) b\/(\S+)$/gm)].map((m) => m[1]);
  assert.deepEqual(files, ['src/wayland/mod.rs', 'src/wayland/webview.rs']);
});

test('dragDropPatchAction skips only when events are handled and the handler is not forced off', () => {
  const fixed =
    'if let Some(event) = event_from_script_event(&state, event) { ' +
    'self.emit_window_event(window_id, WindowEvent::DragDrop(event)); }';
  assert.equal(dragDropPatchAction(fixed), 'skip');
  assert.equal(dragDropPatchAction({ waylandMod: fixed, waylandWebview: '' }), 'skip');
  // Pinned behaviour: script events discarded and handler forced off.
  assert.equal(
    dragDropPatchAction(
      'Message::DragDropScriptEvent { .. } => {} pending.webview_attributes.drag_drop_handler_enabled = false;'
    ),
    'apply'
  );
  // Partial upstream fixes are not the full fix: still apply (then drift-check).
  assert.equal(
    dragDropPatchAction('pending.webview_attributes.drag_drop_handler_enabled'),
    'apply'
  );
  assert.equal(dragDropPatchAction('WindowEvent::DragDrop(event);'), 'apply');
  assert.equal(dragDropPatchAction('fn unrelated() {}'), 'apply');
});

test('popup patch file: registers popup schemes and carries the registry, no eprintln', () => {
  const patch = readFileSync(popupPatchPath, 'utf8');
  assert.match(patch, /register_popup_schemes/);
  assert.match(patch, /unregister_popup_schemes/);
  assert.match(patch, /scheme_registry: request_handler::SchemeRegistry/);
  assert.match(patch, /scheme_registry\.clone\(\)/);
  assert.ok(!patch.includes('eprintln'));
  const files = [...patch.matchAll(/^diff --git a\/(\S+) b\/(\S+)$/gm)].map((m) => m[1]);
  assert.deepEqual(files, [
    'src/cef_impl/client/life_span.rs',
    'src/cef_impl/client/mod.rs',
    'src/wayland/webview.rs',
    'src/webview.rs',
  ]);
});

test('popupPatchAction skips only when popup scheme registration is present', () => {
  assert.equal(popupPatchAction('fn register_popup_schemes(&self, id: i32) {}'), 'skip');
  assert.equal(popupPatchAction({ lifeSpan: 'register_popup_schemes' }), 'skip');
  assert.equal(popupPatchAction('fn on_after_created(..) {}'), 'apply');
  assert.equal(popupPatchAction(''), 'apply');
});

test('window-state patch file: native resize and minimized-only unminimize, no eprintln', () => {
  const patch = readFileSync(windowStatePatchPath, 'utf8');
  assert.match(patch, /set_bounds\(Some\(&bounds\)\)/);
  assert.match(patch, /cef_size_from_tauri\(size, appwindow\.initial_scale_factor\)/);
  assert.match(patch, /WindowMessage::Unminimize => \{[^}]*is_minimized\(\) != 0/s);
  assert.match(patch, /was_fullscreen != fullscreen/);
  // Position stays a compositor decision: the patch must not invent coordinates.
  assert.ok(!/^\+.*set_position\(/m.test(patch));
  assert.ok(!patch.includes('eprintln'));
  const files = [...patch.matchAll(/^diff --git a\/(\S+) b\/(\S+)$/gm)].map((m) => m[1]);
  assert.deepEqual(files, ['src/wayland/window.rs']);
});

test('windowStatePatchAction skips only when resize and guarded unminimize are both present', () => {
  const fixed =
    'WindowMessage::SetSize(size) => { native.window.set_bounds(Some(&bounds)); } ' +
    'WindowMessage::Unminimize => { if native.window.is_minimized() != 0 { native.window.restore(); } }';
  assert.equal(windowStatePatchAction(fixed), 'skip');
  assert.equal(windowStatePatchAction({ waylandWindow: fixed }), 'skip');
  // Pinned behaviour: set_size/set_position no-op, unminimize unconditional.
  assert.equal(
    windowStatePatchAction(
      'WindowMessage::SetSize(_) | WindowMessage::SetPosition(_) => { log::warn!(..) } ' +
        'WindowMessage::Unminimize => { native.window.restore(); }'
    ),
    'apply'
  );
  // Partial upstream fixes are not the full fix: still apply (then drift-check).
  assert.equal(windowStatePatchAction('native.window.set_bounds(Some(&bounds));'), 'apply');
  assert.equal(
    windowStatePatchAction(
      'WindowMessage::Unminimize => { if native.window.is_minimized() != 0 { native.window.restore(); } }'
    ),
    'apply'
  );
  assert.equal(windowStatePatchAction('fn unrelated() {}'), 'apply');
});

test('window-icon patch file: icon in WindowConfig, both CEF icons, SetIcon handled, no eprintln', () => {
  const patch = readFileSync(windowIconPatchPath, 'utf8');
  assert.match(patch, /icon: attrs\.inner\.window_icon\.clone\(\)/);
  assert.match(patch, /image_create\(\)/);
  assert.match(patch, /add_bitmap\(/);
  assert.match(patch, /AlphaType::POSTMULTIPLIED/);
  assert.match(patch, /set_window_icon\(/);
  assert.match(patch, /set_window_app_icon\(/);
  assert.match(patch, /WindowMessage::SetIcon\(icon\) =>/);
  // SetIcon must leave the "ignored" arm list.
  assert.match(patch, /^-\s+\| WindowMessage::SetIcon\(_\)$/m);
  assert.ok(!patch.includes('eprintln'));
  const files = [...patch.matchAll(/^diff --git a\/(\S+) b\/(\S+)$/gm)].map((m) => m[1]);
  assert.deepEqual(files, ['src/wayland/window.rs']);
});

test('windowIconPatchAction skips only when the icon reaches both CEF icon setters', () => {
  const fixed =
    'if let Some(icon) = &self.config.window_icon { window.set_window_icon(Some(&mut image)); ' +
    'window.set_window_app_icon(Some(&mut image)); }';
  assert.equal(windowIconPatchAction(fixed), 'skip');
  assert.equal(windowIconPatchAction({ waylandWindow: fixed }), 'skip');
  // Pinned behaviour: the icon is never read and SetIcon is ignored.
  assert.equal(
    windowIconPatchAction('| WindowMessage::SetIcon(_) | WindowMessage::SetCursorIcon(_)'),
    'apply'
  );
  // Partial upstream fixes are not the full fix: still apply (then drift-check).
  assert.equal(windowIconPatchAction('window.set_window_icon(Some(&mut image));'), 'apply');
  assert.equal(windowIconPatchAction('window.set_window_app_icon(Some(&mut image));'), 'apply');
  assert.equal(windowIconPatchAction('fn unrelated() {}'), 'apply');
});

test('waylandFramelessEnvValue: only Linux dev/build, custom mode, pin flag true', () => {
  const base = {
    platform: 'linux',
    command: 'build',
    distMode: 'custom',
    distribution: {
      custom: {
        waylandFrameless: true,
        hostedArchive: { waylandFrameless: true },
      },
    },
  };
  assert.equal(waylandFramelessEnvValue(base), '1');
  assert.equal(waylandFramelessEnvValue({ ...base, command: 'dev' }), '1');
  for (const variant of [
    { ...base, platform: 'darwin' },
    { ...base, command: 'bundle' },
    { ...base, command: 'info' },
    { ...base, distMode: 'official' },
    { ...base, distMode: undefined },
    { ...base, distribution: { custom: { waylandFrameless: false } } },
    {
      ...base,
      distribution: { custom: { waylandFrameless: true, hostedArchive: {} } },
    },
    {
      ...base,
      distribution: {
        custom: { waylandFrameless: true, hostedArchive: { waylandFrameless: false } },
      },
    },
    { ...base, distribution: { custom: {} } },
    { ...base, distribution: {} },
    { ...base, distribution: null },
    { ...base, distribution: undefined },
  ]) {
    assert.equal(waylandFramelessEnvValue(variant), null);
  }
});

test('generatePatchedRuntime end-to-end (needs cargo + a locked manifest)', () => {
  if (spawnSync('cargo', ['--version'], { encoding: 'utf8' }).status !== 0) return;
  const manifestPath = join(scriptsDir, '..', 'src-tauri', 'Cargo.toml');
  if (!existsSync(manifestPath)) return; // only runs inside the Mudrix tree
  const result = generatePatchedRuntime({
    manifestPath,
    patchPath,
    framelessPatchPath,
    dragDropPatchPath,
    popupPatchPath,
    windowStatePatchPath,
    windowIconPatchPath,
  });
  try {
    assert.match(result.rev, /^[0-9a-f]{40}$/);
    if (result.upstream) {
      assert.equal(result.dir, null);
      assert.deepEqual(result.applied, []);
    } else {
      const win = readFileSync(join(result.dir, 'src/wayland/window.rs'), 'utf8');
      assert.ok(win.includes('cef_string_utf8_to_utf16'));
      assert.ok(!win.includes('eprintln!("QA: app id'));
      if (result.applied.includes('wayland-frameless')) {
        const drag = readFileSync(join(result.dir, 'src/cef_impl/client/drag.rs'), 'utf8');
        assert.ok(drag.includes('on_draggable_regions_changed'));
        assert.ok(drag.includes('set_draggable_regions'));
        assert.ok(win.includes('on_window_bounds_changed'));
      }
      if (result.applied.includes('wayland-drag-drop')) {
        const waylandMod = readFileSync(join(result.dir, 'src/wayland/mod.rs'), 'utf8');
        const waylandWebview = readFileSync(join(result.dir, 'src/wayland/webview.rs'), 'utf8');
        assert.ok(waylandMod.includes('WindowEvent::DragDrop(event)'));
        assert.ok(!waylandWebview.includes('drag_drop_handler_enabled = false'));
      }
      if (result.applied.includes('cef-popup-schemes')) {
        const lifeSpan = readFileSync(join(result.dir, 'src/cef_impl/client/life_span.rs'), 'utf8');
        assert.ok(lifeSpan.includes('register_popup_schemes'));
        assert.ok(lifeSpan.includes('unregister_popup_schemes'));
      }
      if (result.applied.includes('wayland-window-state')) {
        assert.ok(win.includes('set_bounds(Some(&bounds))'));
        assert.ok(win.includes('is_minimized() != 0'));
      }
      if (result.applied.includes('wayland-window-icon')) {
        assert.ok(win.includes('set_window_icon(Some(&mut image))'));
        assert.ok(win.includes('set_window_app_icon(Some(&mut image))'));
        assert.ok(win.includes('WindowMessage::SetIcon(icon) =>'));
      }
    }
  } finally {
    result.cleanup();
  }
});
