export function getInitialAndHue(name: string): { initial: string; hue: number } {
  const safeName = name || '?';
  const code = safeName.codePointAt(0) ?? 63;
  const hue = Math.round((code * 137.508) % 360);
  // The first code point, not UTF-16 unit, so a name starting with an emoji keeps it whole.
  return { initial: Array.from(safeName)[0].toUpperCase(), hue };
}
