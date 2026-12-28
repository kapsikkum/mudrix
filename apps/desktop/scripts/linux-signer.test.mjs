// Tests for linux-signer.mjs, the helpers package-linux.mjs signs the deb/rpm updater
// bundles with: run with `node --test apps/desktop/scripts/linux-signer.test.mjs`.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { assertSignatureVersion, signatureVersion, signerSignArgs } from './linux-signer.mjs';

const VERSION = '26.12.22-next.2';

/** A `.sig` file as `tauri signer sign` writes it: base64 of the whole minisign text. */
function sigFile(trustedComment) {
  const text = [
    'untrusted comment: signature from tauri secret key',
    'RUQzOTk5AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
    `trusted comment: ${trustedComment}`,
    'NQUFlAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=',
    '',
  ].join('\n');
  return Buffer.from(text, 'utf8').toString('base64');
}

test('signerSignArgs passes --app-version for the package being signed', () => {
  const args = signerSignArgs(
    'target/release/bundle/deb/Mudrix_26.12.22-next.2_amd64.deb',
    VERSION
  );
  assert.deepEqual(args.slice(0, 7), [
    'exec',
    '-w',
    '@mudrix/desktop',
    '--',
    'tauri',
    'signer',
    'sign',
  ]);
  const flag = args.indexOf('--app-version');
  assert.notEqual(flag, -1);
  assert.equal(args[flag + 1], VERSION);
  assert.match(args[flag + 2], /Mudrix_26\.12\.22-next\.2_amd64\.deb$/);
});

test('signatureVersion reads the trusted comment version out of a .sig file', () => {
  const sig = sigFile(`timestamp:1798482423\tfile:Mudrix_x_amd64.deb\tversion:${VERSION}`);
  assert.equal(signatureVersion(sig), VERSION);
  // A plain (unencoded) minisign text names it the same way.
  const decoded = Buffer.from(sig, 'base64').toString('utf8');
  assert.equal(signatureVersion(decoded), VERSION);
  // No version in the trusted comment: hand signing without --app-version lands here.
  assert.equal(signatureVersion(sigFile('timestamp:1798482423\tfile:Mudrix_x_amd64.deb')), null);
});

test('assertSignatureVersion accepts only an exact version match', () => {
  const good = sigFile(`timestamp:1798482423\tfile:x.deb\tversion:${VERSION}`);
  assert.equal(assertSignatureVersion(good, VERSION, 'x.deb'), VERSION);
  // A different release's signature must not ship under this version.
  assert.throws(
    () => assertSignatureVersion(good, '26.12.22', 'x.deb'),
    /names version 26\.12\.22-next\.2, not 26\.12\.22/
  );
  assert.throws(
    () => assertSignatureVersion(sigFile('timestamp:1798482423\tfile:x.deb'), VERSION, 'x.deb'),
    /names version \(none\)/
  );
});

test('package-linux.mjs signs through the --app-version helper and asserts the result', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const source = readFileSync(join(here, 'package-linux.mjs'), 'utf8');
  assert.match(source, /signerSignArgs\(file, version\)/);
  assert.match(
    source,
    /assertSignatureVersion\(readFileSync\(`\$\{file\}\.sig`, 'utf8'\), version, file\)/
  );
});
