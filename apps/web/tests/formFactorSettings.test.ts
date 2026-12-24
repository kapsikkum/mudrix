import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FORM_FACTOR_SETTINGS_TYPE,
  UPSTREAM_FORM_FACTOR_SETTINGS_TYPE,
  combineFormFactor,
  mergeFormFactorForWrite,
  pickFormFactorContent,
  splitFormFactor,
} from '../src/client/formFactorSettings.ts';

test('web and desktop share the desktop event', () => {
  assert.equal(FORM_FACTOR_SETTINGS_TYPE, 'io.github.kapsikkum.mudrix.settings.desktop');
  assert.equal(UPSTREAM_FORM_FACTOR_SETTINGS_TYPE, 'org.wizardchat.settings.desktop');
});

test('form factor settings are split from the account-wide ones', () => {
  const { account, formFactor } = splitFormFactor({
    theme: 'dark',
    preferences: { chatDensity: 'compact', markdown: true, uiDensity: 'spacious' },
  });
  assert.deepEqual(account, { theme: 'dark', preferences: { markdown: true } });
  assert.deepEqual(formFactor, { chatDensity: 'compact', uiDensity: 'spacious' });
});

test("the form factor's settings replace the account-wide copies", () => {
  const account = { preferences: { chatDensity: 'default', groupImages: false, markdown: true } };
  const combined = combineFormFactor(account, { chatDensity: 'compact', markdown: false });
  // Only form factor settings come from the form factor event
  assert.deepEqual(combined.preferences, {
    chatDensity: 'compact',
    groupImages: false,
    markdown: true,
  });
  // Not saved for this form factor yet: the account-wide copy still counts
  assert.equal(combineFormFactor(account, undefined), account);
});

test("the upstream base's form factor event counts only until Mudrix has saved settings", () => {
  const upstream = { chatDensity: 'compact' };
  const own = { preferences: { chatDensity: 'spacious' } };
  const onlyUpstream = { [UPSTREAM_FORM_FACTOR_SETTINGS_TYPE]: upstream };
  assert.equal(pickFormFactorContent(onlyUpstream, false), upstream);
  assert.equal(pickFormFactorContent(onlyUpstream, true), undefined);
  assert.equal(
    pickFormFactorContent({ ...onlyUpstream, [FORM_FACTOR_SETTINGS_TYPE]: own }, false),
    own
  );
});

test('the first form factor save copies every setting, later ones only what changed', () => {
  const next = { chatDensity: 'compact' as const, chatFontSize: 16 };
  assert.deepEqual(mergeFormFactorForWrite(undefined, next, next, true), {
    preferences: { chatDensity: 'compact', chatFontSize: 16 },
  });
  const stored = { preferences: { chatDensity: 'spacious', chatFontSize: 18 }, unknownKey: 1 };
  assert.deepEqual(
    mergeFormFactorForWrite(stored, next, { chatDensity: 'spacious', chatFontSize: 16 }, false),
    // The font size was not changed here, so another device's newer value is kept
    { preferences: { chatDensity: 'compact', chatFontSize: 18 }, unknownKey: 1 }
  );
});
