// Served names for the bundled dictionaries. The `.txt` suffix is load-bearing: Tauri's asset
// protocol falls back to `text/html` for unknown file extensions (its mime table knows `.txt`
// but not `.aff`/`.dic`), and the CEF runtime injects its initialization scripts into any
// `text/html` response, wrapping the file in an HTML document. Hunspell then parses garbage
// as an empty dictionary and every word reads as misspelled. As `.txt` the files are served
// `text/plain` and byte-for-byte raw everywhere. Keep in sync with the serving map in
// vite.config.ts (spellcheckDictionariesPlugin), which maps these back to the
// `dictionary-<lang>` package files `index.aff` / `index.dic` / `license`.
export const DICTIONARY_AFF_FILE = 'index.aff.txt';
export const DICTIONARY_DIC_FILE = 'index.dic.txt';

export type DictionaryPayload = {
  aff: Uint8Array;
  dic: Uint8Array;
  affContentType: string | null;
  dicContentType: string | null;
};

export function isHtmlContentType(contentType: string | null | undefined): boolean {
  return (contentType ?? '').trim().toLowerCase().startsWith('text/html');
}

const utf8 = new TextDecoder();

/** True when the payload opens with markup instead of Hunspell text (e.g. an HTML-wrapped response). */
function looksLikeHtml(bytes: Uint8Array): boolean {
  for (const b of bytes.subarray(0, 64)) {
    if (
      b === 0xef ||
      b === 0xbb ||
      b === 0xbf ||
      b === 0x20 ||
      b === 0x09 ||
      b === 0x0a ||
      b === 0x0d
    ) {
      continue; // BOM / whitespace before the first real byte
    }
    return b === 0x3c; // '<'
  }
  return false;
}

/**
 * The word count on a `.dic` file's first line, or null when it is not a plain number.
 * Every bundled dictionary-* package starts its `.dic` this way.
 */
export function dicWordCount(dic: Uint8Array): number | null {
  const head = utf8.decode(dic.subarray(0, 128));
  const newline = head.indexOf('\n');
  const firstLine = (newline === -1 ? head : head.slice(0, newline)).replace(/^\uFEFF/, '').trim();
  if (!/^\d+$/.test(firstLine)) return null;
  const count = Number(firstLine);
  return Number.isSafeInteger(count) && count > 0 ? count : null;
}

/**
 * Rejects a fetched dictionary that is not raw Hunspell text (above all an HTML-wrapped
 * response), so the caller can treat the language as unloadable — no spellchecking — instead
 * of marking every word incorrect. Throws on any doubt.
 */
export function assertDictionaryPayload(payload: DictionaryPayload): void {
  const { aff, dic, affContentType, dicContentType } = payload;
  if (
    !aff.length ||
    !dic.length ||
    isHtmlContentType(affContentType) ||
    isHtmlContentType(dicContentType) ||
    looksLikeHtml(aff) ||
    looksLikeHtml(dic) ||
    dicWordCount(dic) === null
  ) {
    throw new Error('invalid spellcheck dictionary payload');
  }
}
