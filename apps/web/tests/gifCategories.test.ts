import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  GIF_CATEGORIES,
  gifCategoryTerm,
} from '../src/app/features/timeline/composer/gifCategories.ts';

const localesDir = new URL('../../../packages/i18n/locales/', import.meta.url);
// Every locale file, so a new language cannot be left out of the check.
const languages = readdirSync(localesDir)
  .filter((f) => f.endsWith('.json'))
  .map((f) => f.slice(0, -5))
  .sort();

test('a category searches for its term, no category for nothing', () => {
  assert.equal(gifCategoryTerm('birthday'), 'happy birthday');
  assert.equal(gifCategoryTerm(null), '');
});

test('category ids are unique', () => {
  const ids = GIF_CATEGORIES.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length);
});

test('every category has a label in every language', () => {
  assert.ok(languages.includes('en'));
  for (const lang of languages) {
    const locale = JSON.parse(readFileSync(new URL(`${lang}.json`, localesDir), 'utf8'));
    for (const { id } of GIF_CATEGORIES) {
      const label = locale.composer?.gifCategories?.[id];
      assert.equal(typeof label, 'string', `${lang}: composer.gifCategories.${id}`);
      assert.ok(label.length > 0);
    }
  }
});
