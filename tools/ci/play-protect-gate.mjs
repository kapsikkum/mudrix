#!/usr/bin/env node
// Fails when an APK declares a permission that makes Google Play Protect refuse to install apps
// downloaded from a browser, chat app or file manager:
// https://developers.google.com/android/play-protect/warning-dev-guidance
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';

const BLOCKED = [
  'BIND_NOTIFICATION_LISTENER_SERVICE',
  'BIND_ACCESSIBILITY_SERVICE',
  'READ_SMS',
  'RECEIVE_SMS',
];

const apks = process.argv.slice(2);
if (apks.length === 0) {
  console.error('usage: play-protect-gate.mjs APK...');
  process.exit(2);
}

const sdk = process.env.ANDROID_HOME;
if (!sdk) {
  console.error('ANDROID_HOME is not set.');
  process.exit(2);
}
const tools = join(sdk, 'build-tools');
const version = process.env.ANDROID_BUILD_TOOLS ?? readdirSync(tools).sort().at(-1);
const aapt2 = join(tools, version, 'aapt2');

let failed = false;
for (const apk of apks) {
  const manifest = execFileSync(aapt2, ['dump', 'xmltree', '--file', 'AndroidManifest.xml', apk], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (!manifest.includes('android.permission.INTERNET')) {
    console.error(`${apk}: could not read the manifest.`);
    failed = true;
    continue;
  }
  const found = BLOCKED.filter((name) => manifest.includes(`"android.permission.${name}"`));
  if (found.length > 0) {
    console.error(`${apk}: Play Protect blocks apps that declare ${found.join(', ')}.`);
    failed = true;
  } else {
    console.log(`${apk}: no permissions that Play Protect blocks.`);
  }
}
process.exit(failed ? 1 : 0);
