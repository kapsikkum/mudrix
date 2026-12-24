/**
 * The GIF picker's categories: each runs a search for its English term on the active provider
 * (both GIPHY and KLIPY search best in English); the label is translated where it is shown.
 */
export const GIF_CATEGORIES = [
  { id: 'hello', term: 'hello' },
  { id: 'lol', term: 'lol' },
  { id: 'love', term: 'love' },
  { id: 'birthday', term: 'happy birthday' },
  { id: 'thanks', term: 'thank you' },
  { id: 'excited', term: 'excited' },
  { id: 'yes', term: 'yes' },
  { id: 'no', term: 'no' },
  { id: 'goodMorning', term: 'good morning' },
  { id: 'goodNight', term: 'good night' },
  { id: 'sad', term: 'sad' },
  { id: 'facepalm', term: 'facepalm' },
  { id: 'applause', term: 'applause' },
  { id: 'hug', term: 'hug' },
  { id: 'sorry', term: 'sorry' },
  { id: 'shrug', term: 'shrug' },
] as const;

export type GifCategoryId = (typeof GIF_CATEGORIES)[number]['id'];

export function gifCategoryTerm(id: GifCategoryId | null): string {
  return GIF_CATEGORIES.find((c) => c.id === id)?.term ?? '';
}
