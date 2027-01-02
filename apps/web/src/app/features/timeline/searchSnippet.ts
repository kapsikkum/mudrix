const SNIPPET_RADIUS = 140;

/** One character at a time, so positions are the same in the original text */
const fold = (text: string) =>
  Array.from({ length: text.length }, (_, i) => {
    const folded = text[i].normalize('NFD').toLowerCase();
    return folded[0];
  }).join('');

/**
 * The part of a message that matches the query, for highlighting. It can be written with accents
 * the query lacks, and have the query's words apart from each other.
 */
export function matchedPart(body: string, query: string): string {
  const text = fold(body);
  for (const part of [query.trim(), ...query.trim().split(/\s+/)]) {
    const at = part ? text.indexOf(fold(part)) : -1;
    if (at !== -1) return body.slice(at, at + part.length);
  }
  return query;
}

/** Trim a long body to a window around its first match, with ellipses where it was cut. */
export function makeSnippet(body: string, query: string): string {
  if (body.length <= SNIPPET_RADIUS * 2) return body;
  const at = body.toLowerCase().indexOf(query.trim().toLowerCase());
  if (at === -1) return `${body.slice(0, SNIPPET_RADIUS * 2)}…`;
  const start = Math.max(0, at - SNIPPET_RADIUS);
  const end = Math.min(body.length, at + SNIPPET_RADIUS);
  return `${start > 0 ? '…' : ''}${body.slice(start, end)}${end < body.length ? '…' : ''}`;
}
