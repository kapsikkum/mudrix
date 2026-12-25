/** The same text for equal values, whatever the key order. */
function stableJson(value: unknown): string {
  if (!value || typeof value !== 'object') return JSON.stringify(value ?? null);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableJson(obj[k])}`)
    .join(',')}}`;
}

interface WithPreferences {
  preferences?: object;
}

/**
 * The settings in `after` that differ from `before`, preferences one by one. Only these are applied
 * when the account's settings change, so a choice made here that is not saved yet is not undone,
 * and only these are saved, so another device's newer value for the rest is kept.
 */
export function changedSettings<T extends WithPreferences>(
  before: Partial<T>,
  after: Partial<T>
): Partial<T> {
  const differing = (from: object, old: object) =>
    Object.fromEntries(
      Object.entries(from).filter(
        ([key, value]) => stableJson(value) !== stableJson((old as Record<string, unknown>)[key])
      )
    );
  const { preferences = {}, ...rest } = after;
  const out: Record<string, unknown> = differing(rest, before);
  const prefs = differing(preferences, before.preferences ?? {});
  if (Object.keys(prefs).length > 0) out.preferences = prefs;
  return out as Partial<T>;
}

/** `settings` with `changes` (from `changedSettings`) in it. */
export function withChanges<T extends WithPreferences>(
  settings: Partial<T>,
  changes: Partial<T>
): Partial<T> {
  const preferences = { ...settings.preferences, ...changes.preferences };
  return { ...settings, ...changes, preferences };
}
