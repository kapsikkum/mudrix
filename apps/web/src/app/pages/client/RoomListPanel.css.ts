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

const homeLinkBase = style({
  display: 'flex',
  alignItems: 'center',
  gap: '10px',
  flexShrink: 0,
  minHeight: '36px',
  margin: '6px 8px 2px',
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

/** The way back to the Home dashboard, above the Home room list. */
export const homeLink = style([homeLinkBase]);

export const homeLinkActive = style([
  homeLinkBase,
  { backgroundColor: `rgba(${vars.color.accentRgb}, 0.14)`, color: vars.color.accent },
]);

export const homeLinkLabel = style({
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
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

/** DM filter bar under the heading: chips wrap onto as many lines as a narrow drawer needs. */
export const dmFilterBar = style({
  display: 'flex',
  flexDirection: 'column',
  gap: '6px',
  padding: '8px 12px 4px',
  flexShrink: 0,
});

export const dmFilterChips = style({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '6px',
});

const dmFilterChipBase = style({
  padding: '3px 10px',
  borderRadius: vars.radius.pill,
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
  '@media': { '(pointer: coarse)': { minHeight: '36px', padding: '6px 12px' } },
});

export const dmFilterChip = style([dmFilterChipBase]);

/** The active DM filter: accent tint and border, so the choice reads at a glance. */
export const dmFilterChipActive = style([
  dmFilterChipBase,
  {
    borderColor: vars.color.accent,
    color: vars.color.textPrimary,
    backgroundColor: `rgba(${vars.color.accentRgb}, 0.14)`,
  },
]);

export const dmFilterClear = style([
  dmFilterChipBase,
  { color: vars.color.accent, borderColor: 'transparent' },
]);

export const dmFilterSearch = style({
  width: '100%',
  minHeight: '36px',
  padding: '6px 10px',
  borderRadius: vars.radius.sm,
  border: `1px solid ${vars.color.border}`,
  backgroundColor: vars.color.bgInput,
  color: vars.color.textPrimary,
  font: 'inherit',
  fontSize: fontSize.rem92,
  outline: 'none',
  boxSizing: 'border-box',
  transition: 'border-color 150ms',
  '::placeholder': { color: vars.color.textMuted },
  selectors: {
    '&:focus-visible': {
      borderColor: vars.color.accent,
      outline: `2px solid ${vars.color.accent}`,
      outlineOffset: '-1px',
    },
  },
  '@media': { '(pointer: coarse)': { minHeight: '44px' } },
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
