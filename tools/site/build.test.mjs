import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { FILES, css, render } from './build.mjs';
import { SCENES, terrain } from './terrain.mjs';

const html = render('https://example.org/mudrix/');
const styles = css();
const made = new Set([...Object.keys(FILES), ...Object.keys(SCENES), 'site.css']);

test('everything the page loads is built', () => {
  assert.doesNotMatch(html, /\{\{/);
  const used = [
    ...[...html.matchAll(/(?:src|href)="site\/([^"]+)"/g)].map((match) => match[1]),
    ...[...styles.matchAll(/url\('([^']+)'\)/g)].map((match) => match[1]),
    /og:image" content="https:\/\/example\.org\/mudrix\/site\/([^"]+)"/.exec(html)[1],
  ];
  for (const file of used) assert.ok(made.has(file), `${file} is not built`);
  for (const source of Object.values(FILES)) {
    assert.ok(existsSync(new URL(`../../${source}`, import.meta.url)), `${source} is missing`);
  }
});

test('links on the page lead somewhere', () => {
  const pages = new Set([
    './',
    'app/',
    'next/',
    'help/',
    'help/discord.html',
    'help/matrix.html',
    'help/privacy.html',
  ]);
  for (const [, href] of html.matchAll(/<a [^>]*href="([^"]+)"/g)) {
    if (href.startsWith('https://')) continue;
    if (href.startsWith('#')) assert.match(html, new RegExp(`id="${href.slice(1)}"`), href);
    else assert.ok(pages.has(href), `no page ${href}`);
  }
});

test('every theme has its colours in the preview', () => {
  for (const [, id] of html.matchAll(/name="theme" value="([^"]+)"/g)) {
    assert.ok(styles.includes(`.preview[data-theme='${id}']{--p-app:#`), id);
  }
  assert.doesNotMatch(styles, /:undefined/);
});

test('the ground of the drawings matches the page', () => {
  for (const scene of Object.values(SCENES)) {
    assert.match(
      readFileSync(new URL('site.css', import.meta.url), 'utf8'),
      new RegExp(scene.ground ?? '#241a13')
    );
    assert.equal(terrain(scene), terrain(scene));
  }
});
