import assert from 'node:assert/strict';
import { test } from 'node:test';
import { desktopPlatform, drawnControls } from '../src/bridge/windowControlsStyle.ts';

test('the platform comes from the user agent', () => {
  assert.equal(desktopPlatform('Mozilla/5.0 (Windows NT 10.0; Win64; x64)'), 'windows');
  assert.equal(desktopPlatform('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)'), 'mac');
  assert.equal(desktopPlatform('Mozilla/5.0 (X11; Linux x86_64)'), 'linux');
});

test('automatic is the style of the platform', () => {
  assert.equal(drawnControls('auto', 'windows'), 'windows');
  assert.equal(drawnControls('auto', 'linux'), 'kde');
  assert.equal(drawnControls(undefined, 'linux'), 'kde');
});

test('an explicit style is drawn on Windows and Linux', () => {
  for (const platform of ['windows', 'linux'] as const) {
    assert.equal(drawnControls('windows', platform), 'windows');
    assert.equal(drawnControls('kde', platform), 'kde');
    assert.equal(drawnControls('mac', platform), 'mac');
  }
});

test('the system frame draws nothing', () => {
  assert.equal(drawnControls('system', 'windows'), null);
  assert.equal(drawnControls('system', 'linux'), null);
});

test('macOS keeps its native traffic lights', () => {
  for (const setting of ['auto', 'system', 'windows', 'kde', 'mac'] as const) {
    assert.equal(drawnControls(setting, 'mac'), null);
  }
});

test('off native Wayland the live setting decides the drawn buttons', () => {
  for (const [setting, expected] of [
    ['system', null],
    ['windows', 'windows'],
    ['auto', 'kde'],
  ] as const) {
    assert.equal(drawnControls(setting, 'linux'), expected);
  }
});

test('a native Wayland system start never draws, whatever the live setting', () => {
  for (const setting of ['auto', 'windows', 'kde', 'mac', 'system', undefined] as const) {
    assert.equal(drawnControls(setting, 'linux', 'system'), null);
    assert.equal(drawnControls(setting, 'linux', 'system', 'windows'), null);
  }
});

test('a native Wayland custom start draws per the live setting', () => {
  assert.equal(drawnControls('auto', 'linux', 'custom'), 'kde');
  assert.equal(drawnControls(undefined, 'linux', 'custom'), 'kde');
  assert.equal(drawnControls('windows', 'linux', 'custom'), 'windows');
  assert.equal(drawnControls('kde', 'linux', 'custom'), 'kde');
  assert.equal(drawnControls('mac', 'linux', 'custom'), 'mac');
});

test('switching to System on a custom start keeps the drawn style until restart', () => {
  // The previously drawn style stays, so no buttons disappear...
  assert.equal(drawnControls('system', 'linux', 'custom', 'windows'), 'windows');
  assert.equal(drawnControls('system', 'linux', 'custom', 'mac'), 'mac');
  // ...and with no previous style yet, Automatic is kept instead.
  assert.equal(drawnControls('system', 'linux', 'custom', null), 'kde');
  assert.equal(drawnControls('system', 'linux', 'custom'), 'kde');
});

test('macOS keeps its native traffic lights on a custom start too', () => {
  assert.equal(drawnControls('windows', 'mac', 'custom'), null);
  assert.equal(drawnControls('system', 'mac', 'custom', 'windows'), null);
});
