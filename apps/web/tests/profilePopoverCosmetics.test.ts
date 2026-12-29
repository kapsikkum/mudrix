import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

test('compact profiles render the shared frame/effect layer outside their scrollable content', () => {
  const card = readFileSync(
    new URL('../src/app/features/profile/ProfilePopoverCard.tsx', import.meta.url),
    'utf8'
  );
  assert.match(card, /<ProfileCardCosmetics[^>]*\/>\s*<div\s+className=\{css\.popoverInner\}/);
  assert.match(card, /<DecoratedAvatar decoration=\{fields\?\.avatarDecoration/);
  for (const file of ['UserProfilePopup', 'ProfilePreview']) {
    const source = readFileSync(
      new URL(`../src/app/features/profile/${file}.tsx`, import.meta.url),
      'utf8'
    );
    assert.match(source, /<ProfilePopoverCard\s/);
  }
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
