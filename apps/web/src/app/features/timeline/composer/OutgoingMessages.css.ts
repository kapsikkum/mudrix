import { keyframes, style } from '@vanilla-extract/css';
import { vars } from '@/theme/vars.css';
import { med } from '@/theme/animations.css';
import { flipX } from '@/theme/direction';
import { chatSize } from '../chatDisplay';
import { msgContentClassicGroupedOwn, msgContentClassicOwn } from '../Timeline.css';

const MEDIA_WIDTH = '320px';

// The own bubble has the accent colour itself, so there the bar and its text take the bubble's
const inOwnBubble = `${msgContentClassicOwn} &, ${msgContentClassicGroupedOwn} &`;

export const sender = style({ color: vars.color.accent });

export const content = style({
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'flex-start',
  gap: '6px',
  color: vars.color.textPrimary,
  fontSize: chatSize(0.95),
  lineHeight: '1.55',
  wordBreak: 'break-word',
});

export const text = style({ maxWidth: '100%' });

export const mediaRow = style({
  display: 'flex',
  flexWrap: 'wrap',
  gap: '4px',
  maxWidth: MEDIA_WIDTH,
});

// Dimmed until it is out, like any message that is still being sent
const mediaBase = style({
  display: 'block',
  borderRadius: vars.radius.sm,
  backgroundColor: vars.color.bgTertiary,
  opacity: 0.6,
});

export const media = style([
  mediaBase,
  { maxWidth: `min(${MEDIA_WIDTH}, 100%)`, maxHeight: '420px' },
]);

export const mediaTile = style([
  mediaBase,
  { width: '104px', height: '104px', objectFit: 'cover' },
]);

export const spoiler = style({ filter: 'blur(14px)' });

export const status = style({
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
  width: MEDIA_WIDTH,
  maxWidth: '100%',
});

export const cancel = style({ selectors: { [inOwnBubble]: { color: 'inherit' } } });

export const track = style({
  flex: 1,
  minWidth: 0,
  height: '4px',
  borderRadius: '999px',
  backgroundColor: vars.color.bgActive,
  overflow: 'hidden',
  selectors: {
    [inOwnBubble]: { backgroundColor: 'color-mix(in srgb, currentColor 25%, transparent)' },
  },
});

export const fill = style({
  height: '100%',
  borderRadius: '999px',
  backgroundColor: vars.color.accent,
  transition: `width ${med} ease`,
  selectors: { [inOwnBubble]: { backgroundColor: 'currentColor' } },
});

const slide = keyframes({
  '0%': { transform: `translateX(${flipX('-100%')})` },
  '100%': { transform: `translateX(${flipX('250%')})` },
});

export const fillUnknown = style([
  fill,
  { width: '40%', animation: `${slide} 1.2s ease-in-out infinite` },
]);

export const label = style({
  flexShrink: 0,
  fontSize: chatSize(0.78),
  color: vars.color.textMuted,
  fontVariantNumeric: 'tabular-nums',
  selectors: { [inOwnBubble]: { color: 'inherit' } },
});
