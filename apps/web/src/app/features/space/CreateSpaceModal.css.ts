import { style } from '@vanilla-extract/css';
import { vars } from '@/theme/vars.css';
import { fontSize } from '@/theme/typeScale';

export const title = style({
  fontSize: fontSize.lg,
  fontWeight: 600,
  color: vars.color.textPrimary,
});

export const panel = style({
  display: 'flex',
  flexDirection: 'column',
  gap: '12px',
});

export const hint = style({
  fontSize: fontSize.xs,
  color: vars.color.textMuted,
  marginTop: '-8px',
});

export const iconMargin = style({
  marginInlineEnd: '6px',
});

export const textLink = style({
  alignSelf: 'center',
  background: 'none',
  border: 'none',
  padding: 0,
  cursor: 'pointer',
  font: 'inherit',
  fontSize: fontSize.sm,
  color: vars.color.link,
  textDecoration: 'underline',
  ':hover': { color: vars.color.textPrimary },
  ':focus-visible': {
    outline: `2px solid ${vars.color.accent}`,
    outlineOffset: '2px',
    borderRadius: '2px',
  },
});
