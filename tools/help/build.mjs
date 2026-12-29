// Turns docs/help/*.md into the help pages at <site>/help/. Usage: node tools/help/build.mjs <out folder>
import { copyFileSync, cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const { Marked } = createRequire(path.join(root, 'apps/web/package.json'))('marked');

const PAGES = [
  { source: 'index', file: 'index.html', nav: 'Help' },
  { source: 'discord', file: 'discord.html', nav: 'From Discord' },
  { source: 'matrix', file: 'matrix.html', nav: 'From other Matrix apps' },
  { source: 'cosmetics', file: 'cosmetics.html', nav: 'Cosmetics' },
  { source: 'privacy', file: 'privacy.html', nav: 'Privacy policy' },
];

const escape = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');

/** The anchors GitHub gives headings, so links work in the repository and on the site */
const slug = (text) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, '')
    .trim()
    .replace(/\s/g, '-');

export function renderPage(markdown) {
  const headings = [];
  const marked = new Marked({
    renderer: {
      heading({ tokens, depth, text }) {
        const id = slug(text);
        const html = this.parser.parseInline(tokens);
        if (depth === 1) return `<h1>${html}</h1>\n`;
        headings.push({ id, html, depth });
        return `<h${depth} id="${id}"><a href="#${id}">${html}</a></h${depth}>\n`;
      },
      link({ href, tokens }) {
        const target = PAGES.reduce((url, p) => url.replace(`${p.source}.md`, p.file), href);
        const download = target.startsWith('templates/') ? ' download' : '';
        return `<a href="${escape(target)}"${download}>${this.parser.parseInline(tokens)}</a>`;
      },
      table(token) {
        const cell = (tag) => (c) => `<${tag}>${this.parser.parseInline(c.tokens)}</${tag}>`;
        const rows = token.rows.map((row) => `<tr>${row.map(cell('td')).join('')}</tr>`);
        return `<div class="table"><table><thead><tr>${token.header.map(cell('th')).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table></div>\n`;
      },
    },
  });
  const body = marked.parse(markdown);
  const title = /^# (.+)$/m.exec(markdown)?.[1] ?? 'Mudrix';
  return { body, title, headings };
}

function page(entry, { body, title, headings }) {
  const nav = PAGES.map(
    (p) => `<a href="${p.file}"${p === entry ? ' aria-current="page"' : ''}>${p.nav}</a>`
  ).join('');
  const contents = headings
    .filter((h) => h.depth === 2)
    .map((h) => `<li><a href="#${h.id}">${h.html}</a></li>`)
    .join('');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark light">
<title>${escape(title)}</title>
<meta name="description" content="How to use Mudrix, a chat app for Matrix.">
<link rel="icon" href="logo.svg" type="image/svg+xml">
<link rel="stylesheet" href="help.css">
</head>
<body>
<a class="skip" href="#content">Skip to the text</a>
<header><a class="brand" href="../"><img src="logo.svg" alt="" width="32" height="32">Mudrix</a><nav aria-label="Pages">${nav}</nav></header>
<div class="layout">
<aside><details open><summary>On this page</summary><ul>${contents}</ul></details></aside>
<main id="content">
${body}</main>
</div>
<script src="help.js"></script>
</body>
</html>
`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = path.resolve(process.argv[2] ?? 'help');
  mkdirSync(out, { recursive: true });
  for (const entry of PAGES) {
    const markdown = readFileSync(path.join(root, 'docs/help', `${entry.source}.md`), 'utf8');
    writeFileSync(path.join(out, entry.file), page(entry, renderPage(markdown)));
  }
  for (const file of ['help.css', 'help.js']) {
    copyFileSync(path.join(root, 'tools/help', file), path.join(out, file));
  }
  cpSync(path.join(root, 'docs/help/templates'), path.join(out, 'templates'), { recursive: true });
  copyFileSync(
    path.join(root, 'apps/web/public/assets/images/logo.svg'),
    path.join(out, 'logo.svg')
  );
  for (const weight of [400, 600]) {
    copyFileSync(
      path.join(root, `node_modules/@fontsource/roboto/files/roboto-latin-${weight}-normal.woff2`),
      path.join(out, `roboto-${weight}.woff2`)
    );
  }
  console.log(`help: ${PAGES.map((p) => p.file).join(', ')} in ${out}`);
}
