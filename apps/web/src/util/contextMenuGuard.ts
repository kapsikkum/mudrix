const NATIVE_MENU_TARGETS =
  'input, textarea, select, [contenteditable]:not([contenteditable="false"]), a[href]';

function hasTextSelection(): boolean {
  const selection = window.getSelection();
  return Boolean(selection && !selection.isCollapsed && selection.toString().trim());
}

/**
 * Right-clicks show the app's own menus only. The browser menu stays for text fields, links,
 * selected text, and when Shift is held.
 */
export function installContextMenuGuard(): void {
  if (import.meta.env.DEV) return;
  // On the window, so it runs after every document listener (LocalMediaMenu opens only for
  // right-clicks nothing else has handled, and checks defaultPrevented for that)
  window.addEventListener('contextmenu', (e) => {
    if (e.defaultPrevented || e.shiftKey) return;
    const target = e.target instanceof Element ? e.target : null;
    if (target?.closest(NATIVE_MENU_TARGETS) || hasTextSelection()) return;
    e.preventDefault();
  });
}
