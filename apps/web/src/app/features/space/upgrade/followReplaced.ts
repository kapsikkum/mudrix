/** An upgraded space's id and the one that took its place */
export type Replaced = readonly [old: string, current: string];

/** The same value with the ids of upgraded spaces, wherever they are in it, replaced by the new ones */
export function followReplaced<T>(value: T, replaced: readonly Replaced[]): T {
  const before = JSON.stringify(value) as string | undefined;
  if (before === undefined) return value;
  const after = replaced.reduce((text, [old, current]) => text.replaceAll(old, current), before);
  return after === before ? value : (JSON.parse(after) as T);
}
