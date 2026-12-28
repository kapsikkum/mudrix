import type { TFunction } from 'i18next';

/** How many reactor names an aria-label spells out before folding the rest into "N others". */
export const MAX_REACTOR_NAMES = 6;

const formatters = new Map<string, Intl.ListFormat | null>();

function listFormatter(language: string): Intl.ListFormat | null {
  const key = language || '';
  if (formatters.has(key)) return formatters.get(key) ?? null;
  let formatter: Intl.ListFormat | null = null;
  try {
    formatter = new Intl.ListFormat(language || undefined, {
      style: 'long',
      type: 'conjunction',
    });
  } catch {
    formatter = null;
  }
  formatters.set(key, formatter);
  return formatter;
}

/**
 * Reactor names for a screen reader, in the reader's language: the conjunction ("und", "et",
 * "and"...) comes from Intl.ListFormat, and the overflow count from the translated
 * `timeline.reactedWithOthers` string, so no English fragment leaks into other locales.
 */
export function formatReactorNames(names: string[], language: string, t: TFunction): string {
  if (names.length === 0) return '';
  if (names.length === 1) return names[0];
  const formatter = listFormatter(language);
  const join = (parts: string[]): string =>
    formatter ? formatter.format(parts) : parts.join(', ');
  if (names.length <= MAX_REACTOR_NAMES) return join(names);
  const shown = names.slice(0, MAX_REACTOR_NAMES - 1);
  const others = t('timeline.reactedWithOthers', { count: names.length - shown.length });
  return join([...shown, others]);
}
