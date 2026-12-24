import { style } from '@vanilla-extract/css';
import { vars } from '@/theme/vars.css';
import { fontSize } from '@/theme/typeScale';

export const root = style({
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '8px',
  padding: '24px 16px',
  textAlign: 'center',
  color: vars.color.textMuted,
  fontSize: fontSize.sm,
  lineHeight: 1.5,
});

export const icon = style({
  display: 'flex',
  color: vars.color.textMuted,
});

export const title = style({
  color: vars.color.textPrimary,
  fontSize: fontSize.md,
  fontWeight: 600,
});
