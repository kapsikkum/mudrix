import { findUrls } from './findUrls';
import { withoutCode } from './withoutCode';

const MATRIX_TO = 'https://matrix.to/';
const HTML_CODE_RE = /<pre\b[\s\S]*?<\/pre>|<code\b[\s\S]*?<\/code>/gi;

/** The links of a message outside code, each once; from its HTML when the text has none. */
export function extractUrls(body?: string, formattedBody?: string): string[] {
  const html = formattedBody?.replace(HTML_CODE_RE, ' ').replace(/&amp;/g, '&');
  for (const src of [body && withoutCode(body), html]) {
    const urls = src
      ? findUrls(src).flatMap(({ url }) => (url.startsWith(MATRIX_TO) ? [] : url))
      : [];
    if (urls.length > 0) return [...new Set(urls)];
  }
  return [];
}

export function extractFirstUrl(body?: string, formattedBody?: string): string | null {
  return extractUrls(body, formattedBody)[0] ?? null;
}
