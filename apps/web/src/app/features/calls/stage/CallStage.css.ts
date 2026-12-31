import { globalStyle, keyframes, style } from '@vanilla-extract/css';
import { vars } from '@/theme/vars.css';
import { fast } from '@/theme/animations.css';
import { fontSize } from '@/theme/typeScale';
import { DOCKED_BUBBLE, DOCKED_GAP, DOCKED_RING, DOCKED_VIDEO } from './dockedScale';

const CONTROL_BAR_SPACE = 76;
const DISCORD_SPEAKING = '#23a55a';

// The stage fills the call view up to the title bar: keep it (and the tile
// user menu) out of the window's drag region on frameless native Wayland.
const noDrag = { WebkitAppRegion: 'no-drag' } as Record<string, string>;

export const stage = style({
  ...noDrag,
  position: 'relative',
  width: '100%',
  height: '100%',
  display: 'flex',
  flexDirection: 'column',
  padding: `12px 12px ${CONTROL_BAR_SPACE}px`,
  boxSizing: 'border-box',
  overflow: 'hidden',
});

export const stageCompact = style([stage, { padding: '6px' }]);

const AREA_GAP = 8;
const STRIP_HEIGHT = 104;

export const area = style({
  flex: 1,
  minHeight: 0,
  display: 'flex',
  flexDirection: 'column',
  justifyContent: 'center',
  gap: `${AREA_GAP}px`,
  containerType: 'size',
});

export const grid = style({
  flex: 1,
  minHeight: 0,
  width: '100%',
  margin: '0 auto',
  display: 'flex',
  flexWrap: 'wrap',
  gap: '8px',
  justifyContent: 'center',
  alignContent: 'center',
});

export const gridItem = style({ aspectRatio: '16 / 9', flexShrink: 0 });

export const stageMain = style({
  display: 'flex',
  justifyContent: 'center',
  flexShrink: 0,
});

// --focus-ratio is the focused video's width divided by its height
const FOCUS_RATIO = `var(--focus-ratio, ${16 / 9})`;

export const stageFocus = style({
  position: 'relative',
  aspectRatio: FOCUS_RATIO,
  width: `min(100cqw, calc(100cqh * ${FOCUS_RATIO}))`,
  flexShrink: 0,
  containerType: 'inline-size',
});

export const stageMainFill = style({
  display: 'flex',
  flex: 1,
  minHeight: 0,
});

export const stageFocusFill = style({
  position: 'relative',
  flex: 1,
  minWidth: 0,
  minHeight: 0,
});

export const stageFocusWithStrip = style([
  stageFocus,
  { width: `min(100cqw, calc((100cqh - ${STRIP_HEIGHT + AREA_GAP}px) * ${FOCUS_RATIO}))` },
]);

// Puts the strip of other people away and brings it back; shown while hovering the focused tile
export const stripToggle = style({
  position: 'absolute',
  left: '50%',
  bottom: '10px',
  zIndex: 4,
  transform: 'translateX(-50%)',
  display: 'inline-flex',
  alignItems: 'center',
  gap: '6px',
  padding: '4px 12px',
  borderRadius: vars.radius.pill,
  border: 'none',
  backgroundColor: 'rgba(0, 0, 0, 0.7)',
  color: '#fff',
  fontSize: '0.78rem',
  fontWeight: 600,
  whiteSpace: 'nowrap',
  cursor: 'pointer',
  opacity: 0,
  transition: `opacity ${fast}, background-color ${fast}`,
  ':hover': { backgroundColor: 'rgba(0, 0, 0, 0.85)' },
  ':focus-visible': { opacity: 1, outline: `2px solid ${vars.color.accent}` },
  '@media': { '(hover: none)': { opacity: 1 } },
  // A portrait tile has no room for it between the name and the buttons
  '@container': { '(max-width: 340px)': { bottom: '48px' } },
});

globalStyle(`${stageFocus}:hover ${stripToggle}`, { opacity: 1 });

export const strip = style({
  display: 'flex',
  justifyContent: 'safe center',
  gap: '8px',
  height: `${STRIP_HEIGHT}px`,
  flexShrink: 0,
  overflowX: 'auto',
});

export const stripItem = style({
  height: '100%',
  aspectRatio: '16 / 9',
  flexShrink: 0,
});

