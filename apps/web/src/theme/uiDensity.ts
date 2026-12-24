export interface UiSizes {
  roomRow: number;
  roomAvatar: number;
  categoryHeader: number;
  memberRow: number;
  /** Two-line rows (name + status) in the DM list. */
  dmRow: number;
  roleHeader: number;
  spaceGap: number;
}

export const DESKTOP_SIZES: UiSizes = {
  roomRow: 40,
  roomAvatar: 32,
  categoryHeader: 26,
  memberRow: 48,
  dmRow: 48,
  roleHeader: 30,
  spaceGap: 6,
};

export const TOUCH_SIZES: UiSizes = {
  roomRow: 72,
  roomAvatar: 48,
  categoryHeader: 44,
  memberRow: 54,
  dmRow: 54,
  roleHeader: 42,
  spaceGap: 16,
};

/** Sidebar zoom stops in percent; the room list and member list scale by it. */
export const SIDEBAR_ZOOM_LEVELS = [80, 90, 100, 110, 125, 150];
export const DEFAULT_SIDEBAR_ZOOM = 100;
export const MIN_SIDEBAR_ZOOM = 50;
export const MAX_SIDEBAR_ZOOM = 200;

export function isSidebarZoom(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= MIN_SIDEBAR_ZOOM &&
    value <= MAX_SIDEBAR_ZOOM
  );
}

export function uiSizeVarName(key: keyof UiSizes): string {
  return `--wz-ui-${key}`;
}

export function uiSize(key: keyof UiSizes): string {
  return `var(${uiSizeVarName(key)}, ${DESKTOP_SIZES[key]}px)`;
}

export const SIDEBAR_ZOOM_VAR = '--wz-sidebar-zoom';

/** CSS `zoom` for sidebar rows, so their drawn size matches the virtualised lists' row heights. */
export const sidebarZoom = `var(${SIDEBAR_ZOOM_VAR}, 1)`;

export const TOUCH_UI = 'html[data-ui-scale="touch"]';

export const TOUCH_FIRST_QUERY = '(hover: none) and (pointer: coarse)';
