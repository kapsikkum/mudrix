// Checks the shared translations (locales/*.json, i18next format, which the web imports as they are)
// and builds them for the native apps:
//   dist/apple/Localizable.xcstrings        string catalog for iOS
//   dist/android/values*/strings.xml        resources for Android
//   dist/android/values/languages.xml       the language list for Android's picker
//   dist/android/xml/locales_config.xml     the languages Android offers in its per-app setting
// Fails if a language is missing keys (or plural forms its own grammar needs, like the Russian "few"
// and "many"), has extra keys, or uses different {{placeholders}}. A plural form may leave out
// placeholders English shows (Polish "jedna wiadomość" needs no count) but not add new ones.
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SOURCE, baseKey, flatten } from '../languages.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
const PLURAL = /_(zero|one|two|few|many|other)$/;

const locales = Object.fromEntries(
  readdirSync(join(root, 'locales'))
    .filter((f) => f.endsWith('.json'))
    .map((f) => [
      f.replace('.json', ''),
      JSON.parse(readFileSync(join(root, 'locales', f), 'utf8')),
    ])
);
if (!locales[SOURCE]) throw new Error(`Missing source locale ${SOURCE}.json`);

const flat = Object.fromEntries(
  Object.entries(locales).map(([lang, tree]) => [lang, Object.fromEntries(flatten(tree))])
);
const placeholdersInOrder = (text) => [...text.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]);
const placeholders = (text) => placeholdersInOrder(text).sort();

// The plural forms whole numbers take in a language. Without one of them a count shows up in English.
const pluralForms = (lang) => {
  const rules = new Intl.PluralRules(lang);
  return new Set(Array.from({ length: 200 }, (_, n) => rules.select(n)));
};

// Every placeholder any English form of a plural uses, which its forms in other languages may use
const pluralPlaceholders = new Map();
for (const [key, text] of Object.entries(flat[SOURCE])) {
  if (!PLURAL.test(key)) continue;
  const set = pluralPlaceholders.get(baseKey(key)) ?? new Set();
  for (const name of placeholdersInOrder(text)) set.add(name);
  pluralPlaceholders.set(baseKey(key), set);
}
const checkPlaceholders = (problems, lang, key, text) => {
  const allowed = PLURAL.test(key) && pluralPlaceholders.get(baseKey(key));
  if (allowed) {
    if (placeholdersInOrder(text).some((name) => !allowed.has(name)))
      problems.push(`${lang}: "${key}" uses placeholders that ${SOURCE} doesn't`);
  } else if (placeholders(text).join() !== placeholders(flat[SOURCE][key]).join()) {
    problems.push(`${lang}: "${key}" uses different placeholders than ${SOURCE}`);
  }
};

const problems = [];
const sourceKeys = Object.keys(flat[SOURCE]);
for (const [lang, strings] of Object.entries(flat)) {
  if (lang === SOURCE) continue;
  for (const key of sourceKeys) {
    if (!(key in strings)) problems.push(`${lang}: missing "${key}"`);
    else checkPlaceholders(problems, lang, key, strings[key]);
  }
  for (const key of Object.keys(strings)) {
    if (key in flat[SOURCE]) continue;
    const other = key.replace(PLURAL, '_other');
    if (other === key || !(other in flat[SOURCE]))
      problems.push(`${lang}: extra "${key}" not in ${SOURCE}`);
    else checkPlaceholders(problems, lang, key, strings[key]);
  }
  const forms = pluralForms(lang);
  for (const key of sourceKeys.filter((k) => k.endsWith('_other'))) {
    for (const form of forms) {
      const needed = key.replace(PLURAL, `_${form}`);
      if (!(needed in strings)) problems.push(`${lang}: missing plural form "${needed}"`);
    }
  }
}
if (problems.length) throw new Error(`i18n check failed:\n  ${problems.join('\n  ')}`);

// Plural forms (key_one, key_other ...) are grouped under their base key
function grouped(strings) {
  const groups = new Map();
  for (const [key, value] of Object.entries(strings)) {
    const match = PLURAL.exec(key);
    const base = match ? key.slice(0, -match[0].length) : key;
    if (!groups.has(base)) groups.set(base, { plural: !!match, forms: {} });
    groups.get(base).forms[match ? match[1] : 'value'] = value;
  }
  return groups;
}

const languages = Object.keys(locales);
const keys = [...grouped(flat[SOURCE]).keys()];

