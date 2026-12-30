// Assembles the files a GitHub release ships from the artifacts of one CI run: the desktop
// installers and updater bundles, the signed Android APK, the unsigned iOS IPA, the Flatpak and
// the Linux tarball and distro packages. It also writes `latest.json` (the feed the desktop
// updater reads) and `SHA256SUMS`. `release.yml` calls it with the artifacts of the tag run;
// RELEASING.md describes how to run it by hand.
//
// Usage:
//   node tools/ci/assemble-release.mjs --artifacts <dir> --out <dir> --version 26.12.5 \
//     [--tag v26.12.5] [--repo owner/name] [--prerelease] [--without macos,ios] [--dry-run]
//
// `--artifacts` is the tree `actions/download-artifact` writes: one directory per artifact name.
// Every input is found by file name, so the layout inside an artifact does not matter. A missing
// input is an error: a release is never published with a hole in it. Only the Mac and iPhone builds can
// be left out, by name with `--without`: they are added to the release later. `--dry-run` prints the plan
// without writing or hashing.
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { basename, join, resolve } from 'node:path';

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? undefined : args[i + 1];
};
const has = (name) => args.includes(name);

const version = (flag('--version') ?? '').replace(/^v/, '');
const tag = flag('--tag') ?? `v${version}`;
const repo = flag('--repo') ?? 'kapsikkum/mudrix';
const artifacts = flag('--artifacts');
const out = flag('--out');
const dryRun = has('--dry-run');
const without = (flag('--without') ?? '').split(',').filter(Boolean);
const unknown = without.filter((name) => name !== 'macos' && name !== 'ios');
if (unknown.length > 0) {
  console.error(`--without only takes macos and ios, not ${unknown.join(', ')}`);
  process.exit(1);
}
// A pre-release tag carries a suffix (26.12.6-next.1). WiX only takes numeric versions and deb/rpm
// reject a '-' in the version, so those three are left out, as RELEASING.md says.
const prerelease = has('--prerelease') || version.includes('-');

if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z]+(\.[0-9A-Za-z]+)*)?$/.test(version)) {
  console.error(`"${version}" is not a version`);
  process.exit(1);
}
if (!artifacts || !out) {
  console.error('usage: assemble-release.mjs --artifacts <dir> --out <dir> --version <v>');
  process.exit(1);
}
if (!existsSync(artifacts)) {
  console.error(`no artifact directory at ${artifacts}`);
  process.exit(1);
}

/** Every file under `artifacts`, keyed by base name (the first one wins). */
function index(root) {
  const files = new Map();
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (!files.has(entry.name)) files.set(entry.name, path);
    }
  };
  walk(root);
  return files;
}

const find = (files, ...names) => {
  for (const name of names) {
    const path = typeof name === 'string' ? files.get(name) : undefined;
    if (path) return path;
  }
  return undefined;
};
const findMatching = (files, test) => [...files].find(([name]) => test(name))?.[1];

const files = index(resolve(artifacts));

/**
 * The release's files. `name` is the name on the release page; `required` says whether its
 * absence fails the run. `stableOnly` files never ship on a pre-release, even when a build
 * produced one. `signature` marks the updater bundle whose `.sig` goes into latest.json,
 * next to the platform that updates from it.
 */
const wanted = [
  {
    name: `Mudrix_${version}_x64-setup.exe`,
    sources: [`Mudrix_${version}_x64-setup.exe`],
    required: true,
  },
  {
    name: `Mudrix_${version}_x64_en-US.msi`,
    sources: [`Mudrix_${version}_x64_en-US.msi`],
    required: true,
    stableOnly: true,
  },
  {
    name: `Mudrix_${version}_aarch64.dmg`,
    sources: [`Mudrix_${version}_aarch64.dmg`],
    required: true,
    platform: 'macos',
  },
  {
    name: `Mudrix.app.tar.gz`,
    sources: ['Mudrix.app.tar.gz'],
    required: true,
    platform: 'macos',
  },
  {
    name: `Mudrix_${version}_amd64.AppImage`,
    sources: [`Mudrix_${version}_amd64.AppImage`],
    required: true,
  },
  {
    name: `Mudrix_${version}_amd64.deb`,
    sources: [`Mudrix_${version}_amd64.deb`],
    required: true,
    stableOnly: true,
  },
  {
    // `match` picks the file: the Fedora release in its name follows `fedora:latest` (fc45, fc46,
    // ...), so the release ships it under the base name the packager gave it.
    name: `mudrix-${version}-1.fcNN.x86_64.rpm`,
    sources: [],
    match: (name) => /^mudrix-\d+\.\d+\.\d+-[0-9.]+\.fc\d+\.x86_64\.rpm$/.test(name),
    nameFromPath: true,
    required: true,
    stableOnly: true,
  },
  {
    name: `mudrix-${version}-linux-x86_64.tar.gz`,
    sources: [`mudrix-${version}-linux-x86_64.tar.gz`],
    match: (name) => /^mudrix-\d+\.\d+\.\d+-linux-x86_64\.tar\.gz$/.test(name),
    required: true,
  },
  {
    // Filled in for the tarball above by packaging/ci/make-linux-tarball.mjs and published with
    // every release, next to that tarball (packaging/aur/mudrix-bin/PKGBUILD, RELEASING.md).
    name: 'PKGBUILD',
    sources: ['PKGBUILD'],
    required: true,
  },
  {
    name: 'mudrix.spec',
    sources: ['mudrix.spec'],
    required: true,
  },
  {
    name: `Mudrix-${version}-release.apk`,
    sources: [`Mudrix-${version}-release.apk`],
    required: true,
  },
  {
    name: 'Mudrix-unsigned.ipa',
    sources: ['Mudrix-unsigned.ipa'],
    required: true,
    platform: 'ios',
  },
  {
    name: `mudrix-${version}.flatpak`,
    sources: [`mudrix-${version}.flatpak`, 'mudrix.flatpak'],
    match: (name) => name.endsWith('.flatpak'),
    required: true,
  },
];

