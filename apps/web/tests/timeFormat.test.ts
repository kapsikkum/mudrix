import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatTime, setDisplayFormats } from '../src/util/format.ts';

const AFTERNOON = new Date(2026, 0, 2, 15, 4).getTime();
const twelveHour = (text: string) => /am|pm/i.test(text);

test("'auto' follows the system's 12/24-hour choice when the desktop app reports one", () => {
  setDisplayFormats('auto', 'long', true);
  assert.ok(twelveHour(formatTime(AFTERNOON, 'en-GB')));
  setDisplayFormats('auto', 'long', false);
  assert.ok(!twelveHour(formatTime(AFTERNOON, 'en-US')));
});

test("'auto' is left to the locale when the system doesn't say", () => {
  setDisplayFormats('auto', 'long', null);
  assert.ok(twelveHour(formatTime(AFTERNOON, 'en-US')));
  assert.ok(!twelveHour(formatTime(AFTERNOON, 'en-GB')));
});

test('an explicit time format wins over the system', () => {
  setDisplayFormats('24h', 'long', true);
  assert.ok(!twelveHour(formatTime(AFTERNOON, 'en-US')));
  setDisplayFormats('12h', 'long', false);
  assert.ok(twelveHour(formatTime(AFTERNOON, 'en-GB')));
});
