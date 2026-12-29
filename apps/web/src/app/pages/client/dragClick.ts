import type { DragEndEvent } from '@dnd-kit/core';

/** dnd-kit swallows clicks for 50 ms after a drag ends */
const CLICKS_AGAIN_MS = 60;

/** Whether the mouse was let go over the row it was pressed on, so nothing was dragged anywhere */
export function releasedInPlace({
  activatorEvent,
  active,
  delta,
}: Pick<DragEndEvent, 'activatorEvent' | 'active' | 'delta'>): boolean {
  const { clientX, clientY } = activatorEvent as MouseEvent;
  const row = active.rect.current.initial;
  // A finger has no position here: holding a row is not a tap
  if (!row || clientX === undefined) return false;
  const x = clientX + delta.x;
  const y = clientY + delta.y;
  return x >= row.left && x <= row.right && y >= row.top && y <= row.bottom;
}

/**
 * A mouse that slips a few pixels during a click starts a drag, which drops the click. When that
 * drag went nowhere, this clicks what was pressed after all.
 */
export function clickIfReleasedInPlace(event: DragEndEvent): void {
  const { target } = event.activatorEvent;
  if (!(target instanceof Element) || !releasedInPlace(event)) return;
  setTimeout(() => {
    if (target.isConnected) target.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  }, CLICKS_AGAIN_MS);
}
