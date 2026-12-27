// Shared pin/verification for the CEF binary distribution (see docs/CEF_CODECS.md).
//
// Where the distribution comes from today, exactly:
//   apps/desktop/src-tauri/Cargo.toml pins tauri-runtime-cef@98deb1763, whose
//   Cargo.toml pins cef/cef-dll-sys "=152.3.0" (Cargo.lock resolves
//   152.3.0+152.0.6). cef-dll-sys' build.rs derives the CEF version "152.0.6"
//   from that crate version and, when no usable CEF_PATH is provisioned,
//   download-cef 3.0.1 fetches https://cef-builds.spotifycdn.com/index.json,
//   finds cef_binary_152.0.6+g708dc14+chromium-152.0.7977.83_<platform>,
//   downloads its **minimal** file (CefVersion::minimal) — SHA1-verifying the
//   archive bytes against the index at download time — and extracts Release/
//   into <CEF_PATH>/152.0.6/cef_linux_* with an archive.json {type,name,sha1}.
//
// What this module does and does not prove (read before trusting it):
//   - archive.json is a self-reported file inside the distribution directory.
//     Matching it against the pin is metadata consistency, NOT byte validation
//     of a pre-provisioned directory. Official-mode results therefore carry
//     `byteValidated: false`. (Byte validation happens inside download-cef
//     when it performs the download itself, against the index SHA1.)
//   - Custom mode is byte-validated differently: `pin.custom.stagedFilesSha256`
//     is a hash manifest over the distribution files that get built against
//     and staged (see MANIFEST_FILES), generated from the built distribution
//     with `--emit-manifest` and reviewed into the pin. Every manifest file
//     must hash-match. `archiveSha256Provenance` is provenance only — it
//     records the build job's archive hash and is never claimed as verified
//     against the unpacked directory.
//   - Custom mode has ONE canonical distribution path: the directory
//     cef-dll-sys build.rs resolves from $CEF_PATH. --dir /
//     $MUDRIX_CEF_DIST_DIR are accepted only if they resolve to that same
//     directory; they are never proof of what Cargo built on their own.
//     $FLATPAK and $NIX_CEF_BINARY are refused in both modes: build.rs checks
//     env presence (`env::var(..).is_ok()`, empty counts) and FLATPAK forces
//     /usr/lib ignoring CEF_PATH, while NIX_CEF_BINARY substitutes the
//     nixpkgs cef-binary package when the cef dir is missing. Either would
//     silently redirect resolution away from the pinned distribution.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

export const TRUSTED_CEF_DOWNLOAD_URL = 'https://cef-builds.spotifycdn.com';

// Env vars that make cef-dll-sys build.rs resolve a different distribution
// than $CEF_PATH (see header). Presence in either mode is refused.
export const PROVIDER_ENV_VARS = ['FLATPAK', 'NIX_CEF_BINARY'];

// Files cef-dll-sys needs in the distribution dir at build time (cmake wrapper
// inputs) plus the runtime files stage-cef.mjs ships. Mirrors the layout
// download-cef's extract_target_archive produces from the official archive.
export const REQUIRED_DISTRIBUTION_FILES = [
  'libcef.so',
  'libEGL.so',
  'libGLESv2.so',
  'icudtl.dat',
  'resources.pak',
  'chrome_100_percent.pak',
  'chrome_200_percent.pak',
  'locales/en-US.pak',
  'CMakeLists.txt',
  'include/cef_api_versions.h',
];

// Files stage-cef.mjs copies into the shipped artifact (cef-dist).
export const STAGED_FILES = [
  'libcef.so',
  'libEGL.so',
  'libGLESv2.so',
  'libvk_swiftshader.so',
  'libvulkan.so.1',
  'vk_swiftshader_icd.json',
  'icudtl.dat',
  'v8_context_snapshot.bin',
  'resources.pak',
  'chrome_100_percent.pak',
  'chrome_200_percent.pak',
  'chrome-sandbox',
  'locales/en-US.pak',
];

// Byte-trust anchor for custom mode: every file that is built against or
// shipped must hash-match pin.custom.stagedFilesSha256.
export const MANIFEST_FILES = [...new Set([...REQUIRED_DISTRIBUTION_FILES, ...STAGED_FILES])];

export function loadPin(path) {
  const pin = JSON.parse(readFileSync(path, 'utf8'));
  for (const key of ['cefVersion', 'cefBinaryVersion', 'official', 'custom']) {
    if (!(key in pin)) throw new Error(`CEF pin ${path}: missing "${key}"`);
  }
  return pin;
}

// Node arch -> CEF index platform key / cef-dll-sys OsAndArch component.
export function archKey(nodeArch = process.arch) {
  if (nodeArch === 'x64') return 'linux64';
  if (nodeArch === 'arm64') return 'linuxarm64';
  throw new Error(`unsupported arch "${nodeArch}" for a Linux CEF distribution`);
}

export function cefDirName(arch) {
  if (arch === 'linux64') return 'cef_linux_x86_64';
  if (arch === 'linuxarm64') return 'cef_linux_aarch64';
  throw new Error(`unsupported CEF platform "${arch}"`);
}

