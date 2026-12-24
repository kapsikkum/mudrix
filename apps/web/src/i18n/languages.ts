// The languages are the files in packages/i18n/locales, so adding one there is enough. English is
// bundled with the app as the fallback (see ./index.ts); every other file becomes a chunk of its
// own that loads only when someone picks that language.
const SOURCE = 'en';

const files = import.meta.glob<Record<string, unknown>>(
  ['../../../../packages/i18n/locales/*.json', '!../../../../packages/i18n/locales/en.json'],
  { import: 'default' }
);

/** Loads a language's strings, by language code; English is not in here */
export const LOCALE_LOADERS: Record<string, () => Promise<Record<string, unknown>>> =
  Object.fromEntries(
    Object.entries(files).map(([path, load]) => [
      path.slice(path.lastIndexOf('/') + 1, -'.json'.length),
      load,
    ])
  );

/** Language codes, English first and the rest by code */
export const SUPPORTED_LANGUAGES: string[] = [
  SOURCE,
  ...Object.keys(LOCALE_LOADERS).sort((a, b) => a.localeCompare(b)),
];

export function isSupportedLanguage(code: string): boolean {
  return SUPPORTED_LANGUAGES.includes(code);
}

/** A language's name in that language ("Deutsch", "日本語"), from the browser */
export function languageLabel(code: string): string {
  try {
    const name = new Intl.DisplayNames([code], { type: 'language' }).of(code) ?? code;
    return name.charAt(0).toLocaleUpperCase(code) + name.slice(1);
  } catch {
    return code;
  }
}

/** A language's name in the language the app is shown in, when that differs from its own name */
export function languageHint(code: string, displayLanguage: string): string | undefined {
  try {
    const name = new Intl.DisplayNames([displayLanguage], { type: 'language' }).of(code);
    if (!name) return undefined;
    const hint = name.charAt(0).toLocaleUpperCase(displayLanguage) + name.slice(1);
    return hint === languageLabel(code) ? undefined : hint;
  } catch {
    return undefined;
  }
}

/** The flag of the region a language is most likely spoken in, as an emoji ('' when unknown) */
export function languageFlag(code: string): string {
  try {
    const region = new Intl.Locale(code).maximize().region ?? '';
    if (!/^[A-Z]{2}$/.test(region)) return '';
    return String.fromCodePoint(...[...region].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65));
  } catch {
    return '';
  }
}

export function detectBrowserLanguage(): string {
  const candidates =
    navigator.languages && navigator.languages.length > 0
      ? navigator.languages
      : [navigator.language];
  const byLowercase = new Map(SUPPORTED_LANGUAGES.map((code) => [code.toLowerCase(), code]));
  for (const candidate of candidates) {
    if (!candidate) continue;
    const lower = candidate.toLowerCase();
    const match = byLowercase.get(lower) ?? byLowercase.get(lower.split('-')[0]);
    if (match) return match;
  }
  return SOURCE;
}
