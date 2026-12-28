import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  shouldStartWindowDrag,
  shouldToggleWindowMaximize,
  titleBarDragHandling,
  type TitleBarDragHandling,
  type TitleBarMouseEventLike,
} from '../src/bridge/windowControlsStyle.ts';

/**
 * #480: exactly one drag path may handle a gesture. These tests drive the
 * production predicates with DOM-shaped fake events (the node harness has no
 * DOM) and model Tauri's injected `drag.js` by its contract — it acts only
 * when the header carries `data-tauri-drag-region` — using the attribute
 * presence the production `titleBarDragHandling` decides.
 */

interface FakeGesture {
  type: 'mousedown' | 'dblclick';
  button: number;
  detail: number;
  interactive: boolean;
}

function eventOf(gesture: FakeGesture): TitleBarMouseEventLike {
  return {
    button: gesture.button,
    detail: gesture.detail,
    target: {
      closest: (selector: string) =>
        gesture.interactive && selector.includes('button') ? {} : null,
    },
  };
}

/** One startDragging / toggleMaximize per gesture, from whichever path is wired. */
function dispatch(handling: TitleBarDragHandling, gestures: FakeGesture[]): string[] {
  const calls: string[] = [];
  for (const gesture of gestures) {
    const event = eventOf(gesture);
    if (handling.dragRegionAttribute) {
      // Injected drag.js: mousedown starts a drag, dblclick toggles maximize.
      if (gesture.type === 'mousedown' && gesture.button === 0 && gesture.detail === 1) {
        calls.push('injected:startDragging');
      }
      if (gesture.type === 'dblclick') calls.push('injected:toggleMaximize');
    }
    if (!handling.manual) continue;
    // React manual handlers in TitleBar, via the production predicates.
    if (gesture.type === 'mousedown' && shouldStartWindowDrag(event)) {
      calls.push('manual:startDragging');
    }
    if (gesture.type === 'dblclick' && shouldToggleWindowMaximize(event)) {
      calls.push('manual:toggleMaximize');
    }
  }
  return calls;
}

const singleClick: FakeGesture[] = [
  { type: 'mousedown', button: 0, detail: 1, interactive: false },
];
const doubleClick: FakeGesture[] = [
  { type: 'mousedown', button: 0, detail: 1, interactive: false },
  { type: 'mousedown', button: 0, detail: 2, interactive: false },
  { type: 'dblclick', button: 0, detail: 2, interactive: false },
];

test('Linux X11 wires only the manual handlers, with no drag-region attribute (#480)', () => {
  assert.deepEqual(titleBarDragHandling(true, 'linux', false), {
    manual: true,
    dragRegionAttribute: false,
  });
});

test('Wayland (both frames), macOS and Windows keep the drag-region attribute and no manual handlers (#480)', () => {
  for (const platform of ['linux', 'mac', 'windows'] as const) {
    assert.deepEqual(
      titleBarDragHandling(true, platform, platform === 'linux'),
      { manual: false, dragRegionAttribute: true },
      platform
    );
  }
  // The browser build keeps the (inert) attribute and attaches no handlers.
  assert.deepEqual(titleBarDragHandling(false, 'linux', false), {
    manual: false,
    dragRegionAttribute: true,
  });
});

test('one press on Linux X11 starts exactly one drag (#480)', () => {
  const handling = titleBarDragHandling(true, 'linux', false);
  assert.deepEqual(dispatch(handling, singleClick), ['manual:startDragging']);
});

test('a double-click on Linux X11 drags once and toggles maximize exactly once (#480)', () => {
  const handling = titleBarDragHandling(true, 'linux', false);
  assert.deepEqual(dispatch(handling, doubleClick), [
    'manual:startDragging',
    'manual:toggleMaximize',
  ]);
});

test('off X11 the injected drag-region handling is the single path (#480)', () => {
  for (const handling of [
    titleBarDragHandling(true, 'linux', true),
    titleBarDragHandling(true, 'mac', false),
    titleBarDragHandling(true, 'windows', false),
  ]) {
    assert.deepEqual(dispatch(handling, singleClick), ['injected:startDragging']);
    assert.deepEqual(dispatch(handling, doubleClick), [
      'injected:startDragging',
      'injected:toggleMaximize',
    ]);
  }
});

test('manual predicates ignore controls inside the title bar and non-primary presses (#480)', () => {
  const handling = titleBarDragHandling(true, 'linux', false);
  const onControl: FakeGesture[] = [
    { type: 'mousedown', button: 0, detail: 1, interactive: true },
    { type: 'dblclick', button: 0, detail: 2, interactive: true },
  ];
  assert.deepEqual(dispatch(handling, onControl), []);

  const rightPress: FakeGesture[] = [
    { type: 'mousedown', button: 2, detail: 1, interactive: false },
  ];
  assert.deepEqual(dispatch(handling, rightPress), []);
});
