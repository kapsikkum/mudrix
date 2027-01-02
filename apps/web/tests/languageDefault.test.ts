import assert from 'node:assert/strict';
import { register } from 'node:module';
import { test } from 'node:test';

// Stands in for what Vite fills in: the locale files, the environment and the theme styles
register(
  'data:text/javascript,' +
    encodeURIComponent(
      `import { readFileSync } from 'node:fs';
      export async function load(url, ctx, next) {
        if (url.endsWith('/themes.css.ts')) {
          return { format: 'module', source: 'export const THEMES = { Carbon: "t" }; export const DEFAULT_THEME = "Carbon";', shortCircuit: true };
        }
        if (url.endsWith('/atoms/settings.ts') || url.endsWith('/i18n/languages.ts')) {
          const source = readFileSync(new URL(url), 'utf8')
            .replaceAll('import.meta.env', '({ DESKTOP: false })')
            .replaceAll('import.meta.glob', '(() => ({ "/de.json": () => Promise.resolve({}) }))');
          return { format: 'module-typescript', source, shortCircuit: true };
        }
        return next(url, ctx);
      }`
    )
);

test('the language starts as the one the browser asks for, not as English', async () => {
  Object.defineProperty(globalThis, 'navigator', {
    value: { languages: ['de-AT', 'en'], language: 'de-AT', userAgent: '' },
    configurable: true,
  });
  const { createStore } = await import('jotai');
  const { languageAtom } = await import('../src/app/store/atoms/settings.ts');
  assert.equal(createStore().get(languageAtom), 'de');
});
