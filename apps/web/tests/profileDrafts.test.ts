import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { EMPTY_PROFILE_FIELDS, type ExtendedProfileFields } from '../src/util/profileFields.ts';
import {
  extendedDraftFromFields,
  mergeAccentDraft,
  mergeExtendedDraft,
} from '../src/util/profileDrafts.ts';

function fields(patch: Partial<ExtendedProfileFields> = {}): ExtendedProfileFields {
  return {
    ...EMPTY_PROFILE_FIELDS,
    bio: 'old bio',
    pronouns: ['she/her'],
    timezone: 'UTC',
    ...patch,
  };
}

test('first load seeds every draft from the fields', () => {
  const seeded = extendedDraftFromFields(fields());
  assert.deepEqual(seeded, { bio: 'old bio', pronouns: 'she/her', timezone: 'UTC' });
});

test('editing bio then applying a banner keeps the bio draft across the refetch', () => {
  const prev = fields();
  // Banner save changes only the banner on the server; the refetch returns the same bio.
  const next = { ...prev, bannerMxc: 'mxc://example.org/banner' };
  const merged = mergeExtendedDraft(prev, next, {
    bio: 'my new bio',
    pronouns: 'she/her',
    timezone: 'UTC',
  });
  assert.equal(merged.bio, 'my new bio');
});

test('dirty pronouns/timezone drafts survive a refetch; clean fields follow the server', () => {
  const prev = fields();
  const next = fields({ bio: 'bio changed elsewhere', timezone: 'Europe/Paris' });
  const merged = mergeExtendedDraft(prev, next, {
    bio: 'old bio',
    pronouns: 'they/them',
    timezone: 'America/New_York',
  });
  assert.equal(merged.bio, 'bio changed elsewhere');
  assert.equal(merged.pronouns, 'they/them');
  assert.equal(merged.timezone, 'America/New_York');
});

test('an edited accent survives a refetch, a clean one follows the server', () => {
  assert.equal(mergeAccentDraft('#112233', '#112233', '#445566'), '#445566');
  // '#123' is the previous server accent, so it counts as untouched
  assert.equal(mergeAccentDraft('#112233', '#aabbcc', '#123'), '#aabbcc');
  assert.equal(mergeAccentDraft(null, null, 'not-a-colour'), 'not-a-colour');
});

test('both editors seed only on first load/account change and merge on refetch', () => {
  const ext = readFileSync(
    new URL('../src/app/features/settings/account/ExtendedProfile.tsx', import.meta.url),
    'utf8'
  );
  assert.match(ext, /seededForRef/);
  assert.match(ext, /mergeExtendedDraft\(prevFields, fields, draftRef\.current\)/);
  assert.doesNotMatch(ext, /setBio\(fields\.bio\)/);
  const style = readFileSync(
    new URL('../src/app/features/settings/account/ProfileStyle.tsx', import.meta.url),
    'utf8'
  );
  assert.match(style, /seededForRef/);
  assert.match(style, /mergeAccentDraft\(prevFields\.accent, fields\.accent, accentRef\.current\)/);
});
