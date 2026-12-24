import { style } from '@vanilla-extract/css';
import { SIDE_PANEL_OVERLAY_QUERY } from '@/const/breakpoints';
import { backdrop } from '@/theme/backdrop';
import { vars } from '@/theme/vars.css';
import { med, slideInUp } from '@/theme/animations.css';
import { zIndex } from '@/theme/zIndex';
import { fontSize } from '@/theme/typeScale';
import { THREAD_PANEL_WIDTH_DEFAULT, THREAD_PANEL_WIDTH_MIN } from '@/const/panelWidths';

const base = {
  width: `${THREAD_PANEL_WIDTH_DEFAULT}px`,
  position: 'relative',
  ...backdrop('secondary'),
  borderInlineStart: `1px solid ${vars.color.border}`,
  display: 'flex',
  flexDirection: 'column',
  overflow: 'hidden',
  flexShrink: 0,
  '@media': {
    // Desktop: the panel may be dragged wider, but it gives way before it squeezes the chat.
    '(min-width: 1101px)': { flexShrink: 1, minWidth: `${THREAD_PANEL_WIDTH_MIN}px` },
    [SIDE_PANEL_OVERLAY_QUERY]: {
      // Bottom drawer, like the pickers and menus.
      position: 'fixed',
      insetInlineStart: 0,
      insetInlineEnd: 0,
      top: 'auto',
      bottom: 0,
      // The desktop resizer sets an inline width.
      width: '100% !important',
      height: '80dvh',
      paddingBottom: 'var(--safe-bottom)',
      borderInlineStart: 'none',
      borderRadius: '20px 20px 0 0',
      boxShadow: vars.shadow.sheet,
      zIndex: zIndex.panel,
      transform: 'translateY(100%)',
      transition: `transform ${med} ease`,
    },
  },
} as const;

export const threadPanel = style(base);

export const threadPanelOpen = style({
  ...base,
  '@media': {
    [SIDE_PANEL_OVERLAY_QUERY]: {
      position: 'fixed',
      insetInlineStart: 0,
      insetInlineEnd: 0,
      top: 'auto',
      bottom: 0,
      height: '80dvh',
      zIndex: zIndex.panel,
      transform: 'translateY(0)',
      animation: `${slideInUp} ${med} ease`,
    },
  },
});

export const threadPanelExpanded = style({
  flexGrow: 1,
});

export const threadPanelHeader = style({
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
  padding: '12px',
  fontSize: fontSize.md,
  fontWeight: 600,
  color: vars.color.textMuted,
  letterSpacing: '0.01em',
  borderBottom: `1px solid ${vars.color.border}`,
  flexShrink: 0,
});

export const threadPanelLabel = style({
  fontSize: 'inherit',
  flexShrink: 0,
});

export const threadPanelTitle = style({
  flex: 1,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
});

export const threadPanelDivider = style({
  width: '3px',
  height: '3px',
  borderRadius: '50%',
  backgroundColor: vars.color.textMuted,
  flexShrink: 0,
  opacity: 0.5,
});

export const threadPanelBack = style({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: '24px',
  height: '24px',
  borderRadius: vars.radius.sm,
  border: 'none',
  backgroundColor: 'transparent',
  color: vars.color.textMuted,
  cursor: 'pointer',
  flexShrink: 0,
  ':hover': {
    backgroundColor: vars.color.bgHover,
    color: vars.color.textPrimary,
  },
});

export const threadPanelClose = style({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: '24px',
  height: '24px',
  borderRadius: vars.radius.sm,
  border: 'none',
  backgroundColor: 'transparent',
  color: vars.color.textMuted,
  cursor: 'pointer',
  flexShrink: 0,
  ':hover': {
    backgroundColor: vars.color.bgHover,
    color: vars.color.textPrimary,
  },
});

export const threadReplyList = style({
  flex: 1,
  overflowY: 'auto',
  display: 'flex',
  flexDirection: 'column',
  padding: '8px 0',
  minHeight: 0,
});

export const dateSeparator = style({
  display: 'flex',
  alignItems: 'center',
  gap: '10px',
  padding: '12px 12px 4px',
  fontSize: fontSize.xs,
  color: vars.color.textMuted,
  fontWeight: 600,
  letterSpacing: '0.01em',
  '::before': { content: '""', flex: 1, height: '1px', backgroundColor: vars.color.border },
  '::after': { content: '""', flex: 1, height: '1px', backgroundColor: vars.color.border },
});

export const threadLoading = style({
  display: 'flex',
  flexDirection: 'column',
  paddingTop: '8px',
  flex: 1,
  overflow: 'hidden',
});

export const threadStartedBy = style({
  display: 'flex',
  alignItems: 'center',
  gap: '6px',
  padding: '4px 16px 0',
  color: vars.color.textMuted,
  fontSize: fontSize.sm,
});

export const threadStartedByName = style({
  font: 'inherit',
  fontWeight: 600,
  color: vars.color.textPrimary,
  background: 'none',
  border: 'none',
  padding: 0,
  cursor: 'pointer',
  ':hover': { textDecoration: 'underline' },
  ':focus-visible': {
    outline: `2px solid ${vars.color.accent}`,
    outlineOffset: '2px',
    borderRadius: '2px',
  },
});

export const threadEmpty = style({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: '32px 16px',
  color: vars.color.textMuted,
  fontSize: fontSize.sm,
  flex: 1,
});

export const threadComposerBg = style({
  ...backdrop('secondary'),
});
