import type { Descendant, Text } from 'slate';
import { BULLET_RE, HEADING_RE, NUMBERED_RE, parseFormatting } from './fromMarkdown';
import { findFences, foldFences, lineText } from './fences';
import type { CustomElement, CustomText, HeadingLevel, ParagraphElement } from './types';

function isText(node: Descendant): node is Text {
  return 'text' in node;
}

function markLeaf(leaf: CustomText): Descendant[] {
  if (leaf.code || !leaf.text) return [leaf];
  const marks: Partial<CustomText> = { ...leaf };
  delete marks.text;
  return parseFormatting(leaf.text).map((node) =>
    isText(node as Descendant)
      ? ({ ...marks, ...(node as CustomText) } as Descendant)
      : ({
          ...(node as CustomElement),
          children: (node as CustomElement).children.map((c) => ({ ...marks, ...c })),
        } as Descendant)
  );
}

function transform(node: Descendant): Descendant {
  if (isText(node)) return node;
  const el = node as CustomElement;
  if (
    el.type !== 'paragraph' &&
    el.type !== 'block-quote' &&
    el.type !== 'heading' &&
    el.type !== 'list-item'
  )
    return node;
  return {
    ...el,
    children: el.children.flatMap((child) =>
      isText(child) ? markLeaf(child as CustomText) : [transform(child)]
    ),
  } as Descendant;
}

function quoteLineChildren(node: Descendant): Descendant[] | null {
  if (isText(node) || (node as CustomElement).type !== 'paragraph') return null;
  const children = (node as CustomElement).children;
  const first = children[0];
  if (!first || !isText(first) || (first as CustomText).code) return null;
  const text = (first as CustomText).text;
  if (text !== '>' && !text.startsWith('> ')) return null;
  return [{ ...first, text: text.slice(2) } as Descendant, ...children.slice(1)];
}

function lineBlock(node: Descendant): Descendant | null {
  if (isText(node) || (node as CustomElement).type !== 'paragraph') return null;
  const children = (node as CustomElement).children;
  const first = children[0];
  if (!first || !isText(first) || (first as CustomText).code) return null;
  const text = (first as CustomText).text;
  const strip = (prefix: string) => [
    { ...first, text: text.slice(prefix.length) } as Descendant,
    ...children.slice(1),
  ];
  const heading = HEADING_RE.exec(text);
  if (heading) {
    const level = heading[1].length as HeadingLevel;
    return { type: 'heading', level, children: strip(heading[0]) } as Descendant;
  }
  const bullet = BULLET_RE.exec(text);
  if (bullet) {
    return { type: 'list-item', listType: 'bulleted', children: strip(bullet[0]) } as Descendant;
  }
  const numbered = NUMBERED_RE.exec(text);
  if (numbered) {
    return { type: 'list-item', listType: 'numbered', children: strip(numbered[0]) } as Descendant;
  }
  return null;
}

/** Consecutive `> ` lines become one quote, with the code blocks typed in it */
function quote(lines: Descendant[][]): Descendant {
  const blocks = foldFences(lines.map((children) => ({ type: 'paragraph', children })));
  const children = blocks.flatMap((block, i): Descendant[] => [
    ...(i > 0 ? [{ text: '\n' }] : []),
    ...(block.type === 'code-block' ? [block] : block.children),
  ]);
  return transform({ type: 'block-quote', children });
}

/** Applies Markdown to lines that hold no quote, or only one inside a code block */
function plainLines(lines: ParagraphElement[]): Descendant[] {
  return foldFences(lines).map((block) =>
    block.type === 'code-block' ? block : transform(lineBlock(block) ?? block)
  );
}

function applyToLines(lines: ParagraphElement[]): Descendant[] {
  const out: Descendant[] = [];
  const texts = lines.map(lineText);
  const fences = findFences(texts.join('\n'));
  let run: ParagraphElement[] = [];
  let quoted: Descendant[][] = [];
  /** How far the code block opened outside a quote reaches */
  let codeEnd = 0;
  let start = 0;

  const flush = () => {
    if (run.length > 0) out.push(...plainLines(run));
    if (quoted.length > 0) out.push(quote(quoted));
    run = [];
    quoted = [];
  };

  lines.forEach((line, i) => {
    const end = start + texts[i].length;
    const quoteLine = start >= codeEnd ? quoteLineChildren(line) : null;
    if (quoteLine) {
      if (run.length > 0) flush();
      quoted.push(quoteLine);
    } else {
      if (quoted.length > 0) flush();
      run.push(line);
      for (const fence of fences) {
        if (fence.start >= start && fence.start <= end) codeEnd = Math.max(codeEnd, fence.end);
      }
    }
    start = end + 1;
  });
  flush();
  return out;
}

export function applyInlineMarkdown(value: Descendant[]): Descendant[] {
  const out: Descendant[] = [];
  let lines: ParagraphElement[] = [];
  for (const node of value) {
    if (!isText(node) && (node as CustomElement).type === 'paragraph') {
      lines.push(node as ParagraphElement);
      continue;
    }
    out.push(...applyToLines(lines), transform(node));
    lines = [];
  }
  out.push(...applyToLines(lines));
  return out;
}
