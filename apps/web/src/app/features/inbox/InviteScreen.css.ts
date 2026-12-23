import { style } from '@vanilla-extract/css';
import { vars } from '@/theme/vars.css';
import { fontSize } from '@/theme/typeScale';

export const screen = style({
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '16px',
  height: '100%',
  padding: '24px',
  textAlign: 'center',
});

export const text = style({
  display: 'flex',
  flexDirection: 'column',
  gap: '4px',
  maxWidth: '100%',
  overflowWrap: 'anywhere',
});

export const name = style({
  margin: 0,
  fontSize: fontSize.xl,
  fontWeight: 600,
  color: vars.color.textPrimary,
});

export const detail = style({
  margin: 0,
  fontSize: fontSize.sm,
  color: vars.color.textSecondary,
});

export const actions = style({
  display: 'flex',
  gap: '8px',
});
