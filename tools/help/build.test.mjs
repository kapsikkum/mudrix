import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { test } from 'node:test';
import { renderPage } from './build.mjs';

const pages = Object.fromEntries(
  ['index', 'discord', 'matrix', 'cosmetics', 'privacy'].map((name) => [
    `${name}.html`,
    renderPage(readFileSync(new URL(`../../docs/help/${name}.md`, import.meta.url), 'utf8')),
  ])
);

test('every link inside the help pages leads somewhere', () => {
  for (const [file, { body }] of Object.entries(pages)) {
    for (const [, href] of body.matchAll(/(?:href|src)="([^"]+)"/g)) {
      if (href.startsWith('https://')) continue;
      if (href.startsWith('templates/')) {
        const asset = new URL(`../../docs/help/${href}`, import.meta.url);
        assert.ok(statSync(asset).isFile(), `${file}: no template ${href}`);
        continue;
      }
      const [target, anchor] = href.split('#');
      const page = pages[target || file];
      assert.ok(page, `${file}: no page ${target}`);
      if (anchor) {
        assert.ok(
          page.headings.some((h) => h.id === anchor),
          `${file}: no heading #${anchor}`
        );
      }
    }
  }
});
