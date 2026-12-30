/**
 * The timeline scrolls from its bottom (`flex-direction: column-reverse`): `scrollTop` is 0 at the newest message and
 * negative above it, so adding older messages, or one of them changing height, moves nothing that is below.
 */
export const distanceFromBottom = (scrollEl: HTMLElement): number =>
  Math.max(0, -scrollEl.scrollTop);

export const distanceFromTop = (scrollEl: HTMLElement): number =>
  Math.max(0, scrollEl.scrollHeight - scrollEl.clientHeight + scrollEl.scrollTop);

export const scrollToBottom = (scrollEl: HTMLElement, behavior?: 'auto' | 'instant' | 'smooth') => {
  scrollEl.scrollTo({ top: 0, behavior });
};

/** Whether any part of the child is in view, or within `margin` pixels above or below it */
export const isIntersectingScrollView = (
  scrollElement: HTMLElement,
  childElement: HTMLElement,
  margin = 0
): boolean => {
  const view = scrollElement.getBoundingClientRect();
  const child = childElement.getBoundingClientRect();
  return child.bottom > view.top - margin && child.top < view.bottom + margin;
};

export const isInScrollView = (scrollElement: HTMLElement, childElement: HTMLElement): boolean => {
  const view = scrollElement.getBoundingClientRect();
  const child = childElement.getBoundingClientRect();
  return child.top >= view.top && child.bottom <= view.bottom;
};

export const canFitInScrollView = (
  scrollElement: HTMLElement,
  childElement: HTMLElement
): boolean => childElement.offsetHeight < scrollElement.offsetHeight;

/** Open dialogs, menus and other layers that Escape (or a back gesture) closes first. */
export const OPEN_LAYER =
  '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [aria-modal="true"], [data-back-escape]';

/**
 * One step back for a back gesture: close the top layer or overlay, else go back in history.
 * Returns false when there was nothing to go back to.
 */
export function navigateBack(): boolean {
  if (document.querySelector(OPEN_LAYER)) {
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    return true;
  }
  const overlays = document.querySelectorAll<HTMLElement>('[data-back-dismiss]');
  const overlay = overlays[overlays.length - 1];
  if (overlay) {
    overlay.click();
    return true;
  }
  if (document.querySelector('[data-back-root]')) return false;
  const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
  if (idx > 0) {
    window.history.back();
    return true;
  }
  return false;
}
