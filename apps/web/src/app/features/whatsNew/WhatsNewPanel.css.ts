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

export const version = style({
  flexShrink: 0,
  fontSize: fontSize.xs,
  fontWeight: 400,
  color: vars.color.textMuted,
});

/** The one accent in the panel: a version not seen yet. */
export const unreadDot = style({
  flexShrink: 0,
  width: '8px',
  height: '8px',
  borderRadius: '50%',
  backgroundColor: vars.color.accent,
});

const OPEN_MS = 240;
const EASE = 'cubic-bezier(0.2, 0, 0, 1)';
const still = { 'html.reduce-motion &': { transition: 'none' } };

export const chevron = style({
  flexShrink: 0,
  color: vars.color.textMuted,
  transition: `transform ${OPEN_MS}ms ${EASE}`,
  selectors: still,
});

export const chevronUp = style([chevron, { transform: 'rotate(180deg)' }]);

/**
 * Slides open: a grid row goes from 0fr to the height of the notes, or to what the column has left.
 * Closed it is also `visibility: hidden`, so nothing in it can be focused or read out.
 */
export const body = style({
  display: 'grid',
  gridTemplateRows: '0fr',
  minHeight: 0,
  opacity: 0,
  visibility: 'hidden',
  transition: `grid-template-rows ${OPEN_MS}ms ${EASE}, opacity ${OPEN_MS}ms ${EASE}, visibility 0s linear ${OPEN_MS}ms`,
  selectors: still,
});

export const bodyOpen = style([
  body,
  {
    gridTemplateRows: '1fr',
    opacity: 1,
    visibility: 'visible',
    transition: `grid-template-rows ${OPEN_MS}ms ${EASE}, opacity ${OPEN_MS}ms ${EASE}, visibility 0s`,
    selectors: still,
  },
]);

export const clip = style({
  display: 'flex',
  flexDirection: 'column',
  minHeight: 0,
  overflow: 'hidden',
});

/** Scrolls when the column is short. Not while it slides, or a scrollbar would flash by. */
export const notes = style({
  display: 'flex',
  flexDirection: 'column',
  gap: '12px',
  minHeight: 0,
  maxHeight: '50vh',
  margin: 0,
  padding: '4px 12px 12px',
  listStyle: 'none',
  overflowY: 'hidden',
  overscrollBehavior: 'contain',
});

export const notesOpen = style([
  notes,
  {
    overflowY: 'auto',
    transition: `overflow-y 0s linear ${OPEN_MS}ms`,
    transitionBehavior: 'allow-discrete',
    selectors: still,
  },
]);

export const note = style({
  display: 'flex',
  flexDirection: 'column',
  flexShrink: 0,
  gap: '2px',
  fontSize: fontSize.sm,
  lineHeight: 1.45,
});

export const noteTitle = style({ fontWeight: 600, color: vars.color.textPrimary });

/** The start of the note; "Read all" has the rest. */
export const noteText = style({
  display: '-webkit-box',
  WebkitBoxOrient: 'vertical',
  WebkitLineClamp: 2,
  overflow: 'hidden',
  color: vars.color.textSecondary,
});

export const readAll = style({ alignSelf: 'flex-start', flexShrink: 0, margin: '0 12px 12px' });
