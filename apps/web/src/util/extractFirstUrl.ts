import { findUrls } from './findUrls';

const MATRIX_TO = 'https://matrix.to/';

export function extractFirstUrl(body?: string, formattedBody?: string): string | null {
  for (const src of [body, formattedBody]) {
    const first = src && findUrls(src).find(({ url }) => !url.startsWith(MATRIX_TO));
    if (first) return first.url;
  }
  return null;
}
