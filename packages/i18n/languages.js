// Helpers the i18n build and the apps share about the locale files (locales/*.json)
export const SOURCE = 'en';

const PLURAL = /_(zero|one|two|few|many|other)$/;

/** The key a plural form belongs to: "x.count_one" -> "x.count"; other keys stay as they are */
export const baseKey = (key) => key.replace(PLURAL, '');

/** Nested strings as [dotted key, text] pairs; empty strings count as not translated */
export const flatten = (node, prefix = '') =>
  Object.entries(node).flatMap(([k, v]) =>
    typeof v === 'string' ? (v === '' ? [] : [[prefix + k, v]]) : flatten(v, `${prefix}${k}.`)
  );
