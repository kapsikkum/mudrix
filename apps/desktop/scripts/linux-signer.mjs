// Signing helpers for `package-linux.mjs`: the manual Linux release signer (`tauri signer sign`).
// The desktop updater is configured with `requireSignedVersion`, so it rejects any signature
// whose trusted comment does not name the version being shipped (`MissingSignedVersion`).
// `tauri build` embeds that version itself; hand signing must pass `--app-version` and the
// resulting signature must be checked before the package goes out.
import { resolve } from 'node:path';

/** The `npm exec` argv that signs `file` bound to `version` (the script signs from the repo root). */
export function signerSignArgs(file, version) {
  return [
    'exec',
    '-w',
    '@mudrix/desktop',
    '--',
    'tauri',
    'signer',
    'sign',
    '--app-version',
    version,
    resolve(file),
  ];
}

/**
 * The `version:` named in a signature's trusted comment, or null when it names none.
 * A `.sig` file is the base64 of the whole minisign text (untrusted comment, signature,
 * trusted comment, signature); a plain minisign text is accepted too.
 */
export function signatureVersion(signatureText) {
  const raw = String(signatureText).trim();
  const decoded = Buffer.from(raw.replace(/\s+/g, ''), 'base64').toString('utf8');
  for (const text of [decoded, raw]) {
    const trusted = text.match(/^trusted comment:.*$/m)?.[0];
    const version = (trusted ?? text).match(/(?:^|[\s])version:([^\s]+)/m)?.[1];
    if (version) return version;
  }
  return null;
}

/** Throws unless `signatureText` is a signature bound to exactly `version`. */
export function assertSignatureVersion(signatureText, version, file) {
  const signed = signatureVersion(signatureText);
  if (signed !== version) {
    throw new Error(
      `signature for ${file} names version ${signed ?? '(none)'}, not ${version}: ` +
        'sign with --app-version (the updater requires the signed version to match)'
    );
  }
  return signed;
}
