// Builds the website's front page. Usage: node tools/site/build.mjs <out folder> [public URL]
// The apps, the help pages and the 404 page are put next to it by .github/workflows/pages.yml.
import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SCENES, terrain } from './terrain.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const RELEASE = 'https://github.com/kapsikkum/mudrix/releases/latest';

/** The colours the theme preview uses, by the name of their CSS variable */
const PREVIEW_COLOURS = {
  app: 'bg.app',
  surface: 'bg.surface',
  raised: 'bg.raised',
  input: 'bg.input',
  active: 'bg.active',
  text: 'text.primary',
  muted: 'text.muted',
  link: 'text.link',
  'on-accent': 'text.onAccent',
  accent: 'accent.default',
  line: 'border.default',
  mention: 'status.mention',
  highlight: 'message.highlight',
  a1: 'avatar.c5',
  a2: 'avatar.c7',
  a3: 'avatar.c1',
  n1: 'username.c8',
  n2: 'username.c7',
  n3: 'username.c6',
};

/** The app's own themes, in the order of its settings */
export function themes() {
  const folder = path.join(root, 'packages/design-tokens/src/themes');
  return readdirSync(folder)
    .map((file) => JSON.parse(readFileSync(path.join(folder, file), 'utf8')))
    .map(({ $extensions, color }) => {
      const colour = (name) => name.split('.').reduce((node, key) => node[key], color).$value;
      return { ...$extensions['chat.mudrix.theme'], colour };
    })
    .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
}

export function render(url) {
  const all = themes();
  const picker = all.map(
    ({ id, name, colour }) =>
      `<label><input type="radio" name="theme" value="${id}"${id === 'carbon' ? ' checked' : ''}><span>` +
      `<svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><path fill="${colour('bg.app')}" d="M0 0h20v20H0z"/><path fill="${colour('accent.default')}" d="M20 6v14H6z"/></svg>` +
      `${name}</span></label>`
  );
  return readFileSync(path.join(here, 'index.html'), 'utf8')
    .replaceAll('{{URL}}', url)
    .replaceAll('{{RELEASE}}', RELEASE)
    .replace('{{THEME_COUNT}}', all.length)
    .replace('{{THEMES}}', picker.join('\n'));
}

export function css() {
  const previews = themes().map(({ id, colour }) => {
    const values = Object.entries(PREVIEW_COLOURS).map(
      ([key, name]) => `--p-${key}:${colour(name)}`
    );
    return `.preview[data-theme='${id}']{${values.join(';')}}`;
  });
  return `${readFileSync(path.join(here, 'site.css'), 'utf8')}\n${previews.join('\n')}\n`;
}

/** Everything the page loads, by its name in site/ */
export const FILES = {
  'site.js': 'tools/site/site.js',
  'card.jpg': 'tools/site/card.jpg',
  'bricolage-grotesque.woff2': 'tools/site/font/bricolage-grotesque.woff2',
  'roboto-400.woff2': 'node_modules/@fontsource/roboto/files/roboto-latin-400-normal.woff2',
  'roboto-600.woff2': 'node_modules/@fontsource/roboto/files/roboto-latin-600-normal.woff2',
  'logo.svg': 'apps/web/public/assets/images/logo.svg',
  'devices.webp': 'docs/screenshots/devices.webp',
  'call.webp': 'docs/screenshots/call.webp',
  'watch-together.webp': 'docs/screenshots/watch-together.webp',
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = path.resolve(process.argv[2] ?? 'site');
  mkdirSync(path.join(out, 'site'), { recursive: true });
  writeFileSync(path.join(out, 'index.html'), render(process.argv[3] ?? '/'));
  writeFileSync(path.join(out, 'site/site.css'), css());
  for (const [name, scene] of Object.entries(SCENES)) {
    writeFileSync(path.join(out, 'site', name), terrain(scene));
  }
  for (const [name, source] of Object.entries(FILES)) {
    copyFileSync(path.join(root, source), path.join(out, 'site', name));
  }
  console.log(`site: ${themes().length} themes, in ${out}`);
}
