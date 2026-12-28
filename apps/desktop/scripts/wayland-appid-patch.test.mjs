import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  framelessPatchAction,
  generatePatchedRuntime,
  insertPathsOverride,
  linuxTargetTriple,
  parsePinnedRuntime,
  runtimePatchAction,
  waylandFramelessEnvValue,
} from './wayland-appid-patch.mjs';

const scriptsDir = dirname(fileURLToPath(import.meta.url));
const patchPath = join(scriptsDir, '..', 'patches', 'wayland-appid.patch');
const framelessPatchPath = join(scriptsDir, '..', 'patches', 'wayland-frameless.patch');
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
    'git+https://github.com/SableClient/tauri-runtime-cef?rev=98deb1763#98deb1763c6c945f103542ee05c632e01edb55f2';
  const metadata = {
    packages: [
      { name: 'other', source: 'registry+https://github.com/rust-lang/crates.io-index' },
      {
        name: 'tauri-runtime-cef',
        version: '0.1.0',
        source,
        manifest_path: '/ck/tauri-runtime-cef-abc/98deb17/Cargo.toml',
      },
    ],
  };
  const { rev, repoDir, pkg } = parsePinnedRuntime(metadata);
  assert.equal(rev, '98deb1763c6c945f103542ee05c632e01edb55f2');
  assert.equal(repoDir, '/ck/tauri-runtime-cef-abc/98deb17');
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
  const result = generatePatchedRuntime({ manifestPath, patchPath, framelessPatchPath });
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
    }
  } finally {
    result.cleanup();
  }
});
