// Tests for scripts/build.mjs (Android generation) and scripts/android-format.mjs:
// run with `node --test packages/i18n/scripts/build.test.mjs` (also part of `npm run test:ci`).
// The regression these guard: a literal % in a translation was copied into the generated
// Android strings unescaped, so Java's Formatter (L10n.format -> getString(id, *args)) threw
// UnknownFormatConversionException on "Compressing %1$s%", and Turkish "%{{percent}}"
// rendered as the literal text "%%1$s" instead of the argument.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { before, test } from 'node:test';
import { SOURCE, flatten } from '../languages.js';
import { androidFormat } from './android-format.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const PLURAL = /_(zero|one|two|few|many|other)$/;
const placeholdersInOrder = (text) => [...text.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]);
const SAMPLES = { count: 42, percent: 37 };
const sampleArgs = (order) => order.map((name) => SAMPLES[name] ?? `<${name}>`);
const expectedText = (text) =>
  text.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, name) => String(SAMPLES[name] ?? `<${name}>`));
const androidName = (key) => key.replace(/[.-]/g, '_');

// How Java's Formatter (what Android's getString(id, *args) runs) reads a generated string:
// %% is a literal %, %n$s/%n$d take an argument, and any other % is an
// UnknownFormatConversionException. A missing argument is a MissingFormatArgumentException.
function javaFormat(format, args) {
  let out = '';
  for (let i = 0; i < format.length; i++) {
    if (format[i] !== '%') {
      out += format[i];
      continue;
    }
    if (format[i + 1] === '%') {
      out += '%';
      i++;
      continue;
    }
    const match = /^%(\d+)\$([sd])/.exec(format.slice(i));
    assert.ok(match, `UnknownFormatConversionException at ${i} in ${JSON.stringify(format)}`);
    const arg = args[Number(match[1]) - 1];
    assert.notEqual(arg, undefined, `MissingFormatArgumentException in ${JSON.stringify(format)}`);
    if (match[2] === 'd') assert.equal(typeof arg, 'number', `${format} wants a number`);
    out += String(arg);
    i += match[0].length - 1;
  }
  return out;
}

const xmlUnescape = (text) =>
  text.replace(/\\'/g, "'").replace(/\\"/g, '"').replace(/&lt;/g, '<').replace(/&amp;/g, '&');

test('a literal % is doubled in argument-bearing Android strings', () => {
  const cases = [
    // Trailing % (composer.compressing and friends in most languages)
    ['Compressing {{percent}}%', ['percent'], 'Compressing %1$s%%'],
    // Leading % (Turkish): %% for the literal %, then the argument placeholder
    ['Sıkıştırılıyor %{{percent}}', ['percent'], 'Sıkıştırılıyor %%%1$s'],
    // Percent sign separated by a space
    ['{{percent}} %', ['percent'], '%1$s %%'],
    // Percent mid-text, and several of them
    ['100% of {{name}} ({{percent}}%)', ['name', 'percent'], '100%% of %1$s (%2$s%%)'],
    // Two literal percents stay two percents
    ['100%% {{name}}', ['name'], '100%%%% %1$s'],
    // count is %n$d, everything else %n$s
    ['{{count}} chosen at {{percent}}%', ['count', 'percent'], '%1$d chosen at %2$s%%'],
    // A plural form that leaves the placeholder out in some language is still formatted
    // with the key's arguments, so its literal % is doubled too
    ['100% sure', ['count'], '100%% sure'],
  ];
  for (const [text, order, generated] of cases) {
    assert.equal(androidFormat(text, order), generated, text);
    assert.equal(javaFormat(generated, sampleArgs(order)), expectedText(text), text);
  }
});

test('strings without arguments keep a literal % untouched', () => {
  // Fetched with getString(id) and no format args, so %% would be shown literally.
  assert.equal(androidFormat('100% done', []), '100% done');
  assert.equal(androidFormat("it's 100% & <done>", []), "it\\'s 100% &amp; &lt;done>");
});

test('XML escaping does not disturb the % doubling', () => {
  const generated = androidFormat("Tom & Jerry's {{name}}: 100%", ['name']);
  assert.equal(generated, "Tom &amp; Jerry\\'s %1$s: 100%%");
  assert.equal(
    javaFormat(xmlUnescape(generated), sampleArgs(['name'])),
    expectedText("Tom & Jerry's {{name}}: 100%")
  );
});

// The generated resources, per language, as "name|kind|quantity" -> raw XML text.
const flatByLang = new Map();
const generatedByLang = new Map();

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

/** The entries a locale's strings must produce, keyed like the parser below keys the XML. */
function expectedEntries(strings) {
  const entries = new Map();
  for (const [key, { plural, forms }] of grouped(strings)) {
    const name = androidName(key);
    if (plural) {
      for (const [form, value] of Object.entries(forms))
        if (form !== 'value') entries.set(`${name}|plurals|${form}`, value);
      if (forms.value !== undefined) entries.set(`${name}|string|`, forms.value);
    } else {
      entries.set(`${name}|string|`, forms.value);
    }
  }
  return entries;
}

