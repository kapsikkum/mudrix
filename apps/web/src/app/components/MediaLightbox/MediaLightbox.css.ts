import { globalStyle, style } from '@vanilla-extract/css';
import { vars } from '@/theme/vars.css';
import { fadeIn, fast, med } from '@/theme/animations.css';
import { PANEL_OVERLAY_QUERY } from '@/const/breakpoints';
import { fontSize } from '@/theme/typeScale';
import { safeInlineEnd } from '@/theme/direction.css';

// The lightbox covers the title bar: keep its area (and the backdrop under
// the picture) out of the window's drag region on frameless native Wayland,
// so picture drags and clicks stay with the viewer.
const noDrag = { WebkitAppRegion: 'no-drag' } as Record<string, string>;

export const overlay = style({
  ...noDrag,
  position: 'fixed',
  inset: 0,
  zIndex: 8000,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  // A zoomed picture is moved by its transform; it must never make the page scroll.
  overflow: 'hidden',
  animation: `${fadeIn} ${fast} ease`,
});

// The room viewer's thumbnail strip takes the bottom of the screen: the picture and toolbar move up.
export const overlayWithStrip = style({});
const STRIP_HEIGHT = 'calc(68px + env(safe-area-inset-bottom))';
const withStrip = `${overlayWithStrip} &`;
// A fitted picture must stay clear of the close button and of the toolbar (and, when present, the
// thumbnail strip under it). The viewer measures those and sets the reserves as CSS variables on
// the overlay, so a toolbar that wraps on a narrow screen reserves its real height; the fallbacks
// suit the usual single-row bar.
const FIT_MAX_HEIGHT =
  'calc(100dvh - var(--lb-top-reserve, 64px) - var(--lb-bottom-reserve, 76px))';

// The dimming behind the picture; on phones it is solid black and fades as the picture is dragged away.
export const backdrop = style({
  ...noDrag,
  position: 'absolute',
  inset: 0,
  willChange: 'opacity',
  backgroundColor: 'rgba(0,0,0,0.85)',
  '@media': {
    [PANEL_OVERLAY_QUERY]: { backgroundColor: '#000' },
  },
});

// Everything that follows the finger when the viewer is swiped down.
export const dragLayer = style({
  ...noDrag,
  position: 'absolute',
  inset: 0,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  // Touches belong to the viewer's own pinch, pan and swipe handling.
  touchAction: 'none',
  outline: 'none',
  // Centre the picture between the reserves, not in the whole viewport: with a tall wrapped
  // toolbar the bottom reserve is much larger than the top one, and centring in the full
  // viewport would still tuck the picture's foot behind the toolbar.
  paddingTop: 'var(--lb-top-reserve, 64px)',
  paddingBottom: 'var(--lb-bottom-reserve, 76px)',
});

// The close button and toolbar; a tap on the picture hides them.
export const chrome = style({
  position: 'fixed',
  inset: 0,
  pointerEvents: 'none',
  transition: 'opacity 180ms ease',
  selectors: {
    '&[data-hidden="true"]': { opacity: 0 },
  },
});

// Hidden chrome must not catch taps meant for the picture. (A descendant selector cannot go in
// the style's own `selectors`.)
globalStyle(`${chrome}[data-hidden="true"] *`, { pointerEvents: 'none' });

export const mediaWrap = style({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  maxWidth: '90vw',
  maxHeight: FIT_MAX_HEIGHT,
  position: 'relative',
  willChange: 'transform',
  selectors: {
    // The zoomed picture is laid out against the window (position: fixed), and `will-change: transform`
    // would make this wrapper its reference instead, sending the picture to the wrapper's corner.
    '&[data-zoomed="true"]': { willChange: 'auto' },
  },
  '@media': {
    [PANEL_OVERLAY_QUERY]: { maxWidth: '100vw', maxHeight: FIT_MAX_HEIGHT },
  },
});

export const spoilerSlide = style({
  position: 'relative',
  width: 'min(80vw, 560px)',
  height: 'min(70vh, 420px)',
  maxHeight: FIT_MAX_HEIGHT,
  borderRadius: vars.radius.sm,
  overflow: 'hidden',
  backgroundColor: 'rgba(0,0,0,0.35)',
});

export const placeholder = style({
  position: 'relative',
  width: 'min(80vw, 560px)',
  height: 'min(70vh, 420px)',
  maxHeight: FIT_MAX_HEIGHT,
  borderRadius: vars.radius.sm,
  overflow: 'hidden',
  backgroundColor: '#000',
});

export const image = style({
  maxWidth: '90vw',
  maxHeight: FIT_MAX_HEIGHT,
  objectFit: 'contain',
  borderRadius: vars.radius.sm,
  userSelect: 'none',
  cursor: 'zoom-in',
  willChange: 'transform',
  '@media': {
    // Edge to edge on phones, like a photo viewer.
    [PANEL_OVERLAY_QUERY]: { maxWidth: '100vw', maxHeight: FIT_MAX_HEIGHT, borderRadius: 0 },
  },
});

// Zoomed: laid out against the viewport and moved with a transform as the pointer pans.
export const imageZoomed = style({
  position: 'fixed',
  top: 0,
  insetInlineStart: 0,
  maxWidth: 'none',
  maxHeight: 'none',
  objectFit: 'contain',
  userSelect: 'none',
  cursor: 'zoom-out',
  willChange: 'transform',
  touchAction: 'none',
});

export const imageDragging = style({ cursor: 'grabbing' });

