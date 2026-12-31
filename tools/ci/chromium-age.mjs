#!/usr/bin/env node
// Warns when the Chromium in the Linux app is more than one major version behind Chrome's stable
// release. Windows and macOS use the system's web view; on Linux only a Mudrix release updates it.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const STABLE =
  'https://versionhistory.googleapis.com/v1/chrome/platforms/linux/channels/stable/versions?pageSize=1';

const major = (version) => {
  const match = /^(\d+)(\.\d+){3}$/.exec(version ?? '');
  if (!match) throw new Error(`Not a Chromium version: ${version}`);
  return Number(match[1]);
};

export const versionsBehind = (shipped, stable) => Math.max(0, major(stable) - major(shipped));

async function main() {
  const pin = new URL('../../apps/desktop/cef-distribution.json', import.meta.url);
  const shipped = JSON.parse(readFileSync(pin, 'utf8')).chromiumVersion;
  const res = await fetch(STABLE);
  if (!res.ok) throw new Error(`Chrome's version list answered ${res.status}`);
  const stable = (await res.json()).versions?.[0]?.version;
  const behind = versionsBehind(shipped, stable);
  const text = `The Linux app has Chromium ${shipped}, Chrome's stable version is ${stable} (${behind} major versions apart).`;
  console.log(behind > 1 ? `::warning title=Chromium is out of date::${text}` : text);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) await main();
