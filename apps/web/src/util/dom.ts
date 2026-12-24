export type ScrollInfo = {
  offsetTop: number;
  top: number;
  height: number;
  viewHeight: number;
  scrollable: boolean;
};

export const getScrollInfo = (target: HTMLElement): ScrollInfo => ({
  offsetTop: Math.round(target.offsetTop),
  top: Math.round(target.scrollTop),
  height: Math.round(target.scrollHeight),
  viewHeight: Math.round(target.offsetHeight),
  scrollable: target.scrollHeight > target.offsetHeight,
});

export const scrollToBottom = (scrollEl: HTMLElement, behavior?: 'auto' | 'instant' | 'smooth') => {
  scrollEl.scrollTo({
    top: Math.round(scrollEl.scrollHeight - scrollEl.offsetHeight),
    behavior,
  });
};

export const isIntersectingScrollView = (
  scrollElement: HTMLElement,
  childElement: HTMLElement
): boolean => {
  const scrollTop = scrollElement.offsetTop + scrollElement.scrollTop;
  const scrollBottom = scrollTop + scrollElement.offsetHeight;

  const childTop = childElement.offsetTop;
  const childBottom = childTop + childElement.clientHeight;

  if (childTop >= scrollTop && childTop < scrollBottom) return true;
  if (childBottom > scrollTop && childBottom <= scrollBottom) return true;
  if (childTop < scrollTop && childBottom > scrollBottom) return true;
  return false;
};

export const isInScrollView = (scrollElement: HTMLElement, childElement: HTMLElement): boolean => {
  const scrollTop = scrollElement.offsetTop + scrollElement.scrollTop;
  const scrollBottom = scrollTop + scrollElement.offsetHeight;
  return (
    childElement.offsetTop >= scrollTop &&
    childElement.offsetTop + childElement.offsetHeight <= scrollBottom
  );
};

export const canFitInScrollView = (
  scrollElement: HTMLElement,
  childElement: HTMLElement
): boolean => childElement.offsetHeight < scrollElement.offsetHeight;

/** Saves `blob` as a download named `filename` (through the desktop shell when it has one). */
export function downloadBlob(blob: Blob, filename: string): void {
  // The desktop shell writes the file itself: a webview download would go through WebView2's own
  // download manager, which asks for permission (and asks once per file when there are several).
  const saveDownload = window.desktopAPI?.saveDownload;
  if (saveDownload) {
    blob
      .arrayBuffer()
      .then((bytes) => saveDownload(new Uint8Array(bytes), filename))
      .catch((err) => console.warn('[desktop] save failed', err));
    return;
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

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
