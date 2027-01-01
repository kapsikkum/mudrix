import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  isComboboxKeyTarget,
  isDirectKeyTarget,
  isRowActivationKey,
  shortcutKey,
} from '../src/app/features/keyboardShortcuts/keyEvents.ts';

// Minimal stand-in for a DOM element: just enough `closest()` for the
// combobox selector the helper queries. Walks self + ancestors like the DOM.
class FakeEl {
  tag: string;
  role: string | null;
  parent: FakeEl | null;
  dataset: Record<string, string>;

  constructor(
    tag: string,
    role: string | null = null,
    parent: FakeEl | null = null,
    dataset: Record<string, string> = {}
  ) {
    this.tag = tag;
    this.role = role;
    this.parent = parent;
    this.dataset = dataset;
  }

  closest(selector: string): FakeEl | null {
    if (selector === '[role="combobox"]' && this.role === 'combobox') return this;
    return this.parent?.closest(selector) ?? null;
  }
}

function keyEvent(key: string, target: unknown, currentTarget: unknown) {
  return { key, target, currentTarget };
}

test('Enter and Space directly on a row activate it', () => {
  const row = new FakeEl('div');
  assert.equal(isRowActivationKey(keyEvent('Enter', row, row)), true);
  assert.equal(isRowActivationKey(keyEvent(' ', row, row)), true);
});

test('Enter and Space on a nested menu button do not activate the chat row', () => {
  const row = new FakeEl('div');
  const menuButton = new FakeEl('button', null, row);
  assert.equal(isRowActivationKey(keyEvent('Enter', menuButton, row)), false);
  assert.equal(isRowActivationKey(keyEvent(' ', menuButton, row)), false);
  assert.equal(isDirectKeyTarget(keyEvent('Enter', menuButton, row)), false);
});

test('Enter and Space on a nested mark-read button do not activate the row', () => {
  const row = new FakeEl('div');
  const markReadButton = new FakeEl('button', null, row);
  assert.equal(isRowActivationKey(keyEvent('Enter', markReadButton, row)), false);
  assert.equal(isRowActivationKey(keyEvent(' ', markReadButton, row)), false);
});

test('Enter and Space on a nested unsave button do not activate the row', () => {
  const row = new FakeEl('div');
  const unsaveButton = new FakeEl('button', null, row);
  assert.equal(isRowActivationKey(keyEvent('Enter', unsaveButton, row)), false);
  assert.equal(isRowActivationKey(keyEvent(' ', unsaveButton, row)), false);
});

test('other keys and bubbled keys from row descendants do not activate the row', () => {
  const row = new FakeEl('div');
  const label = new FakeEl('span', null, row);
  assert.equal(isRowActivationKey(keyEvent('ArrowDown', row, row)), false);
  assert.equal(isRowActivationKey(keyEvent('a', row, row)), false);
  assert.equal(isRowActivationKey(keyEvent('Enter', label, row)), false);
  assert.equal(isDirectKeyTarget(keyEvent('Enter', row, row)), true);
});

test('Enter in the RoomSwitcher search combobox is a navigation key', () => {
  const search = new FakeEl('input', 'combobox');
  const searchChild = new FakeEl('span', null, search);
  assert.equal(isComboboxKeyTarget(search), true);
  assert.equal(isComboboxKeyTarget(searchChild), true);
});

test('Enter on the forward dialog Send button is not a navigation key', () => {
  const dialog = new FakeEl('div');
  const sendButton = new FakeEl('button', null, dialog);
  assert.equal(isComboboxKeyTarget(sendButton), false);
});

test('keys on other dialog controls are not RoomSwitcher navigation keys', () => {
  const dialog = new FakeEl('div');
  const closeButton = new FakeEl('button', null, dialog);
  const link = new FakeEl('a', null, dialog);
  const forwardMessage = new FakeEl('input', null, dialog, { forwardMessage: 'true' });
  const editable = new FakeEl('div', null, dialog);
  assert.equal(isComboboxKeyTarget(closeButton), false);
  assert.equal(isComboboxKeyTarget(link), false);
  assert.equal(isComboboxKeyTarget(forwardMessage), false);
  assert.equal(isComboboxKeyTarget(editable), false);
  assert.equal(isComboboxKeyTarget(dialog), false);
});

test('targets without closest() are not combobox navigation keys', () => {
  assert.equal(isComboboxKeyTarget(null), false);
  assert.equal(isComboboxKeyTarget(undefined), false);
  assert.equal(isComboboxKeyTarget({}), false);
  assert.equal(isComboboxKeyTarget('combobox'), false);
});

const shortcut = (key: string, code: string, altKey = false) =>
  shortcutKey({ key, code, altKey });

