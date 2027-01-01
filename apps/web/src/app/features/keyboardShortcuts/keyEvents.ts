import { IS_MAC } from '@/app/util/platform';

export function isModOnly(e: KeyboardEvent): boolean {
  return IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
}

const NON_LATIN = /^(?!\p{Script=Latin})[\p{L}\p{M}]/u;

/** The key to compare a shortcut with. Layouts without Latin letters use the key's place on a US one. */
export function shortcutKey(e: Pick<KeyboardEvent, 'key' | 'code' | 'altKey'>): string {
  const key = e.key.toLowerCase();
  if (e.altKey) return key;
  // Cyrillic and Hebrew layouts have the full stop there
  if (e.code === 'Slash' && key === '.') return '/';
  if (!NON_LATIN.test(key)) return key;
  if (e.code === 'Semicolon') return ';';
  if (e.code === 'Slash') return '/';
  return /^Key([A-Z])$/.exec(e.code)?.[1]?.toLowerCase() ?? key;
}

export function isTextFieldTarget(e: KeyboardEvent): boolean {
  const target = e.target instanceof Element ? e.target : null;
  return !!target?.closest('input, textarea, select');
}

export function isEditableTarget(e: KeyboardEvent): boolean {
  const target = e.target instanceof Element ? e.target : null;
  return !!target?.closest('input, textarea, select, [contenteditable="true"]');
}

/**
 * True only when a keydown landed directly on the element the handler is
 * attached to. Keydowns bubbling from nested interactive elements (e.g. a
 * menu or mark-read button inside a row) must activate that element, not
 * the row.
 */
export function isDirectKeyTarget(e: { target: unknown; currentTarget: unknown }): boolean {
  return e.target === e.currentTarget;
}

/** Enter/Space pressed directly on a row element (see isDirectKeyTarget). */
export function isRowActivationKey(e: {
  key: string;
  target: unknown;
  currentTarget: unknown;
}): boolean {
  return isDirectKeyTarget(e) && (e.key === 'Enter' || e.key === ' ');
}

/**
 * True only for a search combobox. Window-level navigation handlers (e.g.
 * RoomSwitcher's Arrow/Enter keys) must not hijack keys meant for other
 * controls in the same dialog: buttons (Send, Close), links, the
 * forward-message input, or other editable fields.
 */
export function isComboboxKeyTarget(target: unknown): boolean {
  const el = target as { closest?: (selector: string) => unknown } | null | undefined;
  return typeof el?.closest === 'function' && !!el.closest('[role="combobox"]');
}
