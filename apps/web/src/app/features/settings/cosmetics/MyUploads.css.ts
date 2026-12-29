import { style } from '@vanilla-extract/css';
import { fast } from '@/theme/animations.css';
import { fontSize } from '@/theme/typeScale';
import { vars } from '@/theme/vars.css';

export const header = style({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '12px',
  marginBottom: '12px',
});

export const group = style({
  selectors: { '& + &': { marginTop: '20px' } },
});

export const groupTitle = style({
  margin: '0 0 8px',
  fontSize: fontSize.sm,
  fontWeight: 600,
  color: vars.color.textPrimary,
});

const list = { display: 'grid', gap: '12px', margin: 0, padding: 0, listStyle: 'none' } as const;

export const grid = style({
  ...list,
  gridTemplateColumns: 'repeat(auto-fill, minmax(136px, 1fr))',
});

// Nameplates are wide strips
export const gridWide = style({
  ...list,
  gridTemplateColumns: 'repeat(auto-fill, minmax(min(240px, 100%), 1fr))',
});

export const tile = style({
  display: 'flex',
  flexDirection: 'column',
  minWidth: 0,
  overflow: 'hidden',
  border: `1px solid ${vars.color.border}`,
  borderRadius: vars.radius.md,
  backgroundColor: vars.color.bgSecondary,
  selectors: {
    '&[data-worn]': { borderColor: vars.color.accent },
  },
});

export const wear = style({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: '100%',
  padding: '12px',
  border: 'none',
  backgroundColor: vars.color.bgTertiary,
  cursor: 'pointer',
  transition: `background-color ${fast}`,
  selectors: {
    '&:hover:not(:disabled)': { backgroundColor: vars.color.bgHover },
    '&:focus-visible': { outline: `2px solid ${vars.color.accent}`, outlineOffset: '-2px' },
    '&:disabled': { cursor: 'default' },
  },
});

export const stage = style({
  position: 'relative',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  height: '104px',
  minWidth: '88px',
});

// The same share of the avatar a decoration covers on a real profile
export const decorationArt = style({
  position: 'absolute',
  top: '50%',
  left: '50%',
  width: '67px',
  height: '67px',
  maxWidth: 'none',
  objectFit: 'contain',
  transform: 'translate(-50%, -50%)',
});

// A small stand-in for the profile card that effects and frames are drawn on
export const card = style({
  position: 'relative',
  width: '64px',
  height: '88px',
  borderRadius: vars.radius.sm,
  backgroundColor: vars.color.bgPrimary,
  overflow: 'hidden',
});

export const cardBanner = style({
  position: 'absolute',
  insetInline: 0,
  top: 0,
  height: '26px',
  backgroundColor: vars.color.bgActive,
});

export const cardAvatar = style({
  position: 'absolute',
  insetInlineStart: '7px',
  top: '16px',
  width: '20px',
  height: '20px',
  borderRadius: '50%',
  backgroundColor: vars.color.textMuted,
});

export const effectArt = style({
  position: 'absolute',
  top: '8px',
  left: '50%',
  width: '64px',
  height: '88px',
  maxWidth: 'none',
  objectFit: 'cover',
  objectPosition: 'top',
  borderRadius: vars.radius.sm,
  transform: 'translateX(-50%)',
});

export const frameArt = style({
  position: 'absolute',
  top: '50%',
  left: '50%',
  width: '88px',
  height: '104px',
  maxWidth: 'none',
  objectFit: 'contain',
  transform: 'translate(-50%, -50%)',
});

export const plate = style({
  position: 'relative',
  display: 'flex',
  alignItems: 'center',
  width: '100%',
  height: '42px',
  paddingInline: '12px',
  borderRadius: vars.radius.sm,
  backgroundColor: 'rgba(0, 0, 0, 0.25)',
  overflow: 'hidden',
});

export const plateArt = style({
  position: 'absolute',
  inset: 0,
  width: '100%',
  height: '100%',
  objectFit: 'cover',
});

export const plateName = style({
  position: 'relative',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  fontSize: fontSize.sm,
  fontWeight: 600,
  color: '#ffffff',
  textShadow: '0 1px 3px rgba(0, 0, 0, 0.8)',
});

export const caption = style({
  display: 'flex',
  alignItems: 'center',
  gap: '4px',
  minHeight: '44px',
  paddingBlock: '4px',
  paddingInline: '10px 4px',
});

export const text = style({
  flex: 1,
  minWidth: 0,
  display: 'flex',
  flexDirection: 'column',
  lineHeight: 1.3,
});

export const name = style({
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  fontSize: fontSize.sm,
  color: vars.color.textPrimary,
});

export const worn = style({ fontSize: fontSize.xs, color: vars.color.textMuted });
