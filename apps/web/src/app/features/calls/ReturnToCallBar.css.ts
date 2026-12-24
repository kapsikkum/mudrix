import { style } from '@vanilla-extract/css';
import { vars } from '@/theme/vars.css';
import { fontSize } from '@/theme/typeScale';

export const bar = style({
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
  flexShrink: 0,
  width: '100%',
  minHeight: '44px',
  padding: '0 16px',
  border: 'none',
  borderBottom: `1px solid ${vars.color.border}`,
  backgroundColor: `color-mix(in srgb, ${vars.color.success} 18%, ${vars.color.bgSecondary})`,
  color: vars.color.textPrimary,
  fontFamily: 'inherit',
  fontSize: fontSize.sm,
  fontWeight: 600,
  textAlign: 'start',
  cursor: 'pointer',
});

export const icon = style({ flexShrink: 0, color: vars.color.success });

export const room = style({
  flex: 1,
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
});

export const action = style({ flexShrink: 0, color: vars.color.textMuted });
