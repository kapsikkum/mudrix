export const DOCKED_GAP = 16;
/** Room for the ring around whoever speaks */
export const DOCKED_RING = 3;
export const DOCKED_VIDEO = { width: 356, height: 200 };
export const DOCKED_BUBBLE = { width: 136, height: 136 };

const MIN_SCALE = 0.25;
const STEP = 0.02;

interface Size {
  width: number;
  height: number;
}

function wrappedHeight(items: Size[], scale: number, width: number): number {
  let total = 0;
  let rowWidth = 0;
  let rowHeight = 0;
  for (const item of items) {
    const itemWidth = item.width * scale;
    if (rowWidth > 0 && rowWidth + DOCKED_GAP + itemWidth > width) {
      total += rowHeight + DOCKED_GAP;
      rowWidth = 0;
      rowHeight = 0;
    }
    if (itemWidth > width) return Infinity;
    rowWidth += (rowWidth > 0 ? DOCKED_GAP : 0) + itemWidth;
    rowHeight = Math.max(rowHeight, item.height * scale);
  }
  return total + rowHeight;
}

/** How far the people and videos of a docked call shrink for all of them to fit its area */
export function dockedScale(items: Size[], area: Size): number {
  if (area.width <= 0 || area.height <= 0) return 1;
  const width = area.width - 2 * DOCKED_RING;
  const height = area.height - 2 * DOCKED_RING;
  for (let scale = 1; scale > MIN_SCALE; scale -= STEP) {
    if (wrappedHeight(items, scale, width) <= height) return scale;
  }
  return MIN_SCALE;
}