export const tile = style({
  position: 'relative',
  width: '100%',
  height: '100%',
  borderRadius: vars.radius.md,
  overflow: 'hidden',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  backgroundColor: vars.color.bgTertiary,
  containerType: 'size',
  selectors: {
    '&::after': {
      content: '""',
      position: 'absolute',
      inset: 0,
      zIndex: 2,
      borderRadius: 'inherit',
      boxShadow: 'inset 0 0 0 2px transparent',
      transition: `box-shadow ${fast}`,
      pointerEvents: 'none',
    },
  },
});

export const tileScreen = style({ backgroundColor: '#000' });

export const tileSpeaking = style({
  selectors: { '&::after': { boxShadow: `inset 0 0 0 3px ${DISCORD_SPEAKING}` } },
});

export const tileFocused = style({});

export const tileClickable = style({
  cursor: 'pointer',
  ':focus-visible': { outline: `2px solid ${vars.color.accent}`, outlineOffset: '2px' },
});

export const backdrop = style({
  position: 'absolute',
  inset: 0,
  opacity: 0.85,
});

export const avatar = style({
  position: 'relative',
  display: 'inline-flex',
  borderRadius: '50%',
});

export const avatarLayer = style({
  position: 'absolute',
  inset: 0,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  pointerEvents: 'none',
  '@container': {
    '(max-height: 140px)': { bottom: '26px' },
  },
});

export const avatarWrap = style({
  position: 'relative',
  width: 'min(40cqh, 104px)',
  height: 'min(40cqh, 104px)',
  '@container': {
    '(max-height: 140px)': {
      width: 'min(45cqh, calc(100cqh - 36px))',
      height: 'min(45cqh, calc(100cqh - 36px))',
    },
  },
});

export const avatarCircle = style({
  position: 'relative',
  width: '100%',
  height: '100%',
  borderRadius: '50%',
  overflow: 'hidden',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  transition: `box-shadow ${fast}`,
  boxShadow: '0 0 0 0 transparent',
});

export const avatarCircleSpeaking = style([
  avatarCircle,
  {
    boxShadow: `0 0 0 3px ${DISCORD_SPEAKING}`,
  },
]);

export const avatarImg = style({
  position: 'absolute',
  inset: 0,
  width: '100%',
  height: '100%',
  objectFit: 'cover',
});

export const avatarDecoration = style({
  position: 'absolute',
  top: '50%',
  left: '50%',
  width: '120%',
  height: '120%',
  maxWidth: 'none',
  maxHeight: 'none',
  transform: 'translate(-50%, -50%)',
});

export const video = style({
  position: 'absolute',
  inset: 0,
  width: '100%',
  height: '100%',
  objectFit: 'cover',
  backgroundColor: '#000',
});

export const videoContain = style({ objectFit: 'contain', backgroundColor: 'transparent' });

export const mirrored = style({ transform: 'scaleX(-1)' });

export const label = style({
  position: 'absolute',
  insetInlineStart: '8px',
  bottom: '8px',
  maxWidth: 'calc(100% - 16px)',
  display: 'flex',
  alignItems: 'center',
  gap: '6px',
  padding: '4px 8px',
  borderRadius: vars.radius.sm,
  backgroundColor: 'rgba(0, 0, 0, 0.6)',
  color: '#fff',
  fontSize: fontSize.xs,
  fontWeight: 600,
});

export const labelName = style({
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
});

export const mutedIcon = style({ flexShrink: 0, color: vars.color.danger });

export const liveRow = style({
  position: 'absolute',
  top: '8px',
  insetInlineStart: '8px',
  display: 'flex',
  alignItems: 'center',
  gap: '6px',
});

export const viewersChip = style({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '4px',
  padding: '0 8px',
  borderRadius: '999px',
  background: 'rgba(0, 0, 0, 0.6)',
  color: '#ffffff',
  fontSize: fontSize.xs,
  fontWeight: 600,
  lineHeight: 1.5,
  fontVariantNumeric: 'tabular-nums',
  userSelect: 'none',
});

/** The quality badge on our own stream; clickable to change its frame rate */
export const qualityChipButton = style([
  viewersChip,
  {
    border: 'none',
    fontFamily: 'inherit',
    cursor: 'pointer',
    transition: `background-color ${fast}`,
    ':hover': { background: 'rgba(0, 0, 0, 0.8)' },
  },
]);

export const liveBadge = style({
  padding: '0 8px',
  borderRadius: '999px',
  background: vars.color.live,
  color: '#fff',
  fontSize: fontSize.xs,
  fontWeight: 600,
  lineHeight: 1.5,
  userSelect: 'none',
});

