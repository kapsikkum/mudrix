import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isLightColor, onAccentColor, luminance } from '../src/theme/colorMath.ts';
import {
  DEFAULT_BACKDROP,
  backdropVars,
  gradientOf,
  hexToHsv,
  hsvToHex,
  randomBackdropColors,
  sanitizeBackdrop,
  specFromBackdrop,
} from '../src/theme/themeBackdrop.ts';

test('a backdrop from stored data is cleaned up or refused', () => {
  assert.deepEqual(sanitizeBackdrop({ colors: ['#AABBCC'], angle: 400.4, intensity: -3 }), {
    colors: ['#aabbcc'],
    angle: 360,
    intensity: 0,
  });
  assert.equal(sanitizeBackdrop({ colors: [], angle: 0, intensity: 0 }), null);
  assert.equal(
    sanitizeBackdrop({ colors: Array(6).fill('#000000'), angle: 0, intensity: 0 }),
    null
  );
  assert.equal(sanitizeBackdrop({ colors: ['red'], angle: 0, intensity: 0 }), null);
  assert.equal(sanitizeBackdrop({ colors: ['#000000'], angle: '90', intensity: 0 }), null);
  assert.equal(sanitizeBackdrop({ colors: ['#000000'], angle: Number.NaN, intensity: 0 }), null);
  assert.equal(sanitizeBackdrop(null), null);
});

test('gradients', () => {
  assert.equal(gradientOf({ colors: ['#111111'], angle: 45 }), 'linear-gradient(#111111, #111111)');
  assert.equal(
    gradientOf({ colors: ['#111111', '#222222'], angle: 45 }),
    'linear-gradient(45deg, #111111, #222222)'
  );
  const vars = backdropVars({ ...DEFAULT_BACKDROP, intensity: 100 }, '#000000', '#ffffff');
  assert.match(vars['--wz-backdrop-primary'], /^linear-gradient\(rgba\(0, 0, 0, 0\.28\)/);
  assert.match(vars['--wz-backdrop-secondary'], /^linear-gradient\(rgba\(255, 255, 255, 0\.36\)/);
});

test('a palette from a gradient keeps its light or dark mode and readable text', () => {
  const gradients = [
    DEFAULT_BACKDROP,
    { colors: ['#000000', '#101010'], angle: 0, intensity: 100 },
    { colors: ['#ffffff', '#ffff00'], angle: 90, intensity: 100 },
    { colors: ['#ff7a00'], angle: 0, intensity: 0 },
  ];
  for (const backdrop of gradients) {
    const dark = specFromBackdrop(backdrop, 'dark');
    const light = specFromBackdrop(backdrop, 'light');
    assert.equal(isLightColor(dark.bgPrimary), false, JSON.stringify(backdrop));
    assert.equal(isLightColor(light.bgPrimary), true, JSON.stringify(backdrop));
    for (const spec of [dark, light]) {
      for (const value of Object.values(spec)) assert.match(value, /^#[0-9a-f]{6}$/);
      // The accent stays usable on its backgrounds and under its button text.
      assert.ok(luminance(spec.accent) <= 0.45);
      assert.ok(['#ffffff', '#0b0d12'].includes(onAccentColor(spec.accent)));
    }
  }
});

test('hsv round trip and random colours', () => {
  for (const hex of ['#5865f2', '#000000', '#ffffff', '#ff0000', '#12ab34']) {
    assert.equal(hsvToHex(...hexToHsv(hex)), hex);
  }
  let seed = 1;
  const random = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  for (let i = 0; i < 20; i += 1) {
    const colors = randomBackdropColors(random);
    assert.ok(colors.length >= 2 && colors.length <= 3);
    assert.ok(sanitizeBackdrop({ colors, angle: 0, intensity: 0 }));
  }
});
