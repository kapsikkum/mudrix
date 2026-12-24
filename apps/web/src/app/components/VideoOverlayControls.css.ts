import { style } from '@vanilla-extract/css';
import { vars } from '@/theme/vars.css';
import { fast } from '@/theme/animations.css';
import { fontSize } from '@/theme/typeScale';

// The overlay covers its relatively-positioned wrapper (the timeline's media box, or the
// lightbox's media wrap) but never takes pointer events itself: only the bar at the bottom
// does, so the rest of the video stays clickable (native click-to-play and friends).
export const root = style({
  position: 'absolute',
  inset: 0,
  zIndex: 2,
  pointerEvents: 'none',
});

// Hidden until the pointer is over the bar (which, being hit-testable, also puts the root in
// its :hover state), the bar holds focus, or the video is paused — the last keeps the controls
// reachable before playback starts and after it ends.
export const bar = style({
  position: 'absolute',
  insetInlineStart: 0,
  insetInlineEnd: 0,
  bottom: 0,
  display: 'flex',
  alignItems: 'center',
  gap: '6px',
  padding: '20px 8px 6px',
  color: '#fff',
  backgroundImage: 'linear-gradient(to top, rgba(0, 0, 0, 0.65) 0%, rgba(0, 0, 0, 0) 100%)',
  backdropFilter: 'blur(2px)',
  WebkitBackdropFilter: 'blur(2px)',
  opacity: 0,
  pointerEvents: 'auto',
  transition: `opacity ${fast}`,
  selectors: {
    [`${root}:hover &`]: { opacity: 1 },
    [`${root}:focus-within &`]: { opacity: 1 },
    [`${root}[data-paused="true"] &`]: { opacity: 1 },
  },
});

export const button = style({
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  flexShrink: 0,
  width: '28px',
  height: '28px',
  padding: 0,
  border: 'none',
  borderRadius: vars.radius.sm,
  background: 'transparent',
  color: 'inherit',
  cursor: 'pointer',
  transition: `background-color ${fast}`,
  ':hover': { backgroundColor: 'rgba(255, 255, 255, 0.2)' },
  ':focus-visible': { outline: `2px solid ${vars.color.accent}` },
});

export const seek = style({
  flex: 1,
  minWidth: 0,
  height: '20px',
  margin: 0,
  cursor: 'pointer',
  accentColor: vars.color.accent,
});

export const time = style({
  flexShrink: 0,
  fontSize: fontSize.xs,
  fontVariantNumeric: 'tabular-nums',
  whiteSpace: 'nowrap',
});