// Apple (String Catalog)
// {{name}} becomes a positional %n$@ and {{count}} %n$lld, numbered in the order the English
// text uses them so every language takes the same arguments (Android does the same). A plural's
// count is always argument 1 though, wherever the text shows it: a String Catalog plural varies on
// its count, and the first argument is the one that is sure to be read as it. Plurals that don't
// show the count can't be String Catalog plurals; they stay separate keys (key_one, key_other ...).
function appleFormat(text, order) {
  return text.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, name) => {
    const pos = order.indexOf(name) + 1;
    return name === 'count' ? `%${pos}$lld` : `%${pos}$@`;
  });
}
const sourceGroups = grouped(flat[SOURCE]);
const argumentOrder = (key) => [
  ...new Set(Object.values(sourceGroups.get(key).forms).flatMap(placeholdersInOrder)),
];
const appleOrder = (key) => {
  const order = argumentOrder(key);
  return sourceGroups.get(key).plural && order.includes('count')
    ? ['count', ...order.filter((name) => name !== 'count')]
    : order;
};
const catalog = { sourceLanguage: SOURCE, strings: {}, version: '1.0' };
for (const [lang, strings] of Object.entries(flat)) {
  for (const [key, { plural, forms }] of grouped(strings)) {
    const order = appleOrder(key);
    const unit = (value) => ({
      stringUnit: { state: 'translated', value: appleFormat(value, order) },
    });
    if (plural && !order.includes('count')) {
      for (const [form, value] of Object.entries(forms)) {
        (catalog.strings[`${key}_${form}`] ??= { localizations: {} }).localizations[lang] =
          unit(value);
      }
      continue;
    }
    const entry = (catalog.strings[key] ??= { localizations: {} });
    entry.localizations[lang] = plural
      ? {
          variations: {
            plural: Object.fromEntries(Object.entries(forms).map(([f, v]) => [f, unit(v)])),
          },
        }
      : unit(forms.value);
  }
}
// A plural whose count is not argument 1 would pick its form from the wrong argument
const misplaced = [];
for (const [key, { localizations }] of Object.entries(catalog.strings)) {
  for (const [lang, { variations }] of Object.entries(localizations)) {
    for (const [form, { stringUnit }] of Object.entries(variations?.plural ?? {})) {
      if ([...stringUnit.value.matchAll(/%(\d+)\$lld/g)].some((m) => m[1] !== '1'))
        misplaced.push(`${lang}: "${key}" (${form}) takes its count as an argument other than 1`);
    }
  }
}
if (misplaced.length) throw new Error(`i18n check failed:\n  ${misplaced.join('\n  ')}`);

// Android
const androidName = (key) => key.replace(/[.-]/g, '_');
const androidEscape = (text) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/'/g, "\\'").replace(/"/g, '\\"');
function androidFormat(text, order) {
  return androidEscape(text).replace(/\{\{\s*(\w+)\s*\}\}/g, (_, name) => {
    const pos = order.indexOf(name) + 1;
    return name === 'count' ? `%${pos}$d` : `%${pos}$s`;
  });
}
function androidXml(strings, source) {
  const lines = [];
  for (const [key, { plural, forms }] of grouped(strings)) {
    const order = argumentOrder(key);
    if (plural) {
      lines.push(`    <plurals name="${androidName(key)}">`);
      for (const [form, value] of Object.entries(forms))
        if (form !== 'value')
          lines.push(`        <item quantity="${form}">${androidFormat(value, order)}</item>`);
      lines.push('    </plurals>');
      // A plain form next to the plural ones is its own string of the same name
      if (forms.value !== undefined)
        lines.push(
          `    <string name="${androidName(key)}">${androidFormat(forms.value, order)}</string>`
        );
    } else {
      lines.push(
        `    <string name="${androidName(key)}">${androidFormat(forms.value, order)}</string>`
      );
    }
  }
  // English is the default every key needs; lint shouldn't want every key in every language too
  const open = source
    ? '<resources xmlns:tools="http://schemas.android.com/tools" tools:ignore="MissingTranslation">'
    : '<resources>';
  return `<?xml version="1.0" encoding="utf-8"?>\n<!-- Generated by packages/i18n/scripts/build.mjs, do not edit -->\n${open}\n${lines.join('\n')}\n</resources>\n`;
}

rmSync(dist, { recursive: true, force: true });
mkdirSync(join(dist, 'apple'), { recursive: true });
writeFileSync(
  join(dist, 'apple', 'Localizable.xcstrings'),
  `${JSON.stringify(catalog, null, 2)}\n`
);
// Region and script tags ("pt-BR", "zh-Hant") need Android's b+ form: values-b+pt+BR
const androidQualifier = (lang) => (lang.includes('-') ? `b+${lang.replace(/-/g, '+')}` : lang);
for (const lang of languages) {
  const dir = join(
    dist,
    'android',
    lang === SOURCE ? 'values' : `values-${androidQualifier(lang)}`
  );
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'strings.xml'), androidXml(flat[lang], lang === SOURCE));
}
// English first, then by code, like the pickers on the other platforms
const ordered = [SOURCE, ...languages.filter((l) => l !== SOURCE).sort()];
const generated = '<!-- Generated by packages/i18n/scripts/build.mjs, do not edit -->';
writeFileSync(
  join(dist, 'android', 'values', 'languages.xml'),
  `<?xml version="1.0" encoding="utf-8"?>\n${generated}\n<resources>\n    <string-array name="app_languages" translatable="false">\n${ordered.map((l) => `        <item>${l}</item>`).join('\n')}\n    </string-array>\n</resources>\n`
);
mkdirSync(join(dist, 'android', 'xml'), { recursive: true });
writeFileSync(
  join(dist, 'android', 'xml', 'locales_config.xml'),
  `<?xml version="1.0" encoding="utf-8"?>\n${generated}\n<locale-config xmlns:android="http://schemas.android.com/apk/res/android">\n${ordered.map((l) => `    <locale android:name="${l}" />`).join('\n')}\n</locale-config>\n`
);
console.log(`i18n: ${keys.length} keys in ${languages.join(', ')}, all languages complete`);
