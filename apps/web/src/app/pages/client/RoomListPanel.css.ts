import { style, keyframes } from '@vanilla-extract/css';
import { backdrop } from '@/theme/backdrop';
import { vars } from '@/theme/vars.css';
import { uiSize } from '@/theme/uiDensity';
import { fast } from '@/theme/animations.css';
import { sidebarZoom } from '@/theme/uiDensity';
import { zIndex } from '@/theme/zIndex';
import { fontSize } from '@/theme/typeScale';
import { ROOM_LIST_WIDTH_DEFAULT, ROOM_LIST_WIDTH_MIN } from '@/const/panelWidths';

export const roomListPanel = style({
  width: `${ROOM_LIST_WIDTH_DEFAULT}px`,
  position: 'relative',
  ...backdrop('primary'),
  display: 'flex',
  flexDirection: 'column',
  height: '100%',
  borderInlineEnd: `1px solid ${vars.color.border}`,
  flexShrink: 0,
  '@media': {
    // Desktop: the column can be dragged wider or narrower, but keeps the timeline a usable width.
    '(min-width: 769px)': { flexShrink: 1, minWidth: `${ROOM_LIST_WIDTH_MIN}px` },
  },
});

export const roomHeader = style({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  padding: '12px 12px 8px',
  fontWeight: 600,
  fontSize: fontSize.rem100,
  color: vars.color.textMuted,
  letterSpacing: '0.01em',
  borderBottom: `1px solid ${vars.color.border}`,
});

export const roomHeaderTitle = style({
  fontSize: 'inherit',
  flex: 1,
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  display: 'flex',
  alignItems: 'center',
  gap: '6px',
});

export const roomHeaderLabel = style({
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  minWidth: 0,
});

export const roomHeaderActions = style({
  display: 'flex',
  gap: '4px',
});

/** Home and Friends, above the room list. */
export const homeLinks = style({
  display: 'flex',
  flexDirection: 'column',
  gap: '2px',
  flexShrink: 0,
  margin: '6px 8px 2px',
});

const homeLinkBase = style({
  display: 'flex',
  alignItems: 'center',
  gap: '10px',
  flexShrink: 0,
  minHeight: '36px',
  padding: '6px 10px',
  border: 'none',
  borderRadius: vars.radius.md,
  background: 'none',
  color: vars.color.textMuted,
  font: 'inherit',
  fontSize: fontSize.rem92,
  fontWeight: 600,
  textAlign: 'start',
  cursor: 'pointer',
  transition: `background-color ${fast}, color ${fast}`,
  selectors: {
    '&:hover': { backgroundColor: vars.color.bgHover, color: vars.color.textPrimary },
    '&:focus-visible': { outline: `2px solid ${vars.color.accent}`, outlineOffset: '-2px' },
  },
  '@media': { '(pointer: coarse)': { minHeight: '44px' } },
});

export const homeLink = style([homeLinkBase]);

export const homeLinkActive = style([
  homeLinkBase,
  { backgroundColor: `rgba(${vars.color.accentRgb}, 0.14)`, color: vars.color.accent },
]);

export const homeLinkLabel = style({
  flex: 1,
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
});

export const homeLinkBadge = style({
  flexShrink: 0,
  minWidth: '20px',
  padding: '1px 6px',
  borderRadius: vars.radius.pill,
  backgroundColor: vars.color.danger,
  color: '#fff',
  fontSize: fontSize.xs,
  lineHeight: 1.5,
  textAlign: 'center',
});

export const roomList = style({
  flex: 1,
  overflowY: 'auto',
  padding: '2px 0',
  position: 'relative',
});

export const emptyList = style({
  padding: '16px',
  color: vars.color.textMuted,
  fontSize: fontSize.rem85,
  textAlign: 'center',
});

const skeletonPulseKeyframes = keyframes({
  '0%': { opacity: 0.6 },
  '50%': { opacity: 1 },
  '100%': { opacity: 0.6 },
});

const skeletonPulse = style({
  animation: `${skeletonPulseKeyframes} 1.4s ease-in-out infinite`,
});

export const skeletonList = style({
  padding: '2px 8px',
});

export const skeletonRow = style([
  skeletonPulse,
  {
    display: 'flex',
    alignItems: 'center',
    gap: '8px',
    padding: '6px 4px',
  },
]);

export const skeletonAvatar = style({
  width: '28px',
  height: '28px',
  borderRadius: '50%',
  backgroundColor: vars.color.bgTertiary,
  flexShrink: 0,
});