export const keyMissing = style({
  position: 'absolute',
  top: '8px',
  left: '50%',
  transform: 'translateX(-50%)',
  display: 'inline-flex',
  alignItems: 'center',
  gap: '6px',
  maxWidth: 'calc(100% - 96px)',
  padding: '4px 10px',
  borderRadius: '999px',
  backgroundColor: 'rgba(0, 0, 0, 0.65)',
  color: '#ffd166',
  fontSize: fontSize.xs,
  fontWeight: 600,
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  zIndex: 2,
});

export const badge = style({
  position: 'absolute',
  top: '8px',
  insetInlineStart: '8px',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: '28px',
  height: '28px',
  borderRadius: '50%',
  backgroundColor: 'rgba(0, 0, 0, 0.55)',
  color: vars.color.warning,
});

const pop = keyframes({
  '0%': { transform: 'scale(0.4)', opacity: 0 },
  '20%': { transform: 'scale(1.15)', opacity: 1 },
  '80%': { transform: 'scale(1)', opacity: 1 },
  '100%': { transform: 'scale(1)', opacity: 0 },
});

export const reaction = style({
  position: 'absolute',
  top: '8px',
  insetInlineEnd: '10px',
  fontSize: fontSize.xxl,
  animation: `${pop} 3s ease-out forwards`,
  pointerEvents: 'none',
});

export const dockedRow = style({
  flex: 1,
  minHeight: 0,
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  alignContent: 'safe center',
  justifyContent: 'safe center',
  gap: `${DOCKED_GAP}px`,
  padding: `${DOCKED_RING}px`,
  overflow: 'hidden auto',
});

export const dockedVideo = style({
  width: `calc(${DOCKED_VIDEO.width}px * var(--docked-scale))`,
  aspectRatio: '16 / 9',
  flexShrink: 0,
});

export const bubble = style({
  position: 'relative',
  display: 'inline-flex',
  flexShrink: 0,
});

export const bubbleRing = style({
  display: 'inline-flex',
  width: `calc(${DOCKED_BUBBLE.width}px * var(--docked-scale, 1))`,
  aspectRatio: '1',
  overflow: 'hidden',
  borderRadius: '50%',
  boxShadow: '0 0 0 3px transparent',
  transition: `box-shadow ${fast}`,
});

export const bubbleRingSpeaking = style([
  bubbleRing,
  { boxShadow: `0 0 0 3px ${DISCORD_SPEAKING}` },
]);

export const bubbleMuted = style({
  position: 'absolute',
  insetInlineEnd: '6px',
  bottom: '6px',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: '32px',
  height: '32px',
  borderRadius: '50%',
  backgroundColor: vars.color.bgTertiary,
  color: vars.color.danger,
  border: `3px solid ${vars.color.bgTertiary}`,
  boxSizing: 'border-box',
});

export const bubbleHand = style({
  position: 'absolute',
  insetInlineStart: '-4px',
  top: '-4px',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: '24px',
  height: '24px',
  borderRadius: '50%',
  backgroundColor: 'rgba(0, 0, 0, 0.55)',
  color: vars.color.warning,
});

export const bubbleReaction = style([
  reaction,
  { top: '-10px', insetInlineEnd: '-14px', fontSize: fontSize.xl },
]);

export const previewHidden = style({
  padding: '0 16px',
  color: 'rgba(255, 255, 255, 0.7)',
  fontSize: fontSize.sm,
  textAlign: 'center',
});

export const empty = style({
  margin: 'auto',
  color: vars.color.textMuted,
  fontSize: fontSize.sm,
});

export const tileMenuBtn = style({
  position: 'absolute',
  insetInlineEnd: '8px',
  bottom: '8px',
  zIndex: 3,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: '28px',
  height: '28px',
  borderRadius: '50%',
  border: 'none',
  backgroundColor: 'rgba(0, 0, 0, 0.6)',
  color: '#fff',
  cursor: 'pointer',
  opacity: 0,
  transition: `opacity ${fast}, background-color ${fast}`,
  ':hover': { backgroundColor: 'rgba(0, 0, 0, 0.8)' },
  ':focus-visible': { opacity: 1, outline: `2px solid ${vars.color.accent}` },
});

globalStyle(`${tile}:hover ${tileMenuBtn}`, { opacity: 1 });

export const tileFullscreenBtn = style([tileMenuBtn, { insetInlineEnd: '42px' }]);

export const videoHiddenBadge = style({
  position: 'absolute',
  insetInlineEnd: '8px',
  bottom: '8px',
  zIndex: 3,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: '28px',
  height: '28px',
  borderRadius: '50%',
  backgroundColor: 'rgba(0, 0, 0, 0.6)',
  color: '#fff',
});