test('shortcutKey keeps the typed letter on Latin layouts', () => {
  assert.equal(shortcut('k', 'KeyK'), 'k');
  assert.equal(shortcut('K', 'KeyK'), 'k');
  // AZERTY swaps A and Q; Dvorak moves K. Typed letter wins over position.
  assert.equal(shortcut('q', 'KeyA'), 'q');
  assert.equal(shortcut('k', 'KeyV'), 'k');
});

test('shortcutKey uses the US key position for non-Latin layouts', () => {
  // Cyrillic, Ukrainian, Greek and Hebrew letters at the US shortcut positions.
  assert.equal(shortcut('л', 'KeyK'), 'k');
  assert.equal(shortcut('Л', 'KeyK'), 'k');
  assert.equal(shortcut('а', 'KeyF'), 'f');
  assert.equal(shortcut('π', 'KeyP'), 'p');
  assert.equal(shortcut('ן', 'KeyI'), 'i');
  assert.equal(shortcut('я', 'KeyZ'), 'z');
});

test('shortcutKey maps punctuation keys on non-Latin layouts', () => {
  // Cyrillic and Hebrew layouts put the full stop on the slash key.
  assert.equal(shortcut('.', 'Slash'), '/');
  assert.equal(shortcut('ж', 'Semicolon'), ';');
  // A Latin full stop stays a full stop.
  assert.equal(shortcut('.', 'Period'), '.');
});

test('shortcutKey leaves Alt combinations alone', () => {
  assert.equal(shortcut('л', 'KeyK', true), 'л');
  assert.equal(shortcut('.', 'Slash', true), '.');
});

test('shortcutKey keeps non-letter keys and unknown positions unchanged', () => {
  assert.equal(shortcut('ArrowLeft', 'ArrowLeft'), 'arrowleft');
  assert.equal(shortcut('ж', 'Unknown'), 'ж');
});

test('fixed shortcuts use shortcutKey', () => {
  const read = (rel: string) => readFileSync(new URL(`../src/${rel}`, import.meta.url), 'utf8');
  const client = read('app/pages/client/ClientLayout.tsx');
  assert.match(client, /shortcutKey\(e\) === 'k'/);
  assert.match(client, /shortcutKey\(e\) === '\/'/);
  assert.match(client, /const key = shortcutKey\(e\);/);
  assert.match(read('app/features/timeline/RoomHeader.tsx'), /shortcutKey\(e\) !== 'p'/);
  assert.match(read('app/features/timeline/Timeline.tsx'), /shortcutKey\(e\) === 'f'/);
  const composer = read('app/features/timeline/composer/Composer.tsx');
  assert.match(composer, /shortcutKey\(e\) === 'a'/);
  assert.match(composer, /shortcutKey\(e\) === ';'/);
  const keyboard = read('app/features/timeline/composer/editor/keyboard.ts');
  assert.match(keyboard, /shortcutKey\(e\) === 'a'/);
  assert.match(keyboard, /switch \(shortcutKey\(e\)\)/);
});

test('row components route Enter/Space through the direct-target guard', () => {
  const read = (rel: string) => readFileSync(new URL(`../src/${rel}`, import.meta.url), 'utf8');

  const chatListItem = read('app/pages/client/ChatListItem.tsx');
  assert.match(chatListItem, /isDirectKeyTarget\(e\) && isMenuOpenKey\(e\)/);
  assert.match(chatListItem, /isRowActivationKey\(e\)/);

  const threadListPanel = read('app/pages/client/ThreadListPanel.tsx');
  assert.match(threadListPanel, /isRowActivationKey\(e\)/);

  const inbox = read('app/features/inbox/Inbox.tsx');
  // Unreads row and mentions row (friend/invite rows already guard inline).
  assert.equal(inbox.match(/isRowActivationKey\(e\)/g)?.length, 2);

  const inboxRows = read('app/features/inbox/InboxRows.tsx');
  // Thread row and saved row.
  assert.equal(inboxRows.match(/isRowActivationKey\(e\)/g)?.length, 2);
});

test('RoomSwitcher window keys are gated to the search combobox', () => {
  const source = readFileSync(
    new URL('../src/app/features/roomSwitcher/RoomSwitcher.tsx', import.meta.url),
    'utf8'
  );
  const handler = source.slice(
    source.indexOf('const handler = (e: KeyboardEvent) => {'),
    source.indexOf("window.addEventListener('keydown', handler)")
  );
  assert.match(handler, /if \(!isComboboxKeyTarget\(e\.target\)\) return;/);
  // Search input keeps the combobox role the guard matches on.
  assert.match(source, /role="combobox"/);
  // Enter in search still selects the highlighted entry.
  assert.match(source, /if \(e\.key === 'Enter'\) \{[\s\S]*?select\(entry\)/);
});
