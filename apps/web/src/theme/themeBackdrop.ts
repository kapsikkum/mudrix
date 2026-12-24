import { hexToRgb, isHexColor, isLightColor, luminance, mixHex, readableAccent } from './colorMath';
import type { ThemeSpec } from './themeTokens';

/**
 * The optional gradient behind a custom theme's panels: one to five colours, the direction of the
 * gradient and how strongly it shows through. Pure helpers only (no styles), so they are easy to test.
 */
export interface ThemeBackdrop {
  colors: string[];
  /** Degrees, 0-360 */
  angle: number;
  /** 0 (barely there) to 100 (as strong as it gets) */
  intensity: number;
}

export type ThemeMode = 'dark' | 'light';

export const MAX_BACKDROP_COLORS = 5;
export const DEFAULT_BACKDROP: ThemeBackdrop = {
  colors: ['#5865f2', '#9b6bff'],
  angle: 135,
  intensity: 60,
};

const clampInt = (value: number, max: number) => Math.min(max, Math.max(0, Math.round(value)));

/** A well-formed backdrop from stored, synced or imported data; null when it isn't one. */
export function sanitizeBackdrop(raw: unknown): ThemeBackdrop | null {
  if (!raw || typeof raw !== 'object') return null;
  const { colors, angle, intensity } = raw as Record<string, unknown>;
  if (!Array.isArray(colors) || colors.length < 1 || colors.length > MAX_BACKDROP_COLORS) {
    return null;
  }
  if (!colors.every(isHexColor)) return null;
  if (typeof angle !== 'number' || !Number.isFinite(angle)) return null;
  if (typeof intensity !== 'number' || !Number.isFinite(intensity)) return null;
  return {
    colors: colors.map((c) => c.toLowerCase()),
    angle: clampInt(angle, 360),
    intensity: clampInt(intensity, 100),
  };
}

export function gradientOf(backdrop: Pick<ThemeBackdrop, 'colors' | 'angle'>): string {
  const [first] = backdrop.colors;
  if (backdrop.colors.length < 2) return `linear-gradient(${first}, ${first})`;
  return `linear-gradient(${backdrop.angle}deg, ${backdrop.colors.join(', ')})`;
}

/** How much of the theme's own background covers the gradient (0-1). */
const veil = (intensity: number) => 0.88 - (clampInt(intensity, 100) / 100) * 0.6;

const rgba = (hex: string, alpha: number) => `rgba(${hexToRgb(hex).join(', ')}, ${alpha})`;

/** The two backdrop variables the panels read: the gradient under a veil of the theme's backgrounds. */
export function backdropVars(
  backdrop: ThemeBackdrop,
  bgPrimary: string,
  bgSecondary: string
): Record<string, string> {
  const v = veil(backdrop.intensity);
  const layer = (bg: string, alpha: number) =>
    `linear-gradient(${rgba(bg, alpha)}, ${rgba(bg, alpha)}), ${gradientOf(backdrop)}`;
  return {
    '--wz-backdrop-primary': layer(bgPrimary, Number(v.toFixed(3))),
    '--wz-backdrop-secondary': layer(bgSecondary, Number(Math.min(1, v + 0.08).toFixed(3))),
  };
}

// --- A palette from a gradient -------------------------------------------------------------------

const NEUTRALS: Record<ThemeMode, { app: string; surface: string; raised: string; text: string }> =
  {
    dark: { app: '#0d0e12', surface: '#16171c', raised: '#202127', text: '#eceef3' },
    light: { app: '#e9ebef', surface: '#ffffff', raised: '#f1f2f5', text: '#15161b' },
  };

function saturation(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((c) => c / 255);
  const max = Math.max(r, g, b);
  return max === 0 ? 0 : (max - Math.min(r, g, b)) / max;
}

function average(colors: string[]): string {
  return colors.reduce((acc, c, i) => mixHex(acc, c, 1 / (i + 1)));
}

/** The most colourful gradient colour, nudged until it reads on the theme's backgrounds. */
function accentOf(colors: string[], light: boolean): string {
  let accent = [...colors].sort((a, b) => saturation(b) - saturation(a))[0];
  for (let i = 0; i < 10 && !light && luminance(accent) < 0.16; i += 1) {
    accent = mixHex(accent, '#ffffff', 0.15);
  }
  return readableAccent(accent, light);
}

/**
 * The nine colours of a custom theme, tinted by a gradient: neutral dark or light backgrounds with
 * some of the gradient mixed in, and its most colourful colour as the accent.
 */
export function specFromBackdrop(backdrop: ThemeBackdrop, mode: ThemeMode): ThemeSpec {
  const light = mode === 'light';
  const n = NEUTRALS[mode];
  const tint = average(backdrop.colors);
  // Some tint, but never so much that a light theme turns dark (or the other way round).
  let show = Math.min(0.35, 1 - veil(backdrop.intensity));
  let app = mixHex(n.app, tint, show);
  for (let i = 0; i < 6 && isLightColor(app) !== light; i += 1) {
    show /= 2;
    app = mixHex(n.app, tint, show);
  }
  const surface = mixHex(n.surface, tint, show * 0.85);
  const raised = mixHex(n.raised, tint, show * 0.7);
  const toward = light ? '#000000' : '#ffffff';
  const accent = accentOf(backdrop.colors, light);
  return {
    bgPrimary: app,
    bgSecondary: surface,
    bgTertiary: raised,
    accent,
    textPrimary: n.text,
    textMuted: mixHex(n.text, light ? '#ffffff' : '#000000', 0.38),
    border: mixHex(surface, toward, 0.1),
    msgMineBg: mixHex(accent, surface, light ? 0.78 : 0.5),
    msgOtherBg: raised,
  };
}

// --- Colour picker helpers -----------------------------------------------------------------------

const channel = (value: number) =>
  Math.round(Math.min(255, Math.max(0, value)))
    .toString(16)
    .padStart(2, '0');

export function hsvToHex(h: number, s: number, v: number): string {
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return (v - v * s * Math.max(0, Math.min(k, 4 - k, 1))) * 255;
  };
  return `#${channel(f(5))}${channel(f(3))}${channel(f(1))}`;
}

export function hexToHsv(hex: string): [number, number, number] {
  const [r, g, b] = hexToRgb(hex).map((c) => c / 255);
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  let h = 0;
  if (d) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
  }
  return [(h * 60 + 360) % 360, max ? d / max : 0, max];
}

/** Two or three colours a little apart on the colour wheel, for "Surprise me". */
export function randomBackdropColors(random: () => number = Math.random): string[] {
  const hue = random() * 360;
  const count = 2 + Math.floor(random() * 2);
  const spread = 30 + random() * 90;
  return Array.from({ length: count }, (_, i) =>
    hsvToHex((hue + i * spread) % 360, 0.55 + random() * 0.35, 0.6 + random() * 0.35)
  );
}
