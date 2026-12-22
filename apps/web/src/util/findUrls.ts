export interface FoundUrl {
  start: number;
  end: number;
  url: string;
}

const CANDIDATE_RE = /https?:\/\/[^\s<>"`]+/gi;
const TRAILING_PUNCT_RE = /[.,;:!?'*_~\]})>…]$/;
const BRACKETS: Record<string, string> = { ')': '(', ']': '[', '}': '{' };

function countOf(text: string, char: string): number {
  return text.split(char).length - 1;
}

/** Drops the sentence's own punctuation, but keeps a bracket that closes one inside the URL. */
function trimUrl(candidate: string): string {
  let url = candidate;
  while (TRAILING_PUNCT_RE.test(url)) {
    const last = url[url.length - 1];
    const opening = BRACKETS[last];
    if (opening && countOf(url, opening) >= countOf(url, last)) break;
    url = url.slice(0, -1);
  }
  return url;
}

/** The http(s) links in plain text, the same way for the timeline, the composer and the previews. */
export function findUrls(text: string): FoundUrl[] {
  const found: FoundUrl[] = [];
  for (const match of text.matchAll(CANDIDATE_RE)) {
    const url = trimUrl(match[0]);
    if (!URL.canParse(url)) continue;
    found.push({ start: match.index, end: match.index + url.length, url });
  }
  return found;
}

export type TextPart =
  { type: 'text'; text: string } | { type: 'link'; text: string; href: string };

/** Split plain text into text and http(s) link parts. Never produces HTML. */
export function linkifyParts(text: string): TextPart[] {
  const parts: TextPart[] = [];
  let last = 0;
  for (const { start, end, url } of findUrls(text)) {
    if (start > last) parts.push({ type: 'text', text: text.slice(last, start) });
    parts.push({ type: 'link', text: url, href: new URL(url).href });
    last = end;
  }
  if (last < text.length) parts.push({ type: 'text', text: text.slice(last) });
  return parts;
}
