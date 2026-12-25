const RTL_LETTER =
  /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]/u;

/** Which way text runs, by its first letter as `dir="auto"` decides it; null without any letter */
export function textDirection(text: string): 'ltr' | 'rtl' | null {
  const letter = /\p{L}/u.exec(text)?.[0];
  if (letter === undefined) return null;
  return RTL_LETTER.test(letter) ? 'rtl' : 'ltr';
}

/** The same for HTML, by its text */
export function htmlDirection(html: string): 'ltr' | 'rtl' | null {
  return textDirection(html.replace(/<[^>]*>|&[^;\s]+;/g, ''));
}
