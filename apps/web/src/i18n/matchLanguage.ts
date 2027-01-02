/** A locale's language and script in lower case ("zh-CN" -> "zh-hans"), '' when it isn't a locale */
function withScript(code: string): string {
  try {
    const { language, script } = new Intl.Locale(code).maximize();
    return `${language}-${script}`.toLowerCase();
  } catch {
    return '';
  }
}

/** The first of `supported` that one of the browser's `locales` (best first) asks for */
export function matchLanguage(
  locales: readonly (string | undefined)[],
  supported: readonly string[]
): string | undefined {
  const byLowercase = new Map(supported.map((code) => [code.toLowerCase(), code]));
  const missed = new Set<string>();
  for (const locale of locales) {
    if (!locale) continue;
    const lower = locale.toLowerCase();
    const base = lower.split('-')[0];
    // Browsers list a plain "zh" after "zh-TW". It means Traditional Chinese there, not "zh-Hans".
    const sameAsMissed = lower === base && missed.has(base);
    const match =
      byLowercase.get(lower) ??
      byLowercase.get(base) ??
      (sameAsMissed ? undefined : byLowercase.get(withScript(locale)));
    if (match) return match;
    missed.add(base);
  }
  return undefined;
}
