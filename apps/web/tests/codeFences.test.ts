import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Descendant } from 'slate';
import { applyInlineMarkdown } from '../src/app/features/timeline/composer/editor/applyMarkdown.ts';
import { buildTextContent } from '../src/app/features/timeline/composer/editor/buildTextContent.ts';
import { findFences } from '../src/app/features/timeline/composer/editor/fences.ts';
import { fromMarkdown } from '../src/app/features/timeline/composer/editor/fromMarkdown.ts';

const typed = (text: string): Descendant[] =>
  text.split('\n').map((line) => ({ type: 'paragraph', children: [{ text: line }] }));
const sent = (text: string) => buildTextContent(applyInlineMarkdown(typed(text)));
const html = (text: string) => sent(text).formattedBody;

const CASES: [name: string, typed: string, html: string][] = [
  ['fences on their own lines', '```\na\n```', '<pre><code>a</code></pre>'],
  ['with a language', '```js\na()\n```', '<pre><code class="language-js">a()</code></pre>'],
  ['all on one line', '```a b```', '<pre><code>a b</code></pre>'],
  ['a first word with code after it is code', '```js a()```', '<pre><code>js a()</code></pre>'],
  ['a lone word is code', '```\njs\n```', '<pre><code>js</code></pre>'],
  ['between words', 'run ```npm i``` first', 'run <pre><code>npm i</code></pre>first'],
  ['opened after text', 'look:```\na\nb\n```', 'look:<pre><code>a\nb</code></pre>'],
  ['closed after code', '```\na\nb```', '<pre><code>a\nb</code></pre>'],
  ['text on both sides', 'x ```a;\nb``` y', 'x <pre><code>a;\nb</code></pre>y'],
  ['inline code still works', 'a `b` ``c`d`` e', 'a <code>b</code> <code>c`d</code> e'],
  [
    'two on a line',
    '```a``` and ```b```',
    '<pre><code>a</code></pre>and <pre><code>b</code></pre>',
  ],
  ['indentation stays', '```\n  a\n    b\n```', '<pre><code>  a\n    b</code></pre>'],
  ['blank lines inside stay', '```\na\n\nb\n```', '<pre><code>a\n\nb</code></pre>'],
  ['longer fences hold shorter ones', '````\n```\na\n````', '<pre><code>```\na</code></pre>'],
  [
    'nothing is formatted inside',
    '```\n**a** > b\n# c\n```',
    '<pre><code>**a** &gt; b\n# c</code></pre>',
  ],
  [
    'formatting around it works',
    '**x** ```a``` *y*',
    '<strong>x</strong> <pre><code>a</code></pre><em>y</em>',
  ],
  ['in a quote', '> ```\n> a\n> ```\n> b', '<blockquote><pre><code>a</code></pre>b</blockquote>'],
  ['after a quote', '> q\n```\na\n```', '<blockquote>q</blockquote><pre><code>a</code></pre>'],
  ['quote signs in code stay', '```\n> a\n```', '<pre><code>&gt; a</code></pre>'],
  [
    'between numbered items',
    '1. a\n```\nx\n```\n2. b',
    '<ol><li>a<pre><code>x</code></pre></li><li>b</li></ol>',
  ],
  ['not closed stays text', 'a ```b', 'a ```b'],
  ['empty stays text', '``````', '``````'],
];

for (const [name, text, expected] of CASES) {
  test(`code block: ${name}`, () => assert.equal(html(text), expected));
}

test('the plain body gives the code lines of its own', () => {
  assert.equal(sent('run ```npm i``` first').body, 'run \n```\nnpm i\n```\nfirst');
  assert.equal(sent('1. a\n```\nx\n```\n2. b').body, '1. a\n```\nx\n```\n2. b');
});

test('editing a sent message keeps its code blocks', () => {
  for (const [name, text] of CASES) {
    const first = sent(text);
    const again = buildTextContent(applyInlineMarkdown(fromMarkdown(first.body)));
    assert.equal(again.formattedBody, first.formattedBody, name);
    assert.equal(again.body, first.body, name);
  }
});

test('a mention or emoji inside code is only text', () => {
  const built = buildTextContent(
    applyInlineMarkdown([
      {
        type: 'paragraph',
        children: [
          { text: '```hi ' },
          { type: 'mention', userId: '@a:b.c', displayName: 'Ann', children: [{ text: '' }] },
          { text: ' @room``` ' },
          { type: 'mention', userId: '@d:b.c', displayName: 'Dan', children: [{ text: '' }] },
        ],
      },
    ])
  );
  assert.equal(
    built.formattedBody,
    '<pre><code>hi @Ann @room</code></pre><a href="https://matrix.to/#/@d:b.c">@Dan</a>'
  );
  assert.deepEqual(built.mentionedUserIds, ['@d:b.c']);
  assert.equal(built.roomMentioned, false);
});

test('a long text of backticks is read quickly', () => {
  const start = performance.now();
  findFences('` `` ``` '.repeat(4000) + 'a'.repeat(100_000));
  assert.ok(performance.now() - start < 500);
});
