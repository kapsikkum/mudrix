/**
 * The desktop app always raises its own banners; the OS notification settings control them.
 * A browser keeps the stored preference, which follows its notification permission prompt.
 */
export function effectiveNotificationBanners(
  stored: boolean | undefined,
  desktop: boolean
): boolean {
  return desktop || stored === true;
}
