import test from 'node:test';
import assert from 'node:assert/strict';
import { extractFirstUrl } from '@/util/extractFirstUrl';
import { withoutCode } from '@/util/withoutCode';

test('links in code get no preview', () => {
  assert.equal(extractFirstUrl('run `curl https://a.example/x`'), null);
  assert.equal(extractFirstUrl('```\nhttps://a.example\n```'), null);
  assert.equal(extractFirstUrl(undefined, '<pre><code>https://a.example</code></pre>'), null);
});

test('a link beside code still does', () => {
  assert.equal(extractFirstUrl('`npm i` from https://b.example/docs'), 'https://b.example/docs');
  assert.equal(
    extractFirstUrl('```\nhttps://a.example\n```\nhttps://b.example'),
    'https://b.example'
  );
});

test('blanked code keeps every offset', () => {
  const text = 'a `code` b\n~~~\nx\n~~~\nc';
  const blanked = withoutCode(text);
  assert.equal(blanked.length, text.length);
  assert.equal(blanked.trimEnd().at(-1), 'c');
  assert.equal(blanked.indexOf('b'), text.indexOf('b'));
});