const plan = [];
const missing = [];
for (const item of wanted) {
  // A pre-release never ships the stable-only msi/deb/rpm, even if a build produced one.
  if (prerelease && item.stableOnly) continue;
  if (without.includes(item.platform)) continue;
  const path =
    find(files, ...item.sources) ?? (item.match ? findMatching(files, item.match) : undefined);
  if (!path) {
    if (item.required) missing.push(item.name);
    continue;
  }
  plan.push({ ...item, path, name: item.nameFromPath ? basename(path) : item.name });
}
if (missing.length > 0) {
  console.error(`missing release file(s): ${missing.join(', ')}`);
  console.error(`artifact directory: ${resolve(artifacts)}`);
  console.error(`files found: ${[...files.keys()].sort().join(', ')}`);
  process.exit(1);
}

/**
 * The updater signature for `path`. On macOS the `.sig` sits beside the bundle, but the Windows and
 * Linux signers upload theirs in a separate `mudrix-desktop-updater-*` artifact, so look the file up
 * by name anywhere in the tree.
 */
function signatureFor(path) {
  const sig = files.get(`${basename(path)}.sig`);
  if (!sig) return null;
  const text = readFileSync(sig, 'utf8').trim();
  return text === '' ? null : text;
}

// No linux-x86_64-deb/-rpm entries: the feed's only Linux bundle is the AppImage, and the
// desktop app treats deb/rpm installs as Manual (they open the release instead of downloading
// the wrong-format AppImage); pre-releases ship no deb/rpm to point such entries at anyway.
const updater = {
  'windows-x86_64': plan.find((item) => item.name.endsWith('-setup.exe')),
  'darwin-aarch64': plan.find((item) => item.name === 'Mudrix.app.tar.gz'),
  'linux-x86_64': plan.find((item) => item.name.endsWith('.AppImage')),
};

const latest = {
  version,
  notes: `Mudrix ${version}`,
  pub_date: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
  platforms: {},
};
if (without.includes('macos')) delete updater['darwin-aarch64'];
const failures = [];
for (const [platform, item] of Object.entries(updater)) {
  if (!item) {
    failures.push(`no updater bundle for ${platform}`);
    continue;
  }
  const signature = signatureFor(item.path);
  if (!signature) {
    failures.push(`no signature next to ${item.name}`);
    continue;
  }
  latest.platforms[platform] = {
    signature,
    url: `https://github.com/${repo}/releases/download/${tag}/${encodeURIComponent(item.name)}`,
  };
}
if (failures.length > 0) {
  console.error(`updater bundles are not signed: ${failures.join('; ')}`);
  process.exit(1);
}

if (dryRun) {
  for (const item of plan) console.log(`would ship ${item.name}  <- ${item.path}`);
  console.log(`would ship latest.json (${Object.keys(latest.platforms).join(', ')})`);
  console.log('would ship SHA256SUMS');
  process.exit(0);
}

mkdirSync(out, { recursive: true });
const shipped = [];
for (const item of plan) {
  if (basename(item.path) !== item.name && existsSync(join(out, item.name))) {
    console.error(`refusing to overwrite ${join(out, item.name)}`);
    process.exit(1);
  }
  copyFileSync(item.path, join(out, item.name));
  shipped.push(item.name);
}
// Every release ships its latest.json, pre-releases included. A stable tag's feed is the one
// the updater reads at releases/latest/download/latest.json, and GitHub's "latest" ignores
// pre-releases, so a pre-release's own latest.json (its platform URLs point at its version tag)
// cannot leak into the stable channel; release.yml also copies it onto the rolling `next`
// release, the feed the opt-in pre-release checkbox reads.
writeFileSync(join(out, 'latest.json'), `${JSON.stringify(latest, null, 2)}\n`);
shipped.push('latest.json');

/** `sha256sum` format: the digest, two spaces, the file name. Sorted, so the file is reproducible. */
const sums = shipped
  .sort()
  .map(
    (name) =>
      `${createHash('sha256')
        .update(readFileSync(join(out, name)))
        .digest('hex')}  ${name}`
  )
  .join('\n');
writeFileSync(join(out, 'SHA256SUMS'), `${sums}\n`);

console.log(`assembled ${shipped.length + 1} files in ${resolve(out)}`);
for (const name of [...shipped].sort()) console.log(`  ${name}`);
