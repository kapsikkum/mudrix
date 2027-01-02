import assert from 'node:assert/strict';
import { test } from 'node:test';
import katex from 'katex';
import { isDrawable, KATEX_OPTIONS } from '../src/app/features/timeline/message/maths.ts';

const html = (tex: string) => katex.renderToString(tex, KATEX_OPTIONS);

test('ordinary formulas are drawn', () => {
  for (const tex of [
    'x^2',
    '\\sin(x)=\\frac{a}{b}',
    '\\left. x \\right|_0',
    '\\lim_{x\\to 0} \\longrightarrow \\globe',
    '\\begin{pmatrix}a&b\\\\c&d\\end{pmatrix}',
  ]) {
    assert.ok(isDrawable(tex), tex);
  }
  assert.match(html('\\frac{a}{b}'), /<math /);
  assert.doesNotMatch(html('\\frac{a}{b}'), /katex-error/);
});

test('empty and very long formulas are left as text', () => {
  assert.ok(!isDrawable(' '));
  assert.ok(!isDrawable('x'.repeat(5000)));
});

test('formulas that define commands or link somewhere are left as text', () => {
  for (const tex of [
    '\\def\\a{x}\\a',
    '\\gdef\\a{x}',
    '\\let\\a=b',
    '\\newcommand{\\a}{x}',
    '\\renewcommand\\a{x}',
    '\\providecommand{\\a}{x}',
    '\\global\\long\\def\\a{x}',
    '\\href{https://example.org}{x}',
    '\\includegraphics{a.png}',
    '\\htmlStyle{color:red}{x}',
  ]) {
    assert.ok(!isDrawable(tex), tex);
  }
});

test('a formula brings no links, pictures, attributes or markup of its own', () => {
  for (const tex of [
    '\\href{https://example.org}{x}',
    '\\href{javascript:alert(1)}{x}',
    '\\url{https://example.org}',
    '\\includegraphics{https://example.org/a.png}',
    '\\htmlClass{mention-pill}{x}',
    '\\htmlId{root}{x}',
    '\\htmlStyle{position:fixed}{x}',
    '\\htmlData{user-id=a}{x}',
    '\\text{<img src=x onerror=alert(1)><script>}',
  ]) {
    const out = html(tex);
    assert.doesNotMatch(out, /<(?:a|img|script)\b/, tex);
    // The source is repeated as text in the MathML
    const tags = out.match(/<[^>]*>/g)?.join('') ?? '';
    assert.doesNotMatch(
      tags,
      /(?:href|src|id|data-[\w-]+|onerror)=|mention-pill|position:fixed/,
      tex
    );
  }
});
