import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

test('compact profiles render the shared frame/effect layer outside their scrollable content', () => {
  const source = readFileSync(
    new URL('../src/app/features/profile/UserProfilePopup.tsx', import.meta.url),
    'utf8'
  );
  const compact = source.slice(
    source.indexOf('if (!showFull)'),
    source.indexOf('key="full-profile-modal"')
  );
  assert.match(compact, /\{cosmetics\}\s*<div className=\{css\.popoverInner\}[^>]*>/);
  assert.match(compact, /<DecoratedAvatar decoration=\{extFields\?\.avatarDecoration/);
});

test('compact profiles show the bio, mutual summary and a way to the full profile', () => {
  const source = readFileSync(
    new URL('../src/app/features/profile/UserProfilePopup.tsx', import.meta.url),
    'utf8'
  );
  const compact = source.slice(
    source.indexOf('if (!showFull)'),
    source.indexOf('key="full-profile-modal"')
  );
  assert.match(compact, /\{bio\}/);
  assert.match(source, /<ExpandableBio[\s\S]*onViewFull=\{\(\) => setBioOpen\(true\)\}/);
  assert.match(compact, /mutualSummary/);
  assert.match(compact, /profile\.viewFullProfile/);
});
