/** Which window buttons the desktop app draws: the Windows, KDE or macOS style, or the system's own. */
export type WindowControlsSetting = 'auto' | 'system' | 'windows' | 'kde' | 'mac';

export type DrawnControls = 'windows' | 'kde' | 'mac';

export type DesktopPlatform = 'windows' | 'mac' | 'linux';

/** The frame a native Wayland window was created with (shell init script). */
export type WaylandStartupFrame = 'system' | 'custom';

export function desktopPlatform(userAgent: string): DesktopPlatform {
  if (/Mac/.test(userAgent)) return 'mac';
  if (/Windows/.test(userAgent)) return 'windows';
  return 'linux';
}

/** The style Automatic draws on a platform (Linux: KDE; macOS draws none). */
function automaticStyle(platform: DesktopPlatform): DrawnControls {
  return platform === 'windows' ? 'windows' : 'kde';
}

/**
 * The buttons the app draws itself, or null when the window's own frame
 * supplies them. Automatic is the platform's style: Windows, and KDE's on
 * Linux. macOS keeps its native traffic lights whatever the setting says.
 *
 * On native Wayland the frame is whatever the window started with
 * (`startupFrame`, null when not native): a system start never draws, and a
 * custom start draws per the live setting. Switching the setting to System
 * on a custom start keeps the previously drawn style (or Automatic when
 * there is none yet) until restart, so the buttons never disappear from a
 * window that has no system frame to fall back on.
 */
export function drawnControls(
  setting: WindowControlsSetting | undefined,
  platform: DesktopPlatform,
  startupFrame: WaylandStartupFrame | null = null,
  previous: DrawnControls | null = null
): DrawnControls | null {
  if (platform === 'mac') return null;
  if (startupFrame === 'system') return null;
  if (startupFrame === 'custom') {
    if (!setting || setting === 'system') return previous ?? automaticStyle(platform);
    return setting === 'auto' ? automaticStyle(platform) : setting;
  }
  if (setting === 'system') return null;
  if (!setting || setting === 'auto') return automaticStyle(platform);
  return setting;
}