// build.rs uses env::var(..).is_ok() — presence with any value, even empty,
// redirects resolution. Mirror that here instead of truthiness.
export function rejectProviderEnv(env = process.env) {
  for (const name of PROVIDER_ENV_VARS) {
    if (Object.hasOwn(env, name)) {
      throw new Error(
        `refusing to resolve CEF with ${name} set: cef-dll-sys build.rs would redirect ` +
          `away from $CEF_PATH (FLATPAK forces /usr/lib; NIX_CEF_BINARY installs nixpkgs cef-binary). ` +
          'Unset it so the pinned distribution at $CEF_PATH is the one canonical input.'
      );
    }
  }
}

// download-cef reads CEF_DOWNLOAD_URL; only the Spotify CDN it defaults to is
// trusted. Anything else is refused before cargo or staging can act on it.
export function checkDownloadUrl(env = process.env, { forbid = false } = {}) {
  const url = env.CEF_DOWNLOAD_URL;
  if (forbid && url) {
    throw new Error(
      'CEF_DOWNLOAD_URL is set in custom mode; custom distributions are never downloaded'
    );
  }
  if (url === undefined || url === '') return TRUSTED_CEF_DOWNLOAD_URL;
  const normalized = url.replace(/\/+$/, '');
  if (normalized !== TRUSTED_CEF_DOWNLOAD_URL) {
    throw new Error(
      `refusing CEF_DOWNLOAD_URL=${url}: only ${TRUSTED_CEF_DOWNLOAD_URL} is trusted; ` +
        'provision a pinned distribution directory instead (docs/CEF_CODECS.md)'
    );
  }
  return normalized;
}

// Same resolution cef-dll-sys build.rs 152.3.0 applies to CEF_PATH:
// <base>/<cefVersion> exists -> <base>/<cefVersion>/<cef_linux_*>
// (resolve_from_versioned, even if that dir is still missing — build.rs would
// then download into it, which custom mode must never allow to be reached);
// else <base> itself (direct branch — build.rs downloads instead only when
// check_archive_json fails there, see docs/CEF_CODECS.md).
export function resolveCefDir(base, pin, arch) {
  if (!base) return null;
  const versionedLocation = join(base, pin.cefVersion);
  if (existsSync(versionedLocation)) return join(versionedLocation, cefDirName(arch));
  return base;
}

function canonicalize(path) {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

// The one canonical distribution directory for this env: resolved from
// $CEF_PATH exactly as build.rs resolves it. An explicit candidate (--dir /
// $MUDRIX_CEF_DIST_DIR) is accepted only when it resolves to the same
// directory; otherwise this throws instead of letting two different
// directories be "the distribution" for verify vs. cargo vs. stage.
// Returns null when neither CEF_PATH nor an explicit candidate is given
// (official mode then reports the pinned download instead).
export function canonicalCefDir({ env = process.env, pin, arch, explicitDir = null }) {
  const fromEnv = env.CEF_PATH ? resolveCefDir(env.CEF_PATH, pin, arch) : null;
  if (!explicitDir) return fromEnv;
  const explicit = resolveCefDir(explicitDir, pin, arch);
  if (fromEnv && canonicalize(explicit) !== canonicalize(fromEnv)) {
    throw new Error(
      `explicit CEF directory ${explicit} does not match the canonical $CEF_PATH resolution ` +
        `${fromEnv}: cef-dll-sys/Cargo would use $CEF_PATH, so only that directory counts. ` +
        'Point --dir/$MUDRIX_CEF_DIST_DIR and $CEF_PATH at the same distribution.'
    );
  }
  return fromEnv ?? explicit;
}

export function readArchiveJson(dir) {
  const path = join(dir, 'archive.json');
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, 'utf8'));
}