export const skeletonLines = style({
  flex: 1,
  display: 'flex',
  flexDirection: 'column',
  gap: '4px',
});

export const skeletonLine = style({
  height: '8px',
  borderRadius: vars.radius.sm,
  backgroundColor: vars.color.bgTertiary,
  width: '100%',
});

export const skeletonLineShort = style({
  height: '8px',
  borderRadius: vars.radius.sm,
  backgroundColor: vars.color.bgTertiary,
  width: '60%',
});

export const subspaceCategoryHeader = style({
  zoom: sidebarZoom,
  display: 'flex',
  alignItems: 'center',
  paddingBlock: '1px',
  paddingInline: '4px 8px',
  marginTop: '2px',
  borderRadius: vars.radius.sm,
  cursor: 'pointer',
  userSelect: 'none',
  width: '100%',
  background: 'none',
  border: 'none',
  color: vars.color.textMuted,
  fontSize: fontSize.rem78,
  fontWeight: 600,
  letterSpacing: '0.02em',
  transition: `background-color ${fast}, color ${fast}`,
  selectors: {
    '&:hover': {
      backgroundColor: vars.color.bgHover,
      color: vars.color.textPrimary,
    },
  },
});

/** A sub-space header showing its avatar: as tall as a room row, with the name at room size. */
export const spaceCategoryHeader = style([
  subspaceCategoryHeader,
  {
    paddingBlock: `calc((${uiSize('roomRow')} - ${uiSize('roomAvatar')}) / 2)`,
    marginTop: 0,
    fontSize: fontSize.md,
    letterSpacing: 'normal',
    selectors: {
      '&[data-has-notif="true"]': {
        color: vars.color.textPrimary,
      },
    },
  },
]);

export const spaceAvatar = style({
  position: 'relative',
  width: uiSize('roomAvatar'),
  height: uiSize('roomAvatar'),
  flexShrink: 0,
  marginInlineEnd: '2px',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
});

export const subspaceToggle = style({
  flex: 1,
  minWidth: 0,
  display: 'flex',
  alignItems: 'center',
  gap: '6px',
  padding: 0,
  background: 'none',
  border: 'none',
  color: 'inherit',
  font: 'inherit',
  letterSpacing: 'inherit',
  textAlign: 'start',
  cursor: 'pointer',
  userSelect: 'none',
  selectors: {
    '&:focus-visible': {
      outline: `1px solid ${vars.color.accent}`,
      outlineOffset: '1px',
      borderRadius: vars.radius.sm,
    },
  },
});

export const subspaceChevron = style({
  flexShrink: 0,
  transition: 'transform 0.15s ease',
  opacity: 0.7,
});

export const subspaceChevronClosed = style({
  transform: 'rotate(-90deg)',
});

export const subspaceName = style({
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  textAlign: 'start',
});

export const subspaceSpacer = style({
  flex: 1,
});

export const subspaceUnreadDot = style({
  width: '6px',
  height: '6px',
  borderRadius: '50%',
  backgroundColor: vars.color.accent,
  flexShrink: 0,
});

export const subspaceUnreadDotMention = style({
  width: '6px',
  height: '6px',
  borderRadius: '50%',
  backgroundColor: vars.color.danger,
  flexShrink: 0,
});

export const subspaceAddButton = style({
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: '0px',
  height: '18px',
  padding: 0,
  flexShrink: 0,
  overflow: 'hidden',
  background: 'none',
  border: 'none',
  cursor: 'pointer',
  color: vars.color.textMuted,
  opacity: 0,
  pointerEvents: 'none',
  transition: `color ${fast}, opacity ${fast}, width ${fast}, margin-left ${fast}`,
  selectors: {
    [`${subspaceCategoryHeader}:hover &`]: {
      width: '18px',
      marginInlineStart: '6px',
      opacity: '1',
      pointerEvents: 'auto',
    },
    '&:hover': {
      color: vars.color.textPrimary,
    },
    '&:focus-visible': {
      width: '18px',
      marginInlineStart: '6px',
      opacity: '1',
      pointerEvents: 'auto',
      outline: `1px solid ${vars.color.accent}`,
      outlineOffset: '1px',
      borderRadius: vars.radius.sm,
      color: vars.color.textPrimary,
    },
  },
  '@media': {
    '(pointer: coarse)': {
      // Tappable at 44px; the negative margin keeps the heading row as tall as before.
      width: '44px',
      height: '44px',
      margin: '-12px 0',
      opacity: '1',
      pointerEvents: 'auto',
    },
  },
});

