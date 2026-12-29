import { style } from '@vanilla-extract/css';
import { fast } from '@/theme/animations.css';
import { fontSize } from '@/theme/typeScale';
import { vars } from '@/theme/vars.css';
import { zIndex } from '@/theme/zIndex';

/** Beside the settings window */
export const floating = style({
  display: 'flex',
  flexDirection: 'column',
  gap: '12px',
  minHeight: 0,
});

/** On top of the page, where the window has no room beside it */
export const inPage = style({
  display: 'flex',
  flexDirection: 'column',
  gap: '12px',
  width: '100%',
  maxWidth: '320px',
  margin: '0 auto 16px',
});

export const worn = style({
  flexShrink: 0,
  margin: 0,
  padding: '4px 0',
  listStyle: 'none',
  borderRadius: vars.radius.md,
  border: `1px solid ${vars.color.border}`,
  backgroundColor: vars.color.bgPrimary,
  selectors: { '&:empty': { display: 'none' } },
});

export const wornRow = style({
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
  paddingBlock: '2px',
  paddingInline: '12px 6px',
});

export const wornKind = style({
  flex: '0 0 84px',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  fontSize: fontSize.sm,
  color: vars.color.textMuted,
});

// Wraps instead of scrolling, so every kind is always in sight
export const tabs = style({
  display: 'flex',
  flexWrap: 'wrap',
  gap: '4px',
  marginBottom: '16px',
  padding: '4px',
  borderRadius: vars.radius.md,
  backgroundColor: vars.color.bgTertiary,
});

export const tab = style({
  flex: '1 0 auto',
  minHeight: '36px',
  paddingBlock: '6px',
  paddingInline: '10px',
  '@media': { '(max-width: 768px)': { paddingInline: '6px' } },
  border: 'none',
  borderRadius: vars.radius.sm,
  background: 'transparent',
  color: vars.color.textMuted,
  fontSize: fontSize.sm,
  fontWeight: 600,
  cursor: 'pointer',
  transition: `background-color ${fast}, color ${fast}`,
  selectors: {
    '&:hover:not([aria-selected="true"])': {
      backgroundColor: vars.color.bgHover,
      color: vars.color.textPrimary,
    },
    '&[aria-selected="true"]': {
      backgroundColor: vars.color.accent,
      color: vars.color.onAccent,
    },
    '&:focus-visible': { outline: `2px solid ${vars.color.accent}`, outlineOffset: '2px' },
  },
});

export const group = style({ marginTop: '24px' });

export const groupHeader = style({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '12px',
  minHeight: '32px',
  marginBottom: '8px',
});

export const groupTitle = style({
  minWidth: 0,
  margin: 0,
  fontSize: fontSize.sm,
  fontWeight: 600,
  color: vars.color.textPrimary,
  overflowWrap: 'anywhere',
});

export const groupSource = style({
  marginInlineStart: '8px',
  fontWeight: 400,
  color: vars.color.textMuted,
});

const list = { display: 'grid', gap: '10px', margin: 0, padding: 0, listStyle: 'none' } as const;

export const grid = style({
  ...list,
  gridTemplateColumns: 'repeat(auto-fill, minmax(104px, 1fr))',
});

export const gridWide = style({
  ...list,
  gridTemplateColumns: 'repeat(auto-fill, minmax(min(200px, 100%), 1fr))',
});

export const tile = style({
  display: 'flex',
  flexDirection: 'column',
  minWidth: 0,
  overflow: 'hidden',
  border: `1px solid ${vars.color.border}`,
  borderRadius: vars.radius.md,
  backgroundColor: vars.color.bgSecondary,
  selectors: { '&[data-worn]': { borderColor: vars.color.accent } },
});

export const wear = style({
  position: 'relative',
  display: 'flex',
  flex: 1,
  alignItems: 'center',
  justifyContent: 'center',
  width: '100%',
  padding: '10px',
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

export const wornMark = style({
  position: 'absolute',
  top: '6px',
  insetInlineEnd: '6px',
  zIndex: zIndex.above,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: '18px',
  height: '18px',
  borderRadius: '50%',
  backgroundColor: vars.color.accent,
  color: vars.color.onAccent,
});

export const art = style({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: '100%',
  minWidth: 0,
  pointerEvents: 'none',
});

export const avatarStage = style({
  position: 'relative',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: '72px',
  height: '72px',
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

export const cardStage = style({
  position: 'relative',
  display: 'block',
  width: '78px',
  height: '104px',
});

export const card = style({
  position: 'absolute',
  top: '50%',
  left: '50%',
  width: '240px',
  height: '320px',
  borderRadius: '16px',
  backgroundColor: vars.color.bgPrimary,
  containerType: 'inline-size',
  transform: 'translate(-50%, -50%) scale(0.28)',
});

export const cardBanner = style({
  position: 'absolute',
  insetInline: 0,
  top: 0,
  height: '96px',
  borderStartStartRadius: 'inherit',
  borderStartEndRadius: 'inherit',
  backgroundColor: vars.color.bgActive,
});

export const cardAvatar = style({
  position: 'absolute',
  insetInlineStart: '20px',
  top: '60px',
  width: '72px',
  height: '72px',
  borderRadius: '50%',
  backgroundColor: vars.color.textMuted,
});

export const effectArt = style({
  position: 'absolute',
  inset: 0,
  width: '100%',
  height: '100%',
  maxWidth: 'none',
  objectFit: 'cover',
  objectPosition: 'top',
  borderRadius: 'inherit',
});

export const frameArt = style({
  position: 'absolute',
  inset: 0,
  width: '100%',
  height: '100%',
  maxWidth: 'none',
  objectFit: 'fill',
});

export const framePicture = style({
  width: '78px',
  height: '104px',
  objectFit: 'contain',
});

export const wait = style({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: '100%',
  height: '100%',
  minHeight: '72px',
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
  minHeight: '36px',
  paddingBlock: '2px',
  paddingInline: '10px 4px',
});

export const name = style({
  flex: 1,
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  fontSize: fontSize.sm,
  color: vars.color.textPrimary,
});

export const upload = style({
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '6px',
  width: '100%',
  height: '100%',
  minHeight: '96px',
  padding: '12px 8px',
  border: `1px dashed ${vars.color.textMuted}`,
  borderRadius: vars.radius.md,
  backgroundColor: 'transparent',
  color: vars.color.textPrimary,
  fontSize: fontSize.sm,
  fontWeight: 600,
  textAlign: 'center',
  cursor: 'pointer',
  transition: `background-color ${fast}, border-color ${fast}`,
  selectors: {
    '&:hover:not(:disabled), &[data-over]': {
      backgroundColor: vars.color.bgHover,
      borderColor: vars.color.accent,
    },
    '&:focus-visible': { outline: `2px solid ${vars.color.accent}`, outlineOffset: '2px' },
    '&:disabled': { cursor: 'default' },
  },
});

export const uploadLimit = style({
  fontSize: fontSize.xs,
  fontWeight: 400,
  color: vars.color.textMuted,
});

export const showAll = style({ marginTop: '10px' });

export const notice = style({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '12px',
  marginBottom: '16px',
});
