#!/usr/bin/env node
// Verify the canonical CEF distribution (the directory cef-dll-sys build.rs
// resolves from $CEF_PATH) against apps/desktop/cef-distribution.json before
// any cargo build or staging touches it. See docs/CEF_CODECS.md.
//
//   node apps/desktop/scripts/verify-cef-distribution.mjs [--mode official|custom]
//        [--dir <path>] [--pin <path>] [--arch linux64|linuxarm64]
//   node apps/desktop/scripts/verify-cef-distribution.mjs --emit-manifest <dir>
//
// Custom mode requires $CEF_PATH (the one canonical path Cargo will use);
// --dir / $MUDRIX_CEF_DIST_DIR are accepted only if they resolve to that same
// directory. $FLATPAK / $NIX_CEF_BINARY / (custom) $CEF_DOWNLOAD_URL are
// refused. Official mode with no provisioned directory reports the pinned
// Spotify-CDN download cef-dll-sys will perform (which SHA1-verifies the
// archive at download time); a pre-provisioned official directory is checked
// as archive.json metadata only (byteValidated:false in the output).
// --emit-manifest prints the stagedFilesSha256 manifest for a built custom
// distribution, to be reviewed into the pin; it verifies nothing by itself.
import { join } from 'node:path';
import {
  archKey,
  computeManifest,
  loadPin,
  TRUSTED_CEF_DOWNLOAD_URL,
  verifyDistribution,
} from './cef-distribution.mjs';

const args = process.argv.slice(2);
const valueOf = (flag) => {
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : undefined;
};

const root = new URL('../../../', import.meta.url).pathname;
const pin = loadPin(valueOf('--pin') ?? join(root, 'apps/desktop/cef-distribution.json'));

const emitDir = valueOf('--emit-manifest');
if (emitDir) {
  console.log(JSON.stringify(computeManifest(emitDir), null, 2));
  process.exit(0);
}

const mode = valueOf('--mode') ?? process.env.MUDRIX_CEF_DIST_MODE ?? 'official';
const arch = valueOf('--arch') ?? archKey();
const explicitDir = valueOf('--dir') ?? process.env.MUDRIX_CEF_DIST_DIR ?? null;

const result = verifyDistribution({ mode, explicitDir, pin, arch, env: process.env });
if (result.willDownload) {
  const minimal = pin.official[arch].minimal;
  console.log(
    JSON.stringify(
      {
        ok: true,
        mode,
        arch,
        willDownload: `${TRUSTED_CEF_DOWNLOAD_URL}/${minimal.name}`,
        sha1: minimal.sha1,
        byteValidated: false,
        note:
          'cef-dll-sys/download-cef will SHA1-verify this archive against the index at download time; ' +
          'official minimal has no proprietary codecs (H.264/AAC); see docs/CEF_CODECS.md',
      },
      null,
      2
    )
  );
} else {
  console.log(JSON.stringify({ ok: true, ...result }, null, 2));
}
