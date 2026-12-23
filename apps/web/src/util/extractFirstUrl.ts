import { findUrls } from './findUrls';
import { withoutCode } from './withoutCode';

const MATRIX_TO = 'https://matrix.to/';
const HTML_CODE_RE = /<pre\b[\s\S]*?<\/pre>|<code\b[\s\S]*?<\/code>/gi;

export function extractFirstUrl(body?: string, formattedBody?: string): string | null {
  for (const src of [body && withoutCode(body), formattedBody?.replace(HTML_CODE_RE, ' ')]) {
    const first = src && findUrls(src).find(({ url }) => !url.startsWith(MATRIX_TO));
    if (first) return first.url;
  }
  return null;
}
