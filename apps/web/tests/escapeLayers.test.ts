import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addEscapeLayer, handleEscape, newLayerOrder } from '../src/app/hooks/escapeLayers.ts';

const fakeWindow = () => new EventTarget() as unknown as Window;

function press(win: Window, over: { isComposing?: boolean; defaultPrevented?: boolean } = {}) {
  let prevented = false;
  handleEscape(win, {
    key: 'Escape',
    isComposing: false,
    defaultPrevented: false,
    preventDefault: () => {
      prevented = true;
    },
    ...over,
  });
  return prevented;
}

test('one press closes the topmost layer only', () => {
  const win = fakeWindow();
  const closed: string[] = [];
  const below = newLayerOrder();
  const above = newLayerOrder();
  // Effects of children run first, so the upper layer may register before the lower one
  const removeAbove = addEscapeLayer({ order: above, win, close: () => closed.push('above') });
  const removeBelow = addEscapeLayer({ order: below, win, close: () => closed.push('below') });
  assert.equal(press(win), true);
  assert.deepEqual(closed, ['above']);
  removeAbove();
  press(win);
  assert.deepEqual(closed, ['above', 'below']);
  removeBelow();
  assert.equal(press(win), false);
});

test('a key a field used, or one that ends an input method composition, closes nothing', () => {
  const win = fakeWindow();
  let closed = 0;
  const remove = addEscapeLayer({ order: newLayerOrder(), win, close: () => (closed += 1) });
  press(win, { defaultPrevented: true });
  press(win, { isComposing: true });
  assert.equal(closed, 0);
  remove();
});

test('windows have layers of their own', () => {
  const main = fakeWindow();
  const popup = fakeWindow();
  const closed: string[] = [];
  const a = addEscapeLayer({ order: newLayerOrder(), win: main, close: () => closed.push('main') });
  const b = addEscapeLayer({ order: newLayerOrder(), win: popup, close: () => closed.push('pop') });
  press(main);
  assert.deepEqual(closed, ['main']);
  a();
  b();
});
