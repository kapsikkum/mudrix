import type { Descendant, Text } from 'slate';
import type { CodeBlockElement, CustomElement, CustomText, ParagraphElement } from './types';

/**
 * ``` can open and close a code block anywhere in a line, as on Discord. A language only counts as one when nothing
 * else is on the opening line, and without a closing ``` it all stays text.
 */
const FENCE_RE = /(?<!\\)(`{3,})([\s\S]*?)\1`*/g;
const LANGUAGE_RE = /^([\w+#.-]+)[ \t]*\n/;

export interface Fence {
  start: number;
  end: number;
  lang: string;
  code: string;
}

export function findFences(text: string): Fence[] {
  const fences: Fence[] = [];
  for (const match of text.matchAll(FENCE_RE)) {
    const content = match[2];
    if (!content.trim()) continue;
    const language = LANGUAGE_RE.exec(content);
    const rest = language ? content.slice(language[0].length) : '';
    // A lone word is the code itself, not the language of an empty block
    const lang = language && rest.trim() ? language[1] : '';
    const code = lang ? rest : content;
    fences.push({
      start: match.index,
      end: match.index + match[0].length,
      lang,
      code: code.includes('\n')
        ? code.replace(/^(?:[ \t]*\n)+/, '').replace(/\s+$/, '')
        : code.trim(),
    });
  }
  return fences;
}

const isText = (node: Descendant): node is Text => 'text' in node;

/** What an inline node reads as inside code, where a mention or an emoji is only its text */
export function plainInline(node: Descendant): string {
  if (isText(node)) return node.text;
  const el = node as CustomElement;
  switch (el.type) {
    case 'mention':
      return `@${el.displayName}`;
    case 'room-mention':
      return el.label;
    case 'room-link':
      return `#${el.name}`;
    case 'emoticon':
      return `:${el.shortcode}:`;
    default:
      return (el.children as Descendant[]).map(plainInline).join('');
  }
}

export const lineText = (line: ParagraphElement): string => line.children.map(plainInline).join('');

/** The part of a line between two positions in its text; a node that is not text stays whole */
function sliceLine(line: ParagraphElement, from: number, to: number): Descendant[] {
  const out: Descendant[] = [];
  let at = 0;
  for (const child of line.children) {
    const text = plainInline(child);
    const start = Math.max(from - at, 0);
    const end = Math.min(to - at, text.length);
    if (start < end) {
      out.push(isText(child) ? ({ ...child, text: text.slice(start, end) } as CustomText) : child);
    }
    at += text.length;
  }
  return out;
}

/** Turns the ``` blocks typed in these lines into code blocks, and keeps the rest as lines */
export function foldFences(lines: ParagraphElement[]): (ParagraphElement | CodeBlockElement)[] {
  const texts = lines.map(lineText);
  const fences = findFences(texts.join('\n'));
  if (fences.length === 0) return lines;

  const out: (ParagraphElement | CodeBlockElement)[] = [];
  const keepBetween = (from: number, to: number) => {
    let start = 0;
    lines.forEach((line, i) => {
      const end = start + texts[i].length;
      if (start >= from && end <= to) {
        out.push(line);
      } else if (start < to && end > from) {
        const cut = [Math.max(from - start, 0), Math.min(to - start, texts[i].length)] as const;
        if (texts[i].slice(...cut).trim()) {
          const children = sliceLine(line, ...cut);
          const first = children[0];
          // The space that set the text apart from the ``` before it
          if (cut[0] > 0 && isText(first)) {
            children[0] = { ...first, text: first.text.trimStart() } as CustomText;
          }
          out.push({ type: 'paragraph', children });
        }
      }
      start = end + 1;
    });
  };

  let kept = 0;
  for (const fence of fences) {
    keepBetween(kept, fence.start);
    out.push({
      type: 'code-block',
      ...(fence.lang ? { lang: fence.lang } : {}),
      children: [{ text: fence.code }],
    });
    kept = fence.end;
  }
  keepBetween(kept, Infinity);
  return out;
}
