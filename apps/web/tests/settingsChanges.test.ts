import test from 'node:test';
import assert from 'node:assert/strict';
import { changedSettings, withChanges } from '../src/client/settingsChanges.ts';

interface Settings {
  theme: string;
  language: string;
  customThemes: { id: string; name: string }[];
  preferences: Record<string, unknown>;
}

test('only settings that differ count as changed, preferences one by one', () => {
  const before: Partial<Settings> = {
    theme: 'Nord',
    language: 'de',
    preferences: { markdown: true, soundOverrides: { a: 'x', b: 'y' } },
  };
  const after: Partial<Settings> = {
    theme: 'Nord',
    language: 'fr',
    preferences: { markdown: false, soundOverrides: { b: 'y', a: 'x' } },
  };
  assert.deepEqual(changedSettings(before, after), {
    language: 'fr',
    preferences: { markdown: false },
  });
  assert.deepEqual(changedSettings(after, after), {});
});

test('the order of a list matters, the order of keys does not', () => {
  const a = { id: 'a', name: 'A' };
  const b = { id: 'b', name: 'B' };
  const before: Partial<Settings> = { customThemes: [a, b] };
  assert.deepEqual(changedSettings(before, { customThemes: [{ name: 'A', id: 'a' }, b] }), {});
  assert.deepEqual(changedSettings(before, { customThemes: [b, a] }), { customThemes: [b, a] });
});

test('changes put into the settings leave nothing to save', () => {
  const before: Partial<Settings> = { theme: 'Nord', preferences: { markdown: true, dense: 1 } };
  const after: Partial<Settings> = { theme: 'Rose', preferences: { markdown: false } };
  const merged = withChanges(before, changedSettings(before, after));
  assert.deepEqual(merged, { theme: 'Rose', preferences: { markdown: false, dense: 1 } });
  assert.deepEqual(changedSettings(merged, after), {});
});
