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

/** How a drawn title bar's drag and double-click are handled. Exactly one path may act. */
export interface TitleBarDragHandling {
  /** React's manual handlers call `startDragging`/`toggleMaximize` themselves. */
  manual: boolean;
  /** Whether the header carries `data-tauri-drag-region` (the unit Tauri's injected `drag.js` keys off). */
  dragRegionAttribute: boolean;
}

/**
 * On Linux/X11 a `data-tauri-drag-region` header gets Tauri's injected `drag.js`
 * handling (a second `start_dragging`, and a `toggle_maximize` racing React's),
 * while the CEF X11 shell needs the manual handlers — the injected script is
 * not guaranteed there. So X11 uses the manual handlers alone and carries no
 * drag-region attribute. Everywhere else the attribute stays and no manual
 * handler is attached: macOS/Windows keep the injected script, native Wayland
 * keeps its CSS `-webkit-app-region` dragging (custom frame) or the system
 * frame's own dragging (system frame), and the browser build is unaffected.
 */
export function titleBarDragHandling(
  isDesktop: boolean,
  platform: DesktopPlatform,
  nativeWayland: boolean
): TitleBarDragHandling {
  const manual = isDesktop && platform === 'linux' && !nativeWayland;
  return { manual, dragRegionAttribute: !manual };
}

/** The slice of a mouse event the manual title-bar handlers decide on. */
export interface TitleBarMouseEventLike {
  button: number;
  detail: number;
  target: { closest: (selector: string) => unknown };
}

const INTERACTIVE_TARGET = 'button, input, textarea, select, a';

/** A primary press on the title bar itself (not the second click of a double-click, not a control). */
export function shouldStartWindowDrag(event: TitleBarMouseEventLike): boolean {
  if (event.button !== 0) return false;
  if (event.detail > 1) return false;
  return !event.target.closest(INTERACTIVE_TARGET);
}

/** A double-click on the title bar itself (not on a control inside it). */
export function shouldToggleWindowMaximize(event: TitleBarMouseEventLike): boolean {
  return !event.target.closest(INTERACTIVE_TARGET);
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
