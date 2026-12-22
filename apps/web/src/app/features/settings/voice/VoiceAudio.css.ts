import { style } from '@vanilla-extract/css';
import { vars } from '@/theme/vars.css';
import { fontSize } from '@/theme/typeScale';

const NARROW = '(max-width: 768px)';

export const buttonRow = style({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '8px',
  marginTop: '4px',
});

export const button = style({
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '6px',
  padding: '10px 16px',
  fontSize: fontSize.rem90,
  fontWeight: 500,
  color: vars.color.textPrimary,
  backgroundColor: vars.color.bgTertiary,
  borderRadius: vars.radius.sm,
  border: 'none',
  cursor: 'pointer',
  whiteSpace: 'nowrap',
  flexShrink: 0,
  ':hover': {
    backgroundColor: vars.color.bgHover,
  },
  ':disabled': {
    opacity: 0.5,
    cursor: 'not-allowed',
  },
});

export const iconButton = style([
  button,
  {
    padding: '8px',
  },
]);

export const preview = style({
  display: 'block',
  width: '100%',
  maxWidth: '320px',
  aspectRatio: '16 / 9',
  marginTop: '12px',
  borderRadius: vars.radius.md,
  backgroundColor: vars.color.bgTertiary,
  objectFit: 'cover',
  transform: 'scaleX(-1)',
  selectors: {
    '&[hidden]': { display: 'none' },
  },
});

export const soundRow = style({
  display: 'flex',
  gap: '8px',
  alignItems: 'center',
  padding: '12px 0',
});

export const soundLabel = style({
  flexShrink: 0,
  minWidth: '96px',
  fontSize: fontSize.rem95,
  fontWeight: 500,
  color: vars.color.textPrimary,
});

export const soundSelect = style({
  flex: 1,
  minWidth: 0,
});

export const volumeSlider = style({
  flex: 1,
  minWidth: 0,
});

/** As wide as "100%", so the slider keeps its length while the number changes. */
export const volumeValue = style({
  minWidth: '44px',
  textAlign: 'right',
  fontSize: fontSize.rem85,
  fontVariantNumeric: 'tabular-nums',
  color: vars.color.textMuted,
});

export const kindRow = style({
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
  padding: '6px 0',
});

export const kindLabel = style({
  flex: 1,
  minWidth: 0,
  fontSize: fontSize.rem95,
  fontWeight: 500,
  color: vars.color.textPrimary,
  '@media': {
    [NARROW]: { flex: '0 0 96px' },
  },
});

export const kindSelect = style({
  width: '260px',
  minWidth: 0,
  display: 'flex',
  flexDirection: 'column',
  '@media': {
    [NARROW]: { width: 'auto', flex: 1 },
  },
});