/** DM filter under the heading: one row, a search field and the mode menu, whatever the width. */
export const dmFilterBar = style({
  display: 'flex',
  flexDirection: 'column',
  gap: '6px',
  padding: '8px 12px 4px',
  flexShrink: 0,
});

export const dmFilterRow = style({
  display: 'flex',
  alignItems: 'center',
  gap: '6px',
  minWidth: 0,
});

export const dmFilterField = style({
  position: 'relative',
  display: 'flex',
  alignItems: 'center',
  flex: '1 1 0',
  minWidth: 0,
});

export const dmFilterSearchIcon = style({
  position: 'absolute',
  insetInlineStart: '9px',
  color: vars.color.textMuted,
  pointerEvents: 'none',
});

export const dmFilterSearch = style({
  width: '100%',
  minWidth: 0,
  height: '36px',
  paddingBlock: 0,
  // Room for the magnifier, and for the clear button so the text never moves when it appears.
  paddingInlineStart: '28px',
  paddingInlineEnd: '26px',
  borderRadius: vars.radius.sm,
  border: `1px solid ${vars.color.border}`,
  backgroundColor: vars.color.bgInput,
  color: vars.color.textPrimary,
  font: 'inherit',
  fontSize: fontSize.rem92,
  outline: 'none',
  boxSizing: 'border-box',
  appearance: 'none',
  textOverflow: 'ellipsis',
  transition: 'border-color 150ms',
  '::placeholder': { color: vars.color.textMuted },
  selectors: {
    '&::-webkit-search-cancel-button': { display: 'none' },
    '&:focus-visible': {
      borderColor: vars.color.accent,
      outline: `2px solid ${vars.color.accent}`,
      outlineOffset: '-1px',
    },
  },
  '@media': { '(pointer: coarse)': { height: '44px' } },
});

export const dmFilterClear = style({
  position: 'absolute',
  insetInlineEnd: '2px',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: '24px',
  height: '24px',
  padding: 0,
  border: 'none',
  borderRadius: vars.radius.pill,
  background: 'none',
  color: vars.color.textMuted,
  cursor: 'pointer',
  selectors: {
    '&:hover': { color: vars.color.textPrimary },
    '&:focus-visible': {
      outline: `2px solid ${vars.color.accent}`,
      outlineOffset: '-1px',
    },
  },
  '@media': { '(pointer: coarse)': { width: '36px', height: '36px', insetInlineEnd: '4px' } },
});

const dmFilterButtonBase = style({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '4px',
  flex: '0 1 auto',
  minWidth: '36px',
  maxWidth: '50%',
  height: '36px',
  padding: '0 9px',
  boxSizing: 'border-box',
  borderRadius: vars.radius.sm,
  border: `1px solid ${vars.color.border}`,
  background: 'none',
  color: vars.color.textMuted,
  font: 'inherit',
  fontSize: fontSize.rem80,
  cursor: 'pointer',
  transition: `background-color ${fast}, color ${fast}, border-color ${fast}`,
  selectors: {
    '&:hover': { color: vars.color.textPrimary },
    '&:focus-visible': {
      outline: `2px solid ${vars.color.accent}`,
      outlineOffset: '1px',
    },
  },
  '@media': { '(pointer: coarse)': { minWidth: '44px', height: '44px' } },
});

export const dmFilterButton = style([dmFilterButtonBase]);

/** A mode other than All: accent tint and border, so the narrowed list is never a surprise. */
export const dmFilterButtonActive = style([
  dmFilterButtonBase,
  {
    borderColor: vars.color.accent,
    color: vars.color.textPrimary,
    backgroundColor: `rgba(${vars.color.accentRgb}, 0.14)`,
  },
]);

export const dmFilterButtonLabel = style({
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
});

/** Merged Home with no matching DMs: the rooms stay, this says the DM filter matched none. */
export const dmFilterEmpty = style({
  margin: 0,
  color: vars.color.textMuted,
  fontSize: fontSize.rem85,
});

export const bottomDock = style({
  position: 'relative',
  zIndex: zIndex.raised,
  display: 'flex',
  flexDirection: 'column',
  flexShrink: 0,
  margin: '8px',
  marginInlineStart: '-56px',
  borderRadius: vars.radius.md,
  border: `1px solid ${vars.color.border}`,
  backgroundColor: vars.color.bgTertiary,
});
