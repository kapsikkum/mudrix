/** Index a horizontal tab list moves to for a key, or null when the key is not a tab key. */
export function mediaPanelTabTarget(
  key: string,
  index: number,
  count: number,
  rtl = false
): number | null {
  if (count <= 0) return null;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  let step: number;
  if (key === 'ArrowRight') step = rtl ? -1 : 1;
  else if (key === 'ArrowLeft') step = rtl ? 1 : -1;
  else return null;
  return (index + step + count) % count;
}
