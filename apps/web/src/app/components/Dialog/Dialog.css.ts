import { PANEL_OVERLAY_QUERY } from '@/const/breakpoints';
import { globalStyle, style, styleVariants } from '@vanilla-extract/css';
import { vars } from '@/theme/vars.css';
import { fadeIn, scaleIn, med } from '@/theme/animations.css';
import { zIndex } from '@/theme/zIndex';
import { fontSize } from '@/theme/typeScale';

// Overlays sit over the title bar: keep their whole area out of the window's
// drag region on frameless native Wayland (inner clicks are unaffected).
const noDrag = { WebkitAppRegion: 'no-drag' } as Record<string, string>;

export const overlay = style({
  ...noDrag,
  position: 'fixed',
  inset: 0,
  backgroundColor: vars.scrim.modal,
  zIndex: zIndex.dialog,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding:
    'calc(24px + var(--safe-top)) calc(24px + var(--safe-right)) calc(24px + var(--safe-bottom)) calc(24px + var(--safe-left))',
  animation: `${fadeIn} ${med} ease`,
  '@media': {
    '(max-width: 768px)': {
      padding:
        'calc(16px + var(--safe-top)) calc(16px + var(--safe-right)) calc(16px + var(--safe-bottom)) calc(16px + var(--safe-left))',
    },
  },
});

const panelBase = style({
  ...noDrag,
  backgroundColor: vars.color.bgSecondary,
  border: `1px solid ${vars.color.border}`,
  borderRadius: vars.radius.md,
  display: 'flex',
  flexDirection: 'column',
  maxHeight: '90vh',
  overflow: 'hidden',
  width: '100%',
  willChange: 'transform',
  backfaceVisibility: 'hidden',
  animation: `${scaleIn} ${med} ease`,
});

export const panel = style([panelBase, { outline: 'none' }]);

// Clicks between the panel and what floats beside it still reach the overlay
export const withAside = style({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: '100%',
  maxHeight: '100%',
  minHeight: 0,
  pointerEvents: 'none',
});
globalStyle(`${withAside} > *`, { pointerEvents: 'auto' });

export const panelPrimary = style({
  backgroundColor: vars.color.bgPrimary,
});

export const panelFullscreenMobile = style({
  '@media': {
    [PANEL_OVERLAY_QUERY]: {
      position: 'fixed',
      top: 'var(--safe-top)',
      right: 'var(--safe-right)', // eslint-disable-line rtl/logical-properties -- safe areas are physical
      bottom: 'var(--safe-bottom)',
      left: 'var(--safe-left)', // eslint-disable-line rtl/logical-properties
      width: 'auto !important',
      maxWidth: 'none !important',
      height: 'auto !important',
      maxHeight: 'none !important',
      borderRadius: 0,
      // Edge to edge, so there is no box outline to draw.
      border: 'none',
    },
  },
});

export const sizes = styleVariants({
  sm: { maxWidth: '380px' },
  md: { maxWidth: '460px' },
  lg: { maxWidth: '520px' },
  xl: { maxWidth: '640px' },
});

export const header = style({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  padding: '16px 20px',
  borderBottom: `1px solid ${vars.color.border}`,
  flexShrink: 0,
});

export const title = style({
  fontSize: fontSize.rem110,
  fontWeight: 600,
  color: vars.color.textPrimary,
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
});

export const titleGroup = style({
  display: 'flex',
  flexDirection: 'column',
  gap: '2px',
  minWidth: 0,
});

export const subtitle = style({
  fontSize: fontSize.sm,
  color: vars.color.textMuted,
});

export const titleIcon = style({
  display: 'flex',
  alignItems: 'center',
  color: vars.color.accent,
});

/** Holds the scrolling body and the below-fold fade, so the fade sits above the footer. */
export const bodyWrap = style({
  position: 'relative',
  display: 'flex',
  flexDirection: 'column',
  flex: 1,
  minHeight: 0,
});

/** Gradient into the panel colour with a chevron: more content waits below the fold. */
export const scrollFade = style({
  position: 'absolute',
  insetInline: 0,
  bottom: 0,
  height: '40px',
  display: 'flex',
  alignItems: 'flex-end',
  justifyContent: 'center',
  paddingBottom: '6px',
  pointerEvents: 'none',
  color: vars.color.textMuted,
  zIndex: zIndex.raised,
});

export const visuallyHidden = style({
  position: 'absolute',
  width: '1px',
  height: '1px',
  overflow: 'hidden',
  clip: 'rect(0 0 0 0)',
  whiteSpace: 'nowrap',
});

export const body = style({
  padding: '20px 24px',
  display: 'flex',
  flexDirection: 'column',
  gap: '12px',
  overflowY: 'auto',
  flex: 1,
  minHeight: 0,
});

export const footer = style({
  display: 'flex',
  flexWrap: 'wrap',
  justifyContent: 'flex-end',
  gap: '8px',
  padding: '12px 24px 20px',
  flexShrink: 0,
});

export const dialogMessage = style({
  color: vars.color.textMuted,
  fontSize: fontSize.rem95,
  margin: 0,
  whiteSpace: 'pre-line',
});
