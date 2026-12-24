// Fails when the iOS or Android app names an icon that packages/icons/src/icons.json does not bundle: such an
// icon draws nothing, without an error. Only names written out in the code are checked, not computed ones.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const root = new URL('../../', import.meta.url).pathname;
const icons = JSON.parse(readFileSync(join(root, 'packages/icons/src/icons.json'), 'utf8'));
const bundled = new Set(icons.map(([name, weight]) => `${name} ${weight}`));
const names = new Set(icons.map(([name]) => name));

const files = (dir, ext) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === 'build' || entry.name === 'test') return [];
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return files(path, ext);
    return entry.name.endsWith(ext) ? [path] : [];
  });

const missing = [];
const check = (file, source, index, name, weight) => {
  if (bundled.has(`${name} ${weight}`)) return;
  const line = source.slice(0, index).split('\n').length;
  missing.push(`${relative(root, file)}:${line}  ${name} (${weight})`);
};

for (const file of files(join(root, 'apps/ios'), '.swift')) {
  const source = readFileSync(file, 'utf8');
  for (const m of source.matchAll(/"ph-([a-z0-9-]+)-(thin|light|regular|bold|fill|duotone)"/g)) {
    check(file, source, m.index, m[1], m[2]);
  }
}

/** The call's own text, up to its closing parenthesis. */
function callAt(source, open) {
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '(') depth += 1;
    else if (source[i] === ')' && (depth -= 1) === 0) return source.slice(open, i + 1);
  }
  return source.slice(open);
}

// The helpers that take an icon name and draw it in the regular weight unless told otherwise
const KOTLIN_CALLS =
  /\b(?:PhIcon|BarButton|HeaderButton|ActionRow|LabelButton|NavRow|MenuItem|RoundIconButton|RoundToolButton)\(/g;

for (const file of files(join(root, 'apps/android/app/src/main'), '.kt')) {
  const source = readFileSync(file, 'utf8');
  for (const m of source.matchAll(KOTLIN_CALLS)) {
    const call = callAt(source, m.index + m[0].length - 1);
    const weights = [...call.matchAll(/PhWeight\.(\w+)/g)].map((w) => w[1]);
    // More than one weight means the call picks between them, which this can't follow
    if (weights.length > 1) continue;
    const isIcon = m[0] === 'PhIcon(';
    const literals = isIcon
      ? (
          /^\(\s*(?:"([a-z-]+)"|if \(.*?\) "([a-z-]+)" else "([a-z-]+)")\s*[,)]/s.exec(call) ?? []
        ).slice(1)
      : [...call.replace(/\btr\((?:[^()]|\([^()]*\))*\)/g, '').matchAll(/"([a-z]+(?:-[a-z]+)*)"/g)]
          .map((l) => l[1])
          .filter((name) => names.has(name) || name.includes('-'));
    for (const name of literals.filter(Boolean)) {
      check(file, source, m.index, name, weights[0] ?? 'regular');
    }
  }
}

if (missing.length > 0) {
  console.error(
    `icons gate: ${missing.length} icon(s) used but not in packages/icons/src/icons.json`
  );
  console.error(missing.join('\n'));
  process.exit(1);
}
console.log('icons gate: every named icon is bundled');