export const tileMenuBtnShifted = style([tileMenuBtn, { insetInlineEnd: '42px' }]);
export const tileFullscreenBtnShifted = style([tileMenuBtn, { insetInlineEnd: '76px' }]);

globalStyle(`${tile}:fullscreen`, { borderRadius: 0 });
globalStyle(`${tile}:fullscreen ${video}`, { objectFit: 'contain' });

export const watchOverlay = style({
  position: 'absolute',
  inset: 0,
  zIndex: 1,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  backgroundColor: 'rgba(0, 0, 0, 0.35)',
});

export const watchBtn = style({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '8px',
  padding: '8px 16px',
  border: 'none',
  borderRadius: '999px',
  backgroundColor: 'rgba(255, 255, 255, 0.92)',
  color: '#111',
  fontSize: fontSize.sm,
  fontWeight: 600,
  cursor: 'pointer',
  boxShadow: '0 4px 14px rgba(0, 0, 0, 0.35)',
  transition: `transform ${fast}, background-color ${fast}`,
  ':hover': { backgroundColor: '#fff', transform: 'scale(1.04)' },
  ':focus-visible': { outline: `2px solid ${vars.color.accent}`, outlineOffset: '2px' },
});

export const userMenu = style({
  ...noDrag,
  position: 'fixed',
  zIndex: 6500,
  width: '220px',
  display: 'flex',
  flexDirection: 'column',
  padding: '6px',
  backgroundColor: vars.color.bgSecondary,
  border: `1px solid ${vars.color.border}`,
  borderRadius: vars.radius.md,
  boxShadow: '0 8px 28px rgba(0,0,0,0.35)',
});

export const userMenuName = style({
  padding: '6px 8px 4px',
  fontSize: fontSize.sm,
  fontWeight: 600,
  color: vars.color.textPrimary,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
});

export const userMenuRow = style({
  display: 'flex',
  alignItems: 'center',
  gap: '10px',
  padding: '8px',
  minHeight: '36px',
  boxSizing: 'border-box',
});

export const userMenuIcon = style({ flexShrink: 0, color: vars.color.textMuted });

export const userMenuText = style({
  flex: 1,
  minWidth: 0,
  fontSize: fontSize.sm,
  color: vars.color.textPrimary,
});

export const userMenuDivider = style({
  height: '1px',
  margin: '2px 4px',
  backgroundColor: vars.color.border,
});

export const userMenuItem = style({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'flex-start',
  gap: '10px',
  padding: '8px',
  borderRadius: vars.radius.sm,
  border: 'none',
  background: 'none',
  color: vars.color.textPrimary,
  fontSize: fontSize.sm,
  textAlign: 'start',
  cursor: 'pointer',
  transition: `background-color ${fast}`,
  ':hover': { backgroundColor: vars.color.bgHover },
});

export const userMenuItemDanger = style([userMenuItem, { color: vars.color.danger }]);

export const userMenuCheck = style({ flexShrink: 0, color: vars.color.accent });

export const bubbleRingSmall = style({ width: '72px' });

const ringPulseKeyframes = keyframes({
  '0%': { boxShadow: `0 0 0 0 rgba(${vars.color.accentRgb}, 0.6)` },
  '70%': { boxShadow: `0 0 0 18px rgba(${vars.color.accentRgb}, 0)` },
  '100%': { boxShadow: `0 0 0 0 rgba(${vars.color.accentRgb}, 0)` },
});

export const ringPulse = style({
  animation: `${ringPulseKeyframes} 1.6s ease-out infinite`,
});

export const calling = style({
  flex: 1,
  minHeight: 0,
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '12px',
});

export const callingRow = style({
  display: 'flex',
  alignItems: 'center',
  gap: '28px',
});

export const callingStatus = style({
  color: vars.color.textPrimary,
  fontSize: fontSize.md,
  fontWeight: 600,
  textAlign: 'center',
});

const connectingSpin = keyframes({ to: { transform: 'rotate(360deg)' } });

export const connectingSpinner = style({
  flexShrink: 0,
  width: '11px',
  height: '11px',
  borderRadius: '50%',
  border: '2px solid rgba(255, 255, 255, 0.3)',
  borderTopColor: '#fff',
  animation: `${connectingSpin} 0.8s linear infinite`,
});

export const connecting = style({ opacity: 0.5 });

export const bubbleConnecting = style({
  position: 'absolute',
  insetInlineStart: '6px',
  bottom: '6px',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: '32px',
  height: '32px',
  borderRadius: '50%',
  backgroundColor: vars.color.bgTertiary,
});
