import assert from 'node:assert/strict';
import { test } from 'node:test';
import { matchLanguage } from '../src/i18n/matchLanguage.ts';

const supported = ['en', 'de', 'pt', 'zh-Hans'];
const match = (...locales: (string | undefined)[]) => matchLanguage(locales, supported);

test('a locale finds its language, the first one that exists wins', () => {
  assert.equal(match('de'), 'de');
  assert.equal(match('pt-BR', 'en'), 'pt');
  assert.equal(match('xx', 'de-AT'), 'de');
  assert.equal(match('xx'), undefined);
  assert.equal(match(undefined, ''), undefined);
  assert.equal(match('not a locale', 'de'), 'de');
});

test('Simplified Chinese goes by any of its codes', () => {
  for (const locale of ['zh', 'zh-CN', 'zh-SG', 'zh-Hans', 'zh-Hans-CN', 'zh-Hans-HK', 'ZH-cn'])
    assert.equal(match(locale, 'en'), 'zh-Hans', locale);
});

test('Traditional Chinese does not turn into Simplified', () => {
  for (const locale of ['zh-TW', 'zh-HK', 'zh-MO', 'zh-Hant', 'zh-Hant-TW'])
    assert.equal(match(locale, 'zh', 'en-US', 'en'), 'en', locale);
  assert.equal(match('zh-TW', 'zh'), undefined);
  assert.equal(match('zh-TW', 'zh-CN'), 'zh-Hans');
});
