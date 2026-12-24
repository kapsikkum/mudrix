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

export const sidePanel = style(base);

export const sidePanelOpen = style({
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

export const sidePanelExpanded = style({
  flexGrow: 1,
});

export const sidePanelHeader = style({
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

export const sidePanelTitle = style({
  fontSize: 'inherit',
  flex: 1,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
});

export const sidePanelClose = style({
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
