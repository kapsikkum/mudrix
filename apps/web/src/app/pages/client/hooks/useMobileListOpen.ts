/**
 * Whether the phone layout shows the room list full screen with the tab bar. That layout belonged
 * to the old native app shell; the browser's phone layout keeps the sidebar drawer, so this is
 * always false on the web.
 */
export function useMobileListOpen(): boolean {
  return false;
}
