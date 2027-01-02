import type { TimelineItem } from './useTimeline';
import { entryBody, entryHtml, entryMasked } from '@/app/features/timeline/message/entry';

export function itemMatchesQuery(item: TimelineItem, query: string): boolean {
  if (!query) return false;
  const q = query.toLowerCase();
  const body = entryBody(item.event);
  const formattedBody = entryMasked(item.event) === null ? (entryHtml(item.event) ?? '') : '';
  if (
    body.toLowerCase().includes(q) ||
    formattedBody.toLowerCase().includes(q) ||
    item.senderName.toLowerCase().includes(q)
  ) {
    return true;
  }
  if (item.galleryEvents) {
    for (const ev of item.galleryEvents) {
      if (entryBody(ev).toLowerCase().includes(q)) return true;
    }
  }
  return false;
}

export function highlightQuery(
  text: string,
  query: string
): Array<{ text: string; highlighted: boolean }> {
  if (!query.trim()) return [{ text, highlighted: false }];
  const parts: Array<{ text: string; highlighted: boolean }> = [];
  const lower = text.toLowerCase();
  const q = query.toLowerCase();
  let cursor = 0;
  let idx: number;
  while ((idx = lower.indexOf(q, cursor)) !== -1) {
    if (idx > cursor) parts.push({ text: text.slice(cursor, idx), highlighted: false });
    parts.push({ text: text.slice(idx, idx + q.length), highlighted: true });
    cursor = idx + q.length;
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor), highlighted: false });
  return parts;
}
