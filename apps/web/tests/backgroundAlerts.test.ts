import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  incomingCallMayAlert,
  shouldNotifyReminderInBackground,
  shouldRequestAttentionForIncomingCall,
} from '../src/bridge/backgroundAlerts.ts';

test('reminders alert unless the app is both visible and focused', () => {
  assert.equal(shouldNotifyReminderInBackground(true, true), false);
  assert.equal(shouldNotifyReminderInBackground(true, false), true);
  assert.equal(shouldNotifyReminderInBackground(false, true), true);
  assert.equal(shouldNotifyReminderInBackground(false, false), true);
});

test('a backgrounded desktop window alerts even though the DOM still reports focus', () => {
  // Tauri window behind another app: isAppFocused()/isAppVisible() are false while
  // document.hasFocus() is true. The predicates take the desktop-aware answers, so the
  // reminder still notifies and the incoming call still requests attention.
  assert.equal(shouldNotifyReminderInBackground(false, false), true);
  assert.equal(shouldRequestAttentionForIncomingCall(false), true);
  assert.equal(shouldRequestAttentionForIncomingCall(true), false);
});

test('reminder and incoming-call delivery use the desktop-aware helpers, not document focus', () => {
  const reminder = readFileSync(
    new URL('../src/app/hooks/useReminderDelivery.ts', import.meta.url),
    'utf8'
  );
  assert.match(reminder, /shouldNotifyReminderInBackground\(isAppVisible\(\), isAppFocused\(\)\)/);
  assert.doesNotMatch(reminder, /document\.hasFocus\(\)|document\.hidden/);
  const call = readFileSync(
    new URL('../src/app/features/calls/useIncomingCall.ts', import.meta.url),
    'utf8'
  );
  assert.match(call, /shouldRequestAttentionForIncomingCall\(isAppFocused\(\)\)/);
  assert.doesNotMatch(call, /document\.hasFocus\(\)/);
});

test('a call in a muted room stays quiet, any other room may alert', () => {
  assert.equal(incomingCallMayAlert({ notificationMode: 'mute' }), false);
  assert.equal(incomingCallMayAlert({ notificationMode: 'all' }), true);
  assert.equal(incomingCallMayAlert({ notificationMode: 'mentions' }), true);
  assert.equal(incomingCallMayAlert({}), true);
  assert.equal(incomingCallMayAlert(undefined), true);
});

test('the incoming-call hook gates ringing and attention on the mute check', () => {
  const call = readFileSync(
    new URL('../src/app/features/calls/useIncomingCall.ts', import.meta.url),
    'utf8'
  );
  assert.match(call, /ring && !ui\.incoming\.muted/);
  assert.match(call, /incomingCallMayAlert\(room\) &&\s+shouldRequestAttentionForIncomingCall/);
});
