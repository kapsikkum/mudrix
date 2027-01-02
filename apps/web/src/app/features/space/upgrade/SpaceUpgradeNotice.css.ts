import { style } from '@vanilla-extract/css';
import { fontSize } from '@/theme/typeScale';
import { vars } from '@/theme/vars.css';

export const notice = style({
  display: 'flex',
  flexDirection: 'column',
  gap: '8px',
  padding: '10px 12px',
  backgroundColor: vars.color.bgTertiary,
  borderBottom: `1px solid ${vars.color.border}`,
  flexShrink: 0,
});

export const card = style([
  notice,
  {
    border: `1px solid ${vars.color.border}`,
    borderRadius: vars.radius.md,
    marginBottom: '12px',
  },
]);

export const text = style({
  margin: 0,
  fontSize: fontSize.sm,
  lineHeight: 1.4,
  color: vars.color.textPrimary,
});

export const actions = style({
  display: 'flex',
  flexWrap: 'wrap',
  gap: '8px',
});