export function sha256File(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

// Hash manifest for a built distribution directory: the JSON to review into
// pin.custom.stagedFilesSha256. Fails if any manifest file is missing — a
// partial manifest must never be recorded as complete.
export function computeManifest(dir, files = MANIFEST_FILES) {
  const missing = files.filter((name) => !existsSync(join(dir, name)));
  if (missing.length > 0) {
    throw new Error(`cannot emit manifest for ${dir}: missing files: ${missing.join(', ')}`);
  }
  return Object.fromEntries(files.map((name) => [name, sha256File(join(dir, name))]));
}

function requireFiles(dir) {
  const missing = REQUIRED_DISTRIBUTION_FILES.filter((name) => !existsSync(join(dir, name)));
  if (missing.length > 0) {
    throw new Error(`CEF distribution in ${dir} is missing required files: ${missing.join(', ')}`);
  }
  if (!existsSync(join(dir, 'libcef_dll'))) {
    throw new Error(`CEF distribution in ${dir} is missing required directories: libcef_dll`);
  }
}

function checkArchive(archive, expected, what) {
  if (!archive) throw new Error(`${what}: no archive.json in the CEF distribution directory`);
  if (archive.name !== expected.name) {
    throw new Error(`${what}: archive is "${archive.name}", expected "${expected.name}"`);
  }
  if (archive.sha1 !== expected.sha1) {
    throw new Error(`${what}: archive sha1 is "${archive.sha1}", expected "${expected.sha1}"`);
  }
}

// Verify the canonical distribution directory against the pin.
// mode "official": the pinned Spotify minimal distribution (no proprietary
//   codecs). archive.json is checked as metadata only — byteValidated:false.
// mode "custom": a locally/CI-built codec-enabled distribution at the
//   canonical $CEF_PATH resolution; fails closed while the pin (incl. the
//   stagedFilesSha256 manifest) is unfilled or mismatched, and never downloads.
export function verifyDistribution({
  mode,
  explicitDir = null,
  pin,
  arch = archKey(),
  env = process.env,
}) {
  if (mode !== 'official' && mode !== 'custom') {
    throw new Error(`unknown CEF distribution mode "${mode}" (expected "official" or "custom")`);
  }
  rejectProviderEnv(env);
  if (mode === 'custom') {
    checkDownloadUrl(env, { forbid: true });
    if (!env.CEF_PATH) {
      throw new Error(
        'custom CEF mode requires $CEF_PATH as the one canonical distribution path ' +
          '(cef-dll-sys resolves exactly there; --dir/$MUDRIX_CEF_DIST_DIR alone proves nothing about the cargo build)'
      );
    }
  } else {
    checkDownloadUrl(env);
  }
  const dir = canonicalCefDir({ env, pin, arch, explicitDir });
  if (!dir || !statSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
    if (mode === 'custom') {
      throw new Error(
        `custom CEF mode: canonical distribution directory ${dir} does not exist; ` +
          'refusing to let cef-dll-sys build.rs fall back to downloading a different distribution'
      );
    }
    return { mode, dir: null, willDownload: true, byteValidated: false, archiveJsonTrusted: false };
  }
  requireFiles(dir);
  const archive = readArchiveJson(dir);
  if (mode === 'official') {
    const expected = pin.official[arch]?.minimal;
    if (!expected) throw new Error(`no official minimal pin for ${arch}`);
    checkArchive(archive, expected, 'official CEF distribution');
    if (archive.type && archive.type !== 'minimal') {
      throw new Error(`official CEF distribution has type "${archive.type}", expected "minimal"`);
    }
    // Metadata consistency only: archive.json is self-reported by the directory.
    return {
      mode,
      dir,
      arch,
      archive,
      libcefSha256: sha256File(join(dir, 'libcef.so')),
      byteValidated: false,
      archiveJsonTrusted: false,
    };
  }
  const custom = pin.custom;
  const unfilled = [
    ['archiveName', custom.archiveName],
    ['archiveSha1', custom.archiveSha1],
    [
      'archiveSha256Provenance',
      /^[0-9a-f]{64}$/.test(custom.archiveSha256Provenance ?? '')
        ? custom.archiveSha256Provenance
        : null,
    ],
    ...MANIFEST_FILES.map((name) => [
      `stagedFilesSha256.${name}`,
      custom.stagedFilesSha256?.[name] ?? null,
    ]),
  ]
    .filter(([, value]) => !value)
    .map(([key]) => key);
  if (unfilled.length > 0) {
    throw new Error(
      `custom CEF distribution is not pinned (missing: ${unfilled.join(', ')}); ` +
        'build it in CI with the GN flags in the pin, emit the staged manifest ' +
        '(--emit-manifest), and record the hashes first (docs/CEF_CODECS.md)'
    );
  }
  // build.rs check_archive_json extracts the version with
  // ^cef_binary_([^+]+)(\+...)?$ and semver-parses it; a name without that
  // shape fails the cargo build, and a different version prefix would be a
  // different CEF than the pin. Require the pinned prefix up front.
  if (!custom.archiveName.startsWith(`cef_binary_${pin.cefVersion}+`)) {
    throw new Error(
      `custom archiveName "${custom.archiveName}" does not start with "cef_binary_${pin.cefVersion}+": ` +
        'cef-dll-sys check_archive_json would reject or mis-version it'
    );
  }
  // Cross-check only: archive.json is self-reported, never the trust anchor.
  checkArchive(
    archive,
    { name: custom.archiveName, sha1: custom.archiveSha1 },
    'custom CEF distribution'
  );
  const stagedFilesSha256 = {};
  for (const name of MANIFEST_FILES) {
    const actual = sha256File(join(dir, name));
    if (actual !== custom.stagedFilesSha256[name]) {
      throw new Error(
        `custom CEF ${name} sha256 is ${actual}, expected ${custom.stagedFilesSha256[name]} (stagedFilesSha256 manifest)`
      );
    }
    stagedFilesSha256[name] = actual;
  }
  return {
    mode,
    dir,
    arch,
    archive,
    stagedFilesSha256,
    byteValidated: true,
    archiveJsonTrusted: false,
    archiveSha256Provenance: custom.archiveSha256Provenance,
  };
}
