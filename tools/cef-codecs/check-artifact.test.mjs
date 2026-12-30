import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { REQUIRED_ARTIFACT_FILES, checkArtifact } from './check-artifact.mjs';

function fakeArtifact(t) {
  const dir = mkdtempSync(join(tmpdir(), 'mudrix-cef-artifact-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'bin'));
  mkdirSync(join(dir, 'lib/mudrix/locales'), { recursive: true });
  writeFileSync(join(dir, 'bin/mudrix-desktop'), 'fake binary');
  chmodSync(join(dir, 'bin/mudrix-desktop'), 0o755);
  for (const name of REQUIRED_ARTIFACT_FILES) {
    writeFileSync(join(dir, 'lib/mudrix', name), name === 'libcef.so' ? 'fake libcef' : 'x');
  }
  return dir;
}

test('a complete artifact passes and reports the libcef hash', (t) => {
  const result = checkArtifact(fakeArtifact(t));
  assert.equal(result.ok, true);
  assert.match(result.libcefSha256, /^[0-9a-f]{64}$/);
  assert.deepEqual(result.missing, []);
});

test('a missing runtime file and a hash mismatch both fail', (t) => {
  const dir = fakeArtifact(t);
  const missing = checkArtifact(dir, { expectedLibcefSha256: '0'.repeat(64) });
  assert.equal(missing.ok, false);
  assert.match(missing.problems.join(' '), /sha256 is/);

  const emptyDir = mkdtempSync(join(tmpdir(), 'mudrix-cef-empty-'));
  t.after(() => rmSync(emptyDir, { recursive: true, force: true }));
  const empty = checkArtifact(emptyDir);
  assert.equal(empty.ok, false);
  assert.ok(empty.missing.includes('libcef.so'));
});
