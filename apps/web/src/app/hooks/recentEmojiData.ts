export interface RecentEmojiEntry {
  emoji: string;
  label: string;
  url?: string;
  /** How many times it has been used. */
  total: number;
}

function parseRecentEmoji(content: unknown): RecentEmojiEntry[] {
  if (!content || typeof content !== 'object') return [];
  const list = (content as Record<string, unknown>).recent_emoji;
  if (!Array.isArray(list)) return [];
  const out: RecentEmojiEntry[] = [];
  for (const item of list) {
    if (typeof item !== 'object' || item === null) continue;
    const { emoji, total, label, url } = item as Record<string, unknown>;
    if (typeof emoji !== 'string' || !emoji) continue;
    out.push({
      emoji,
      // Entries from before counts were kept have none; they stay in the order they were saved.
      total: typeof total === 'number' && total > 0 ? total : 1,
      label: typeof label === 'string' ? label : '',
      ...(typeof url === 'string' && url ? { url } : {}),
    });
  }
  return out;
}

function parseLegacyRecentEmoji(content: unknown): RecentEmojiEntry[] {
  if (!content || typeof content !== 'object') return [];
  const list = (content as Record<string, unknown>).recent_emoji;
  if (!Array.isArray(list)) return [];
  const out: RecentEmojiEntry[] = [];
  for (const item of list) {
    if (!Array.isArray(item) || typeof item[0] !== 'string' || !item[0]) continue;
    out.push({
      emoji: item[0],
      total: typeof item[1] === 'number' && item[1] > 0 ? item[1] : 1,
      label: '',
    });
  }
  return out;
}

/**
 * Some clients save a custom emoji as only its image address. Such an entry gets the address as its
 * picture and a short name from it, or counts for the entry that already has that picture.
 */
function withPictures(entries: RecentEmojiEntry[]): RecentEmojiEntry[] {
  const out: RecentEmojiEntry[] = [];
  for (const entry of entries) {
    if (entry.url || !entry.emoji.startsWith('mxc://')) {
      out.push(entry);
      continue;
    }
    const label = entry.emoji.slice(entry.emoji.lastIndexOf('/') + 1);
    if (!label) continue;
    const emoji = `:${label}:`;
    const known = [...entries, ...out].find((e) => e.url === entry.emoji || e.emoji === emoji);
    if (known) known.total = Math.max(known.total, entry.total);
    else out.push({ ...entry, emoji, label, url: entry.emoji });
  }
  return out;
}

/** Both lists as one, each emoji with the higher of its two counts (as Element merges them). */
export function mergeRecentEmoji(current: unknown, legacy: unknown): RecentEmojiEntry[] {
  const byEmoji = new Map<string, RecentEmojiEntry>();
  for (const entry of [...parseRecentEmoji(current), ...parseLegacyRecentEmoji(legacy)]) {
    const known = byEmoji.get(entry.emoji);
    if (!known || entry.total > known.total) {
      byEmoji.set(entry.emoji, { ...entry, label: entry.label || known?.label || '' });
    }
  }
  return withPictures([...byEmoji.values()]);
}
