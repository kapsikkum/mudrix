import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Descendant } from 'slate';
import { applyInlineMarkdown } from '../src/app/features/timeline/composer/editor/applyMarkdown.ts';
import { buildTextContent } from '../src/app/features/timeline/composer/editor/buildTextContent.ts';
import { fromMarkdown } from '../src/app/features/timeline/composer/editor/fromMarkdown.ts';
import { toMarkdown } from '../src/app/features/timeline/composer/editor/toMarkdown.ts';

const typed = (text: string): Descendant[] => [{ type: 'paragraph', children: [{ text }] }];
const html = (text: string) => buildTextContent(applyInlineMarkdown(typed(text))).formattedBody;

test('formatting inside formatting is sent', () => {
  const sent = html('**a `b` c**')?.replaceAll('</strong><strong>', '');
  assert.equal(sent, '<strong>a <code>b</code> c</strong>');
});

for (const text of [
  '**a `b` c**',
  '**a *b* c**',
  '*a **b** c*',
  '~~a **b** c~~',
  '***a***',
  '**see [this](https://example.org) now**',
  '2 * 3 * 4',
]) {
  test(`${text} comes back the same when it is edited`, () => {
    assert.equal(toMarkdown(fromMarkdown(text)).markdown, text);
  });
}
