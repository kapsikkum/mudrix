import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  isWhatsNewAutoOpen,
  isWhatsNewUnread,
  noteHighlights,
  resolveWhatsNewExpanded,
} from '../src/app/features/whatsNew/whatsNewPanelState.ts';

test('highlights take the first section bullets, stripped, capped at four', () => {
  const markdown = [
    '## New',
    '- **Fast** [rooms](https://example.com) now',
    '- `code` and _emphasis_',
    '- Three',
    '- Four',
    '- Five',
    '## Fixed',
    '- A fix, not a highlight',
  ].join('\n');
  assert.deepEqual(noteHighlights(markdown), [
    { title: null, text: 'Fast rooms now' },
    { title: null, text: 'code and emphasis' },
    { title: null, text: 'Three' },
    { title: null, text: 'Four' },
  ]);
});

test('a bold lead becomes the title of its note', () => {
  const [web, flatpak, code, android] = noteHighlights(
    [
      '- **Direct messages (web and desktop):** filter chats by `Unread`.',
      '- **Flatpak**: checks for updates.',
      '- **Links:** `fxtwitter.com` works.',
      '- **Calls (Android):** louder.',
    ].join('\n')
  );
  assert.deepEqual(web, { title: 'Direct messages', text: 'Filter chats by Unread.' });
  assert.deepEqual(flatpak, { title: 'Flatpak', text: 'Checks for updates.' });
  assert.deepEqual(code, { title: 'Links', text: 'fxtwitter.com works.' });
  assert.deepEqual(android, { title: 'Calls (Android)', text: 'Louder.' });
});

test('a stored choice for this version is kept; a new version opens once', () => {
  assert.equal(resolveWhatsNewExpanded({ version: '2.0.0', expanded: false }, '2.0.0'), false);
  assert.equal(resolveWhatsNewExpanded({ version: '2.0.0', expanded: true }, '2.0.0'), true);
  // Stored for an older version, or nothing stored yet: the new version starts expanded.
  assert.equal(resolveWhatsNewExpanded({ version: '1.0.0', expanded: false }, '2.0.0'), true);
  assert.equal(resolveWhatsNewExpanded(null, '2.0.0'), true);
});

test('unread needs a version that is not the seen one, and a first sign-in counts as seen', () => {
  assert.equal(isWhatsNewUnread(null, '2.0.0'), false);
  assert.equal(isWhatsNewUnread('1.0.0', '2.0.0'), true);
  assert.equal(isWhatsNewUnread('2.0.0', '2.0.0'), false);
  assert.equal(isWhatsNewUnread('1.0.0', null), false);
});

test('the dialog only auto-opens on narrow screens with an unread version', () => {
  const unseen = { seen: '1.0.0', version: '2.0.0' };
  assert.equal(isWhatsNewAutoOpen({ ...unseen, isNarrow: true }), true);
  assert.equal(isWhatsNewAutoOpen({ ...unseen, isNarrow: false }), false);
  assert.equal(isWhatsNewAutoOpen({ seen: null, version: '2.0.0', isNarrow: true }), false);
  assert.equal(isWhatsNewAutoOpen({ seen: '2.0.0', version: '2.0.0', isNarrow: true }), false);
});
