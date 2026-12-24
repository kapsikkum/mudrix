import { style } from '@vanilla-extract/css';
import { pickerPopover } from '@/theme/pickerShell';
import { vars } from '@/theme/vars.css';
import { fontSize } from '@/theme/typeScale';

export const popover = style(pickerPopover('360px', '440px'));

export const header = style({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  padding: '8px 8px',
  borderBottom: `1px solid ${vars.color.border}`,
  flexShrink: 0,
});

export const headerTitle = style({
  fontSize: fontSize.sm,
  fontWeight: 600,
  color: vars.color.textMuted,
  letterSpacing: '0.01em',
  paddingInlineStart: '4px',
});

export const closeBtn = style({
  width: '24px',
  height: '24px',
  borderRadius: vars.radius.sm,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
  border: 'none',
  color: vars.color.textMuted,
  fontSize: fontSize.xs,
  ':hover': { backgroundColor: vars.color.bgHover, color: vars.color.textPrimary },
  ':focus-visible': {
    outline: `2px solid ${vars.color.accent}`,
    outlineOffset: 1,
  },
});

export const iframeWrap = style({
  flex: 1,
  position: 'relative',
});

export const iframe = style({
  position: 'absolute',
  inset: 0,
  width: '100%',
  height: '100%',
  border: 'none',
  backgroundColor: vars.color.bgSecondary,
});

export const loadingState = style({
  position: 'absolute',
  inset: 0,
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '8px',
  color: vars.color.textMuted,
  fontSize: fontSize.sm,
});
