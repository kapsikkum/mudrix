import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  cssRgbToHex,
  isLightColor,
  luminance,
  mixHex,
  onAccentColor,
  readableAccent,
  withAlpha,
} from '../src/theme/colorMath.ts';

test('computed colours become hex', () => {
  assert.equal(cssRgbToHex('rgb(0, 120, 212)'), '#0078d4');
  assert.equal(cssRgbToHex('rgba(255, 0, 5, 1)'), '#ff0005');
  assert.equal(cssRgbToHex('rgb(0 120 212)'), '#0078d4');
  assert.equal(cssRgbToHex('AccentColor'), null);
  assert.equal(cssRgbToHex('rgb(300, 0, 0)'), null);
});

test('mixing and alpha', () => {
  assert.equal(mixHex('#000000', '#ffffff', 0.5), '#808080');
  assert.equal(withAlpha('#ff0000', 0.2), '#ff000033');
});

test('text on the accent stays readable', () => {
  assert.equal(onAccentColor('#5865f2'), '#ffffff');
  assert.equal(onAccentColor('#88c0d0'), '#0b0d12');
  assert.equal(onAccentColor('#ff7800'), '#ffffff');
  // Opaline, Prism, Cobalt and Lapis
  assert.equal(onAccentColor('#1f8ac0'), '#ffffff');
  assert.equal(onAccentColor('#8b5cf6'), '#ffffff');
  assert.equal(onAccentColor('#2c6bed'), '#ffffff');
});

test('every built-in theme sets the text colour its accent derives', () => {
  const dir = new URL('../../../packages/design-tokens/src/themes/', import.meta.url);
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.json'))) {
    const { color } = JSON.parse(readFileSync(new URL(file, dir), 'utf8'));
    assert.equal(color.text.onAccent.$value, onAccentColor(color.accent.default.$value), file);
  }
});

test('a very light accent is darkened until white text reads on it', () => {
  const light = readableAccent('#ffee88', false);
  assert.ok(luminance(light) <= 0.45);
  assert.ok(luminance(light) < luminance('#ffee88'));
});

test('a nearly black accent is lifted on a dark theme but kept on a light one', () => {
  assert.ok(luminance(readableAccent('#050510', false)) > luminance('#050510'));
  assert.equal(readableAccent('#050510', true), '#050510');
});

test('light and dark backgrounds', () => {
  assert.equal(isLightColor('#ffffff'), true);
  assert.equal(isLightColor('#1a1b1e'), false);
});
