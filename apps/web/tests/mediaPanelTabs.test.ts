import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mediaPanelTabTarget } from '../src/app/pages/client/mediaPanelTabs.ts';

const COUNT = 3;

test('Left and Right move through the tabs and wrap around', () => {
  assert.equal(mediaPanelTabTarget('ArrowRight', 0, COUNT), 1);
  assert.equal(mediaPanelTabTarget('ArrowRight', 1, COUNT), 2);
  assert.equal(mediaPanelTabTarget('ArrowRight', 2, COUNT), 0);
  assert.equal(mediaPanelTabTarget('ArrowLeft', 0, COUNT), 2);
  assert.equal(mediaPanelTabTarget('ArrowLeft', 2, COUNT), 1);
});

test('Home and End jump to the ends of the tab list', () => {
  assert.equal(mediaPanelTabTarget('Home', 1, COUNT), 0);
  assert.equal(mediaPanelTabTarget('End', 1, COUNT), 2);
});

test('Right-to-left swaps Left and Right', () => {
  assert.equal(mediaPanelTabTarget('ArrowRight', 0, COUNT, true), 2);
  assert.equal(mediaPanelTabTarget('ArrowLeft', 0, COUNT, true), 1);
});

test('other keys and empty lists leave the active tab alone', () => {
  assert.equal(mediaPanelTabTarget('Tab', 1, COUNT), null);
  assert.equal(mediaPanelTabTarget('Enter', 1, COUNT), null);
  assert.equal(mediaPanelTabTarget('ArrowRight', 0, 0), null);
  assert.equal(mediaPanelTabTarget('Home', 0, 0), null);
});

test('modified arrows and IME composition leave the active tab alone', () => {
  for (const modifiers of [
    { ctrlKey: true },
    { altKey: true },
    { metaKey: true },
    { isComposing: true },
  ]) {
    assert.equal(mediaPanelTabTarget('ArrowRight', 0, COUNT, false, modifiers), null);
    assert.equal(mediaPanelTabTarget('ArrowLeft', 0, COUNT, false, modifiers), null);
  }
});
