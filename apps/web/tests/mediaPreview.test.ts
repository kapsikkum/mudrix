import assert from 'node:assert/strict';
import { register } from 'node:module';
import { test } from 'node:test';

register(
  'data:text/javascript,' +
    encodeURIComponent(
      `import { readFileSync } from 'node:fs';
      export async function load(url, ctx, next) {
        if (url.endsWith('/themes.css.ts')) {
          return { format: 'module', source: 'export const THEMES = { Carbon: "t" }; export const DEFAULT_THEME = "Carbon";', shortCircuit: true };
        }
        if (url.endsWith('/atoms/settings.ts')) {
          const src = readFileSync(new URL(url), 'utf8').replaceAll('import.meta.env', '({ DESKTOP: false })');
          return { format: 'module-typescript', source: src, shortCircuit: true };
        }
        if (url.endsWith('/i18n/languages.ts')) {
          const src = readFileSync(new URL(url), 'utf8').replaceAll('import.meta.glob', '(() => ({}))');
          return { format: 'module-typescript', source: src, shortCircuit: true };
        }
        return next(url, ctx);
      }`
    )
);

const { isSyncedPreference, parseSettings, sanitizePreferences } =
  await import('../src/client/settingsSync.ts');

test('inviteAvatars is synced and defaults to boolean validation', () => {
  assert.equal(isSyncedPreference('inviteAvatars'), true);
  assert.deepEqual(sanitizePreferences({ inviteAvatars: false }), { inviteAvatars: false });
  assert.deepEqual(sanitizePreferences({ inviteAvatars: true }), { inviteAvatars: true });
  assert.deepEqual(sanitizePreferences({ inviteAvatars: 'off' }), {});
});

test('parseSettings keeps valid mediaVisibility and inviteAvatars together', () => {
  const parsed = parseSettings({
    preferences: {
      mediaVisibility: 'private',
      inviteAvatars: false,
    },
  });
  assert.deepEqual(parsed.preferences, {
    mediaVisibility: 'private',
    inviteAvatars: false,
  });

  const invalid = parseSettings({
    preferences: {
      mediaVisibility: 'unknown',
      inviteAvatars: 1,
    },
  });
  assert.equal(invalid.preferences, undefined);
});
