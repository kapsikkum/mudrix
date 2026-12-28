import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import type { TFunction } from 'i18next';
import { formatReactorNames } from '../src/app/features/timeline/message/reactorNames.ts';

type Locale = { timeline: Record<string, string> };

function locale(code: string): Locale {
  return JSON.parse(
    readFileSync(new URL(`../../../packages/i18n/locales/${code}.json`, import.meta.url), 'utf8')
  ) as Locale;
}

/** Minimal stand-in for i18next's count-plural lookup over the shipped locale strings. */
function tFor(code: string): TFunction {
  const { timeline } = locale(code);
  const t = ((key: string, opts?: { count?: number }) => {
    const short = key.replace(/^timeline\./, '');
    const raw =
      opts?.count === 1
        ? (timeline[`${short}_one`] ?? timeline[`${short}_other`])
        : timeline[`${short}_other`];
    assert.ok(raw, `${code} locale is missing ${short}`);
    return raw.replaceAll('{{count}}', String(opts?.count ?? ''));
  }) as TFunction;
  return t;
}

const names = (n: number) =>
  ['Anna', 'Ben', 'Claire', 'David', 'Emma', 'Frank', 'Grace', 'Heidi'].slice(0, n);

test('empty and single reactor lists pass through', () => {
  assert.equal(formatReactorNames([], 'en', tFor('en')), '');
  assert.equal(formatReactorNames(['Anna'], 'de', tFor('de')), 'Anna');
});

test('two reactors use the localized conjunction, not English "and"', () => {
  assert.equal(formatReactorNames(names(2), 'en', tFor('en')), 'Anna and Ben');
  assert.equal(formatReactorNames(names(2), 'de', tFor('de')), 'Anna und Ben');
  assert.match(formatReactorNames(names(2), 'fr', tFor('fr')), /\bet\b/);
});

test('three or more reactors are joined with Intl.ListFormat in the reader language', () => {
  assert.equal(formatReactorNames(names(3), 'fr', tFor('fr')), 'Anna, Ben et Claire');
  assert.equal(formatReactorNames(names(3), 'de', tFor('de')), 'Anna, Ben und Claire');
});

test('overflow folds the rest into a translated "N others", still localized end to end', () => {
  const en = formatReactorNames(names(8), 'en', tFor('en'));
  assert.match(en, /3 others$/);
  const de = formatReactorNames(names(8), 'de', tFor('de'));
  assert.match(de, /und 3 weitere Personen$/);
  assert.doesNotMatch(de, /\band\b|\bothers\b/);
  const fr = formatReactorNames(names(7), 'fr', tFor('fr'));
  assert.match(fr, /et 2 autres personnes$/);
  assert.doesNotMatch(fr, /\band\b|\bothers\b/);
});
