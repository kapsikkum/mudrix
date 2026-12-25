export const SCREEN_SHARE_SIZES = ['720', '1080', '1440', 'source'] as const;
export const SCREEN_SHARE_FPS = [15, 30, 60] as const;
export const SCREEN_SHARE_MBPS = [1, 2, 3, 5, 8, 10, 12, 15, 20] as const;

/** Height in pixels a share is scaled down to; 'source' keeps the size of the screen or window */
export type ScreenShareQuality = (typeof SCREEN_SHARE_SIZES)[number];
export type ScreenShareFps = (typeof SCREEN_SHARE_FPS)[number];

/** What someone chose */
export interface ScreenShareChoice {
  size: ScreenShareQuality;
  fps: ScreenShareFps;
  /** null picks one that fits the size and frame rate */
  mbps: number | null;
}

/** What a share is captured and sent with */
export interface ScreenShareSettings {
  /** null keeps the source's own size */
  maxHeight: number | null;
  fps: number;
  mbps: number;
  cursor: boolean;
}

const AUTOMATIC_MBPS: Record<ScreenShareQuality, Record<ScreenShareFps, number>> = {
  720: { 15: 1.5, 30: 2, 60: 4 },
  1080: { 15: 2.5, 30: 5, 60: 8 },
  1440: { 15: 5, 30: 8, 60: 12 },
  source: { 15: 6, 30: 10, 60: 15 },
};

export const automaticMbps = (size: ScreenShareQuality, fps: ScreenShareFps): number =>
  AUTOMATIC_MBPS[size]?.[fps] ?? AUTOMATIC_MBPS[1080][30];

export const SCREEN_SHARE_PRESETS = {
  dataSaver: { size: '720', fps: 30 },
  standard: { size: '1080', fps: 30 },
  text: { size: '1440', fps: 15 },
  smooth: { size: '1080', fps: 60 },
} as const satisfies Record<string, Omit<ScreenShareChoice, 'mbps'>>;

export type ScreenSharePreset = keyof typeof SCREEN_SHARE_PRESETS;

export const SCREEN_SHARE_PRESET_NAMES = Object.keys(SCREEN_SHARE_PRESETS) as ScreenSharePreset[];

/** The preset these choices are, if any */
export const presetOf = ({ size, fps, mbps }: ScreenShareChoice): ScreenSharePreset | undefined =>
  mbps === null
    ? SCREEN_SHARE_PRESET_NAMES.find(
        (name) => SCREEN_SHARE_PRESETS[name].size === size && SCREEN_SHARE_PRESETS[name].fps === fps
      )
    : undefined;

export function screenShareSettings(
  { size, fps, mbps }: ScreenShareChoice,
  cursor: boolean
): ScreenShareSettings {
  return {
    maxHeight: size === 'source' ? null : Number(size) || 1080,
    fps,
    mbps: mbps ?? automaticMbps(size, fps),
    cursor,
  };
}
