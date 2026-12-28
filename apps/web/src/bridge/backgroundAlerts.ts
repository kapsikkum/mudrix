/**
 * Whether an alert must go outside the app (browser/desktop notification, attention request)
 * because the person is not looking at it. The inputs are already desktop-aware
 * (`isAppVisible`/`isAppFocused` from windowActivity): on Tauri a window behind another app
 * reports `document.hasFocus()` true, so the DOM answer alone misses backgrounded desktop state.
 */
export function shouldNotifyReminderInBackground(isVisible: boolean, isFocused: boolean): boolean {
  return !(isVisible && isFocused);
}

export function shouldRequestAttentionForIncomingCall(isFocused: boolean): boolean {
  return !isFocused;
}
