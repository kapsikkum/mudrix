/** Clearance the hover toolbar needs above its message row (it sits 30px above the row and is
 *  about 38px tall), plus a small margin. */
export const TOOLBAR_ABOVE_ROW_CLEARANCE = 36;

/**
 * Whether the hover toolbar, which normally sits above its row, must instead go below it: when
 * the row is near the top of the timeline's scroll area, the part above the row is clipped by
 * the scroll container (under the room header) and cannot be clicked.
 */
export function shouldPlaceActionsBelowRow(rowTop: number, containerTop: number): boolean {
  return rowTop < containerTop + TOOLBAR_ABOVE_ROW_CLEARANCE;
}
