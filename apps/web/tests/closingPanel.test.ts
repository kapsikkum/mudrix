import assert from 'node:assert/strict';
import { test } from 'node:test';
import { closingDelayMs, reducedMotionNow } from '../src/app/hooks/useClosingPanel.ts';

test('the closing phase lasts its full slide-out normally', () => {
  assert.equal(closingDelayMs(220, false), 220);
});

test('with reduced motion there is no closing phase: the panel and scrim go at once', () => {
  assert.equal(closingDelayMs(220, true), 0);
});

function fakeDoc({
  reduceClass = false,
  systemReduces = false,
}: { reduceClass?: boolean; systemReduces?: boolean } = {}) {
  return {
    documentElement: {
      classList: { contains: (c: string) => reduceClass && c === 'reduce-motion' },
    },
    defaultView: {
      matchMedia: (query: string) => ({
        matches: systemReduces && query === '(prefers-reduced-motion: reduce)',
      }),
    },
  } as unknown as Document;
}

test('reduced motion is read from the app class or the OS setting', () => {
  assert.equal(reducedMotionNow(fakeDoc()), false);
  assert.equal(reducedMotionNow(fakeDoc({ reduceClass: true })), true);
  assert.equal(reducedMotionNow(fakeDoc({ systemReduces: true })), true);
});
