import { globalStyle, style } from '@vanilla-extract/css';
import { vars } from '@/theme/vars.css';
import { fontSize } from '@/theme/typeScale';

export const player = style({
  position: 'relative',
  width: '100%',
  height: '100%',
  borderRadius: vars.radius.md,
  overflow: 'hidden',
  backgroundColor: '#000',
});

export const playerCompact = style([player, { borderRadius: vars.radius.sm }]);

export const playerHost = style({
  position: 'absolute',
  inset: 0,
});

globalStyle(`${playerHost} iframe`, {
  display: 'block',
  width: '100%',
  height: '100%',
  border: 0,
});

export const playerError = style({
  position: 'absolute',
  inset: 0,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: '24px',
  textAlign: 'center',
  color: '#fff',
  fontSize: fontSize.sm,
  backgroundColor: 'rgba(0, 0, 0, 0.75)',
});

export const playerWaiting = style({
  position: 'absolute',
  left: '50%',
  bottom: '52px',
  transform: 'translateX(-50%)',
  padding: '6px 12px',
  borderRadius: '999px',
  color: '#fff',
  fontSize: fontSize.sm,
  backgroundColor: 'rgba(0, 0, 0, 0.7)',
  pointerEvents: 'none',
  whiteSpace: 'nowrap',
});

export const playerBar = style({
  position: 'absolute',
  left: '8px',
  right: '8px',
  bottom: '8px',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  flexWrap: 'wrap',
  rowGap: '6px',
  gap: '8px',
  pointerEvents: 'none',
});

export const playerControls = style({
  display: 'flex',
  alignItems: 'center',
  flex: 1,
  minWidth: 0,
  gap: '4px',
  padding: '2px 6px 2px 2px',
  borderRadius: '999px',
  backgroundColor: 'rgba(0, 0, 0, 0.55)',
  pointerEvents: 'auto',
});

export const playerTop = style({
  position: 'absolute',
  top: '8px',
  left: '8px',
  display: 'flex',
  alignItems: 'center',
  gap: '6px',
  maxWidth: 'calc(100% - 60px)',
});

export const viewersChip = style({
  display: 'inline-flex',
  alignItems: 'center',
  flexShrink: 0,
  gap: '4px',
  padding: '0 7px',
  borderRadius: '999px',
  background: 'rgba(0, 0, 0, 0.6)',
  color: '#fff',
  fontSize: fontSize.xs,
  fontWeight: 700,
  lineHeight: 1.67,
  fontVariantNumeric: 'tabular-nums',
  userSelect: 'none',
  pointerEvents: 'auto',
});

export const playerLabel = style({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '6px',
  minWidth: 0,
  padding: '0 8px',
  borderRadius: '999px',
  background: vars.color.live,
  color: '#fff',
  fontSize: fontSize.xs,
  fontWeight: 600,
  lineHeight: 1.67,
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  userSelect: 'none',
  pointerEvents: 'none',
});

const playerButtonBase = {
  pointerEvents: 'auto',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: '28px',
  height: '28px',
  flexShrink: 0,
  border: 'none',
  borderRadius: '50%',
  backgroundColor: 'rgba(0, 0, 0, 0.6)',
  color: '#fff',
  cursor: 'pointer',
} as const;

export const playerButton = style({
  ...playerButtonBase,
  ':hover': { backgroundColor: 'rgba(0, 0, 0, 0.85)' },
});

export const playerStop = style({
  ...playerButtonBase,
  ':hover': { backgroundColor: vars.color.error },
});

export const dialogBody = style({
  display: 'flex',
  flexDirection: 'column',
  gap: '10px',
});

export const dialogNote = style({
  fontSize: fontSize.xs,
  color: vars.color.textMuted,
  lineHeight: 1.45,
});

export const invite = style([
  player,
  {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: '12px',
    padding: '24px',
    textAlign: 'center',
    color: '#fff',
    background: '#0b0b0f',
  },
]);

export const inviteCompact = style([invite, { gap: '8px', padding: '10px' }]);

export const inviteIcon = style({ color: vars.color.danger });

export const inviteTitle = style({
  fontSize: fontSize.md,
  fontWeight: 600,
});

export const inviteBody = style({
  maxWidth: '360px',
  fontSize: fontSize.sm,
  lineHeight: 1.5,
  color: 'rgba(255, 255, 255, 0.72)',
});

export const inviteTrack = style({
  maxWidth: '100%',
  fontSize: fontSize.sm,
  fontWeight: 600,
  color: 'rgba(255, 255, 255, 0.88)',
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
});

