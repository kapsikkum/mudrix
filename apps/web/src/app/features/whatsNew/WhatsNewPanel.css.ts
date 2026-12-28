import { style } from '@vanilla-extract/css';
import { vars } from '@/theme/vars.css';
import { fontSize } from '@/theme/typeScale';

/** Visually hidden, still read out (the unread note beside the dot). */
export const srOnly = style({
  position: 'absolute',
  width: '1px',
  height: '1px',
  margin: '-1px',
  padding: 0,
  overflow: 'hidden',
  clip: 'rect(0 0 0 0)',
  whiteSpace: 'nowrap',
  border: 0,
});

/** Footer of the Active now column: below its scrolling list, never scrolled away itself. */
export const footer = style({
  flexShrink: 0,
  minHeight: 0,
  // At most half the column when the column's height is definite; the body cap below covers the rest.
  maxHeight: '50%',
  display: 'flex',
  flexDirection: 'column',
  borderTop: `1px solid ${vars.color.border}`,
});

/** End of Home at 768px and below, where the right-hand column does not exist. */
export const home = style({
  display: 'flex',
  flexDirection: 'column',
  minWidth: 0,
  overflow: 'hidden',
  borderRadius: vars.radius.lg,
  border: `1px solid ${vars.color.border}`,
  backgroundColor: vars.color.bgPrimary,
  // Exact complement of the column's ≤768px hide, fractional widths included.
  '@media': { '(width > 768px)': { display: 'none' } },
});

export const heading = style({ margin: 0, fontSize: 'inherit', fontWeight: 'inherit' });

export const headerButton = style({
  width: '100%',
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
  padding: '12px',
  border: 'none',
  background: 'none',
  color: vars.color.textPrimary,
  font: 'inherit',
  fontSize: fontSize.sm,
  fontWeight: 600,
  textAlign: 'start',
  cursor: 'pointer',
  ':hover': { backgroundColor: vars.color.bgHover },
  ':focus-visible': {
    outline: `2px solid ${vars.color.accent}`,
    outlineOffset: '-2px',
  },
  '@media': { '(pointer: coarse)': { minHeight: '44px' } },
});

export const headerIcon = style({
  display: 'flex',
  flexShrink: 0,
  color: vars.color.textMuted,
});

export const title = style({
  flex: 1,
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
});

export const versionPill = style({
  flexShrink: 0,
  padding: '2px 10px',
  borderRadius: vars.radius.pill,
  fontSize: fontSize.xs,
  fontWeight: 600,
  color: vars.color.accent,
  backgroundColor: `rgba(${vars.color.accentRgb}, 0.16)`,
});

/** The one accent in the panel: a version not seen yet. */
export const unreadDot = style({
  flexShrink: 0,
  width: '8px',
  height: '8px',
  borderRadius: '50%',
  backgroundColor: vars.color.accent,
});

export const chevron = style({
  flexShrink: 0,
  color: vars.color.textMuted,
});

/** Footer body scrolls inside itself; capped at half the column height, 50vh where that is indefinite. */
export const footerBody = style({
  display: 'flex',
  flexDirection: 'column',
  minHeight: 0,
  maxHeight: '50vh',
  overflowY: 'auto',
  overscrollBehavior: 'contain',
  padding: '0 12px 12px',
  selectors: { '&[hidden]': { display: 'none' } },
});

export const homeBody = style({
  display: 'flex',
  flexDirection: 'column',
  padding: '0 16px 16px',
  selectors: { '&[hidden]': { display: 'none' } },
});

export const notes = style({
  display: 'flex',
  flexDirection: 'column',
  gap: '8px',
  margin: 0,
  padding: '0 0 12px',
  listStyle: 'none',
});

export const note = style({
  position: 'relative',
  paddingInlineStart: '16px',
  fontSize: fontSize.sm,
  lineHeight: 1.45,
  color: vars.color.textSecondary,
  '::before': {
    content: '""',
    position: 'absolute',
    insetInlineStart: '2px',
    top: '0.55em',
    width: '6px',
    height: '6px',
    borderRadius: '50%',
    backgroundColor: vars.color.textMuted,
  },
});

export const readAll = style({ alignSelf: 'flex-start' });
