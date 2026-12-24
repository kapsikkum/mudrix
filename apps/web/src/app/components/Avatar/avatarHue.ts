import { vars } from '@/theme/vars.css';

/** Which of the theme's placeholder colours a key gets (FNV-1a, so it stays the same everywhere). */
export function avatarColorIndex(key: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) % vars.avatar.length;
}

/**
 * The placeholder colour of an avatar without a picture: picked by the user or room id, so it
 * does not change with the display name, or by the name when there is no id.
 */
export function avatarColor(id: string | null | undefined, name: string): string {
  return vars.avatar[avatarColorIndex(id || name || '?')];
}

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

const firstGrapheme = (text: string) =>
  graphemes.segment(text)[Symbol.iterator]().next().value?.segment;

/**
 * The letter an avatar without a picture shows: the first character of the name, whole (an emoji
 * or a letter with accents stays one), skipping the sigils of ids and aliases.
 */
export function avatarLetter(name: string): string {
  const first = firstGrapheme(name.replace(/^[\s@#!+]+/u, ''));
  if (!first) return '?';
  const upper = first.toUpperCase();
  return firstGrapheme(upper) === upper ? upper : first;
}