export const inviteActions = style({
  display: 'flex',
  gap: '8px',
});

const inviteButton = {
  padding: '8px 16px',
  border: 'none',
  borderRadius: vars.radius.sm,
  fontSize: fontSize.sm,
  fontWeight: 600,
  cursor: 'pointer',
} as const;

export const invitePrimary = style({
  ...inviteButton,
  backgroundColor: vars.color.accent,
  color: vars.color.onAccent,
  ':hover': { backgroundColor: vars.color.accentHover },
});

export const inviteSecondary = style({
  ...inviteButton,
  backgroundColor: 'rgba(255, 255, 255, 0.12)',
  color: '#fff',
  ':hover': { backgroundColor: 'rgba(255, 255, 255, 0.2)' },
});

export const inviteLink = style({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '6px',
  fontSize: fontSize.xs,
  color: 'rgba(255, 255, 255, 0.72)',
  textDecoration: 'none',
  ':hover': { color: '#fff', textDecoration: 'underline' },
});

export const playerButtons = style({
  display: 'flex',
  flexDirection: 'row',
  gap: '6px',
  pointerEvents: 'auto',
});

const rangeTrack = {
  height: '4px',
  borderRadius: '2px',
  background:
    'linear-gradient(to right, #fff var(--progress, 0%), rgba(255, 255, 255, 0.25) var(--progress, 0%))',
} as const;

const rangeThumb = {
  width: '12px',
  height: '12px',
  border: 'none',
  borderRadius: '50%',
  backgroundColor: '#fff',
  boxShadow: '0 1px 4px rgba(0, 0, 0, 0.4)',
  opacity: 0,
} as const;

const range = {
  display: 'block',
  height: '16px',
  margin: 0,
  appearance: 'none',
  background: 'transparent',
  cursor: 'pointer',
  ':disabled': { cursor: 'default' },
  ':focus-visible': { outline: 'none' },
  selectors: {
    '&::-webkit-slider-runnable-track': rangeTrack,
    '&::-moz-range-track': rangeTrack,
    '&::-webkit-slider-thumb': { ...rangeThumb, appearance: 'none', marginTop: '-4px' },
    '&::-moz-range-thumb': rangeThumb,
    '&:hover:not(:disabled)::-webkit-slider-thumb, &:focus-visible::-webkit-slider-thumb': {
      opacity: 1,
    },
    '&:hover:not(:disabled)::-moz-range-thumb, &:focus-visible::-moz-range-thumb': { opacity: 1 },
  },
} as const;

export const playerSeek = style({ ...range, flex: 1, minWidth: '60px' });

export const playerTime = style({
  flexShrink: 0,
  padding: '0 2px',
  color: '#fff',
  fontSize: fontSize.xs,
  fontVariantNumeric: 'tabular-nums',
  whiteSpace: 'nowrap',
  userSelect: 'none',
});

export const playerTimeTotal = style({ color: 'rgba(255, 255, 255, 0.6)' });

export const playerVolume = style({
  display: 'inline-flex',
  alignItems: 'center',
  flexShrink: 0,
});

export const playerVolumePopover = style({
  selectors: {
    '&[data-popover]': {
      minWidth: 0,
      width: '40px',
      padding: 0,
      overflow: 'visible',
      border: '1px solid rgba(255, 255, 255, 0.08)',
      backgroundColor: 'rgba(0, 0, 0, 0.55)',
      boxShadow: 'none',
      borderRadius: '999px',
    },
  },
});

export const playerVolumePanel = style({
  position: 'relative',
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  height: '120px',
  color: '#fff',
});

export const playerVolumeSlider = style({
  ...range,
  position: 'absolute',
  top: '50%',
  left: '50%',
  width: '92px',
  transform: 'translate(-50%, -50%) rotate(-90deg)',
  selectors: {
    ...range.selectors,
    '&::-webkit-slider-thumb': { ...rangeThumb, appearance: 'none', marginTop: '-4px', opacity: 1 },
    '&::-moz-range-thumb': { ...rangeThumb, opacity: 1 },
  },
});

export const slot = style({
  position: 'relative',
  width: '100%',
  height: '100%',
  borderRadius: vars.radius.md,
  backgroundColor: '#000',
});

export const layer = style({
  position: 'absolute',
  zIndex: 1,
  overflow: 'hidden',
  borderRadius: vars.radius.md,
});

export const layerSelect = style({
  position: 'absolute',
  inset: 0,
  border: 'none',
  padding: 0,
  background: 'transparent',
  cursor: 'pointer',
});