export const video = style({
  maxWidth: '90vw',
  maxHeight: FIT_MAX_HEIGHT,
  borderRadius: vars.radius.sm,
  backgroundColor: '#000',
  outline: 'none',
});

export const fullResLoading = style({
  position: 'absolute',
  top: '50%',
  left: '50%',
  transform: 'translate(-50%, -50%)',
  width: '36px',
  height: '36px',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  borderRadius: '50%',
  backgroundColor: 'rgba(0,0,0,0.5)',
  pointerEvents: 'none',
  animation: `${fadeIn} ${med} ease 250ms both`,
});

export const fullResSpinner = style({
  selectors: {
    [`${fullResLoading} &`]: {
      borderColor: 'rgba(255,255,255,0.25)',
      borderTopColor: '#fff',
    },
  },
});

export const closeBtn = style({
  position: 'fixed',
  top: 'calc(16px + env(safe-area-inset-top))',
  insetInlineEnd: `calc(16px + ${safeInlineEnd})`,
  pointerEvents: 'auto',
  width: '40px',
  height: '40px',
  borderRadius: '50%',
  border: 'none',
  backgroundColor: 'rgba(0,0,0,0.5)',
  color: '#fff',
  fontSize: fontSize.xl,
  cursor: 'pointer',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  zIndex: 8001,
  ':hover': {
    backgroundColor: 'rgba(0,0,0,0.7)',
  },
});

export const toolbar = style({
  position: 'fixed',
  bottom: 'calc(24px + env(safe-area-inset-bottom))',
  left: '50%',
  transform: 'translateX(-50%)',
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '8px',
  width: 'max-content',
  maxWidth: 'calc(100vw - 32px)',
  backgroundColor: 'rgba(0,0,0,0.6)',
  padding: '6px 12px',
  borderRadius: vars.radius.md,
  zIndex: 8001,
  color: '#fff',
  fontSize: fontSize.sm,
  userSelect: 'none',
  pointerEvents: 'auto',
  selectors: {
    [withStrip]: { bottom: `calc(${STRIP_HEIGHT} + 12px)` },
  },
  '@media': {
    // A bar across the bottom that wraps; swiping replaces the previous and next buttons.
    [PANEL_OVERLAY_QUERY]: {
      left: 'calc(12px + env(safe-area-inset-left))', // eslint-disable-line rtl/logical-properties -- safe areas are physical
      right: 'calc(12px + env(safe-area-inset-right))', // eslint-disable-line rtl/logical-properties
      bottom: 'calc(12px + env(safe-area-inset-bottom))',
      transform: 'none',
      flexWrap: 'wrap',
      justifyContent: 'flex-start',
    },
  },
});

export const toolbarMeta = style({
  display: 'flex',
  flexDirection: 'column',
  lineHeight: 1.3,
  marginInlineEnd: '4px',
});

export const senderName = style({
  fontWeight: 600,
  fontSize: fontSize.sm,
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  maxWidth: '160px',
});

export const imageName = style({
  fontSize: fontSize.xs,
  opacity: 0.7,
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  maxWidth: '160px',
});

export const zoomBtn = style({
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: '28px',
  height: '28px',
  border: 'none',
  borderRadius: '6px',
  background: 'rgba(255,255,255,0.15)',
  color: '#fff',
  cursor: 'pointer',
  fontSize: fontSize.md,
  fontWeight: 600,
  lineHeight: 1,
  ':hover': {
    background: 'rgba(255,255,255,0.25)',
  },
  ':disabled': {
    opacity: 0.35,
    cursor: 'default',
  },
});

export const zoomLabel = style({
  fontSize: fontSize.sm,
  fontWeight: 600,
  opacity: 0.85,
  minWidth: '44px',
  textAlign: 'center',
  border: 'none',
  background: 'transparent',
  color: '#fff',
  cursor: 'pointer',
  padding: '2px 4px',
  borderRadius: vars.radius.sm,
  ':hover': {
    background: 'rgba(255,255,255,0.15)',
  },
  ':disabled': {
    cursor: 'default',
    opacity: 0.85,
  },
});

export const downloadBtn = style({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '4px',
  border: 'none',
  background: 'rgba(255,255,255,0.15)',
  color: '#fff',
  padding: '4px 10px',
  borderRadius: '6px',
  cursor: 'pointer',
  fontSize: fontSize.sm,
  fontWeight: 500,
  whiteSpace: 'nowrap',
  textDecoration: 'none',
  ':hover': {
    background: 'rgba(255,255,255,0.25)',
    textDecoration: 'none',
  },
});

export const actionBtn = style([downloadBtn]);

export const counter = style({
  fontSize: fontSize.xs,
  opacity: 0.8,
  marginInlineEnd: '4px',
  minWidth: '40px',
  textAlign: 'center',
});

export const navBtn = style({
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: '28px',
  height: '28px',
  border: 'none',
  borderRadius: '6px',
  background: 'rgba(255,255,255,0.15)',
  color: '#fff',
  cursor: 'pointer',
  marginInlineEnd: '6px',
  ':hover': {
    background: 'rgba(255,255,255,0.25)',
  },
  '@media': {
    [PANEL_OVERLAY_QUERY]: { display: 'none' },
  },
});

export const loading = style({
  minWidth: '120px',
  minHeight: '120px',
  borderRadius: vars.radius.sm,
  backgroundColor: 'rgba(255,255,255,0.15)',
  animation: `${fadeIn} 1.2s ease infinite alternate`,
});
