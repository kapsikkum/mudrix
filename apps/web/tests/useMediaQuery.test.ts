import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mediaQueryMatches, subscribeMediaQuery } from '../src/app/hooks/useMediaQuery.ts';

type FakeMql = { matches: boolean; handlers: Array<() => void>; fire: (matches: boolean) => void };

const created = new Map<string, FakeMql[]>();

function matchMedia(query: string) {
  const mql: FakeMql & { addEventListener: (type: string, handler: () => void) => void } = {
    matches: false,
    handlers: [],
    addEventListener(type, handler) {
      if (type === 'change') mql.handlers.push(handler);
    },
    fire(matches) {
      mql.matches = matches;
      for (const handler of mql.handlers) handler();
    },
  };
  created.set(query, [...(created.get(query) ?? []), mql]);
  return mql;
}

(globalThis as { window?: unknown }).window = { matchMedia };

const only = (query: string): FakeMql => {
  const list = created.get(query) ?? [];
  assert.equal(list.length, 1);
  return list[0];
};

test('a hundred subscriptions share one matchMedia call and one change handler', () => {
  const query = '(max-width: 100px)';
  const stops = Array.from({ length: 100 }, () => subscribeMediaQuery(query, () => {}));
  for (let i = 0; i < 100; i += 1) mediaQueryMatches(query);
  const mql = only(query);
  assert.equal(mql.handlers.length, 1);
  stops.forEach((stop) => stop());
  subscribeMediaQuery(query, () => {})();
  assert.equal(only(query).handlers.length, 1);
});

test('a change notifies every listener, and the new value is readable by then', () => {
  const query = '(max-width: 200px)';
  const seen: boolean[] = [];
  for (let i = 0; i < 3; i += 1) {
    subscribeMediaQuery(query, () => seen.push(mediaQueryMatches(query)));
  }
  assert.equal(mediaQueryMatches(query), false);
  only(query).fire(true);
  assert.deepEqual(seen, [true, true, true]);
});

test('an unsubscribed listener hears nothing more', () => {
  const query = '(max-width: 300px)';
  let kept = 0;
  let dropped = 0;
  subscribeMediaQuery(query, () => {
    kept += 1;
  });
  const stop = subscribeMediaQuery(query, () => {
    dropped += 1;
  });
  only(query).fire(true);
  stop();
  only(query).fire(false);
  assert.equal(kept, 2);
  assert.equal(dropped, 1);
});

test('queries do not share listeners', () => {
  let a = 0;
  let b = 0;
  subscribeMediaQuery('(max-width: 400px)', () => {
    a += 1;
  });
  subscribeMediaQuery('(max-width: 500px)', () => {
    b += 1;
  });
  only('(max-width: 400px)').fire(true);
  assert.equal(a, 1);
  assert.equal(b, 0);
});