function parseStringsXml(xml, file) {
  assert.ok(xml.startsWith('<?xml version="1.0" encoding="utf-8"?>'), `${file}: XML prolog`);
  const entries = new Map();
  const add = (key, value) => {
    assert.ok(!entries.has(key), `${file}: duplicate "${key}"`);
    assert.doesNotMatch(value, /&(?!(?:amp|lt);)/, `${file}: unescaped & in "${key}"`);
    entries.set(key, value);
  };
  for (const [, name, value] of xml.matchAll(/<string name="([^"]+)">([^<]*)<\/string>/g))
    add(`${name}|string|`, value);
  for (const [, name, body] of xml.matchAll(/<plurals name="([^"]+)">([\s\S]*?)<\/plurals>/g))
    for (const [, quantity, value] of body.matchAll(/<item quantity="([^"]+)">([^<]*)<\/item>/g))
      add(`${name}|plurals|${quantity}`, value);
  return entries;
}

before(() => {
  execFileSync(process.execPath, [join(root, 'scripts', 'build.mjs')], { encoding: 'utf8' });
  for (const file of readdirSync(join(root, 'locales')).filter((f) => f.endsWith('.json'))) {
    const lang = file.replace('.json', '');
    flatByLang.set(
      lang,
      Object.fromEntries(flatten(JSON.parse(readFileSync(join(root, 'locales', file), 'utf8'))))
    );
  }
  const androidDir = join(root, 'dist', 'android');
  for (const dir of readdirSync(androidDir)) {
    if (dir !== 'values' && !dir.startsWith('values-')) continue;
    const file = join(androidDir, dir, 'strings.xml');
    if (!existsSync(file)) continue;
    const lang =
      dir === 'values'
        ? SOURCE
        : dir.slice('values-'.length).replace(/^b\+/, '').replaceAll('+', '-');
    generatedByLang.set(lang, parseStringsXml(readFileSync(file, 'utf8'), file));
  }
  assert.ok(generatedByLang.size >= flatByLang.size, 'generated strings for every locale');
});

/** Source argument order per Android name, from the English (source) strings. */
const orderByName = new Map(
  [...grouped(flatByLang.get(SOURCE)).entries()].map(([base, { forms }]) => [
    androidName(base),
    [...new Set(Object.values(forms).flatMap(placeholdersInOrder))],
  ])
);

function formattedGenerated(lang, entry) {
  const [name] = entry.split('|');
  const order = orderByName.get(name);
  assert.ok(order, `${lang}: "${entry}" has no source key`);
  const plain = xmlUnescape(generatedByLang.get(lang).get(entry));
  return order.length ? javaFormat(plain, sampleArgs(order)) : plain;
}

test('every generated Android string in every locale formats with sample arguments', () => {
  let percentStrings = 0;
  for (const [lang, strings] of flatByLang) {
    const expected = expectedEntries(strings);
    const generated = generatedByLang.get(lang);
    assert.ok(generated, `${lang}: no generated strings.xml`);
    assert.deepEqual(
      [...generated.keys()].sort(),
      [...expected.keys()].sort(),
      `${lang}: generated entries differ from the locale's strings`
    );
    for (const [entry, text] of expected) {
      const [name] = entry.split('|');
      const order = orderByName.get(name);
      if (text.includes('%') && order.length) percentStrings++;
      let formatted;
      try {
        formatted = formattedGenerated(lang, entry);
      } catch (error) {
        error.message = `${lang} "${entry}" (${generated.get(entry)}): ${error.message}`;
        throw error;
      }
      // Argument-bearing strings go through the Formatter; the rest are shown as written.
      assert.equal(formatted, order.length ? expectedText(text) : text, `${lang} "${entry}"`);
    }
  }
  // The three percent keys in every locale must be among them.
  assert.ok(percentStrings >= 3 * flatByLang.size, `${percentStrings} percent strings formatted`);
});

test('the percent progress strings format to a real percent in every locale', () => {
  for (const lang of flatByLang.keys()) {
    for (const name of ['composer_compressing', 'update_downloading', 'update_flatpakInstalling']) {
      const formatted = formattedGenerated(lang, `${name}|string|`);
      assert.ok(formatted.includes('37'), `${lang} ${name}: ${formatted}`);
      assert.ok(formatted.includes('%'), `${lang} ${name}: ${formatted}`);
      assert.ok(!formatted.includes('%1'), `${lang} ${name}: placeholder leaked into ${formatted}`);
    }
  }
  assert.equal(formattedGenerated('en', 'composer_compressing|string|'), 'Compressing 37%');
  assert.equal(formattedGenerated('tr', 'composer_compressing|string|'), 'Sıkıştırılıyor %37');
});
