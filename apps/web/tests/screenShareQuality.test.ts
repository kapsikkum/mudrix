import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  SCREEN_SHARE_PRESETS,
  automaticMbps,
  presetOf,
  screenShareSettings,
} from '../src/call/screenShareQuality.ts';

test('screen share: fits the bitrate to the size and frame rate unless one was chosen', () => {
  const settings = (mbps: number | null) =>
    screenShareSettings({ size: '1080', fps: 60, mbps }, true);
  assert.deepEqual(settings(null), { maxHeight: 1080, fps: 60, mbps: 8, cursor: true });
  assert.equal(settings(3).mbps, 3);
});

test('screen share: sends more for a bigger or faster share', () => {
  assert.ok(automaticMbps('1440', 30) > automaticMbps('1080', 30));
  assert.ok(automaticMbps('source', 60) > automaticMbps('source', 30));
});

test("screen share: keeps the source's own size", () => {
  assert.equal(screenShareSettings({ size: 'source', fps: 30, mbps: null }, false).maxHeight, null);
});

test('screen share: names the preset only while nothing about it was changed', () => {
  assert.equal(presetOf({ ...SCREEN_SHARE_PRESETS.text, mbps: null }), 'text');
  assert.equal(presetOf({ ...SCREEN_SHARE_PRESETS.text, mbps: 5 }), undefined);
  assert.equal(presetOf({ size: '720', fps: 60, mbps: null }), undefined);
});
