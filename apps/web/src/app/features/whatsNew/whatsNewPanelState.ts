/**
 * Pure Whats new panel decisions, kept free of the Vite glob in whatsNew.ts so node:test can
 * exercise them. The footer panel and the auto-opening dialog on narrow screens share these.
 */

export const WHATS_NEW_HIGHLIGHT_LIMIT = 4;

export interface NoteHighlight {
  /** The note's bold lead ("Direct messages"), or null when it has none */
  title: string | null;
  text: string;
}

const plainText = (markdown: string) =>
  markdown
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[`*_]/g, '')
    .trim();

/** `**Lead (web and desktop):** the rest`. The lead stands on its own line, so the rest starts one. */
function toHighlight(note: string): NoteHighlight {
  const match = /^\*\*(.+?):?\*\*:?\s+(.+)$/.exec(note);
  // Without a colon the bold words belong to the sentence
  if (!match || !/^\*\*(.+?)(:\*\*|\*\*:)/.test(note))
    return { title: null, text: plainText(note) };
  const text = plainText(match[2]);
  return {
    // This panel only exists on the web and desktop, so saying so here is noise
    title: plainText(match[1]).replace(/\s*\([^)]*\b(web|desktop)\b[^)]*\)$/i, ''),
    text: match[2].startsWith('`') ? text : text.charAt(0).toLocaleUpperCase() + text.slice(1),
  };
}

/** The first few bullets of the release notes as plain text (links, code and emphasis stripped). */
export function noteHighlights(
  markdown: string,
  limit: number = WHATS_NEW_HIGHLIGHT_LIMIT
): NoteHighlight[] {
  const notes: NoteHighlight[] = [];
  let sections = 0;
  for (const line of markdown.split(/\r?\n/)) {
    // Only the first section (what is new); the next one lists fixes.
    if (/^##\s/.test(line)) sections += 1;
    if (sections > 1) break;
    const match = /^\s*[-*]\s+(.+)$/.exec(line);
    if (!match) continue;
    notes.push(toHighlight(match[1]));
    if (notes.length >= limit) break;
  }
  return notes;
}

/** The remembered choice for one version, on this account and device. */
export interface WhatsNewPanelState {
  version: string;
  expanded: boolean;
}

/**
 * Expanded unless the person collapsed this version. A stored choice for an older version (or
 * none yet) opens a new version once; the caller only writes that choice on an explicit toggle,
 * so the auto-open never marks the version seen by itself.
 */
export function resolveWhatsNewExpanded(
  stored: WhatsNewPanelState | null,
  version: string
): boolean {
  if (stored?.version === version) return stored.expanded;
  return true;
}

/** A first sign-in (seen === null) counts as seen, as the dialog has always treated it. */
export function isWhatsNewUnread(seen: string | null, version: string | null): boolean {
  return !!version && seen !== null && seen !== version;
}

/**
 * The dialog may open by itself only where the panel is not visible (768px and below). Above
 * that the dot on the panel replaces it, so an unseen version never opens it there.
 */
export function isWhatsNewAutoOpen({
  seen,
  version,
  isNarrow,
}: {
  seen: string | null;
  version: string | null;
  isNarrow: boolean;
}): boolean {
  return isNarrow && isWhatsNewUnread(seen, version);
}
