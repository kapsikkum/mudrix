#!/usr/bin/env node
// Fails when an app names a translation key that packages/i18n/locales/en.json lacks. No compiler
// notices: the app would show the raw key, usually after a merge deleted a key another branch uses.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

// Dotted names that look like keys but are storage keys, event types or host names
const NOT_KEYS = new Set([
  'calendar.google.com',
  'composer.keyboardHeight',
  'composer.pickerTab',
  'integrations.grants',
  'integrations.installed',
  'integrations.repositories',
  'integrations.settings',
  'mobile.twitter.com',
  'room.isVoice',
  'roomList.collapsed',
  'roomList.expanded',
  'settings.mobile',
  'soundboard.settings',
  'voice.cameraPosition',
  'voice.deafened',
  'voice.inputUID',
  'voice.micMuted',
  'voice.outputDevice',
  'voice.outputVolume',
  'whatsNew.seen',
]);

const locale = JSON.parse(readFileSync('packages/i18n/locales/en.json', 'utf8'));
const keys = new Set();
const groups = new Set();
(function walk(node, prefix) {
  for (const [name, value] of Object.entries(node)) {
    const key = prefix + name;
    if (typeof value === 'string') {
      keys.add(key).add(key.replace(/_(zero|one|two|few|many|other)$/, ''));
    } else {
      groups.add(key);
      walk(value, `${key}.`);
    }
  }
})(locale, '');

// Android's own strings use underscores in place of the dots
const androidOnly = new Set(
  [
    ...readFileSync('apps/android/app/src/main/res/values/mudrix_android.xml', 'utf8').matchAll(
      /name="([^"]+)"/g
    ),
  ].map((match) => match[1])
);

const files = execFileSync('git', [
  'ls-files',
  'apps/web/src',
  'apps/ios/Mudrix',
  'apps/ios/MudrixWidgets',
  'apps/android/app/src/main/kotlin',
])
  .toString()
  .split('\n')
  .filter((file) => /\.(tsx?|swift|kt)$/.test(file) && !/\.(test|gen)\./.test(file));

const missing = [];
for (const file of files) {
  readFileSync(file, 'utf8')
    .split('\n')
    .forEach((line, index) => {
      for (const [, key] of line.matchAll(/["'`]([a-zA-Z]\w*(?:\.\w+)+)["'`]/g)) {
        if (!(key.split('.')[0] in locale) || keys.has(key) || groups.has(key)) continue;
        if (NOT_KEYS.has(key) || androidOnly.has(key.replaceAll('.', '_'))) continue;
        missing.push(`${file}:${index + 1}: ${key}`);
      }
    });
}

if (missing.length > 0) {
  console.error(
    `Translation keys missing from packages/i18n/locales/en.json:\n${missing.join('\n')}`
  );
  process.exit(1);
}
console.log(`i18n keys gate: ${keys.size} keys, none missing in ${files.length} files`);
