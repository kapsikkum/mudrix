import { style } from '@vanilla-extract/css';
import { vars } from '@/theme/vars.css';
import { fontSize } from '@/theme/typeScale';

export const header = style({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '8px',
});

export const tabs = style({
  display: 'flex',
  gap: '2px',
  padding: '2px',
  borderRadius: vars.radius.md,
  backgroundColor: vars.color.bgTertiary,
});

export const tab = style({
  padding: '2px 10px',
  border: 'none',
  borderRadius: vars.radius.sm,
  background: 'transparent',
  color: vars.color.textMuted,
  fontSize: fontSize.sm,
  fontWeight: 600,
  cursor: 'pointer',
  ':hover': {
    color: vars.color.textPrimary,
  },
  ':disabled': {
    cursor: 'default',
    opacity: 0.5,
  },
});

export const tabActive = style([
  tab,
  {
    color: vars.color.textPrimary,
    backgroundColor: vars.color.bgPrimary,
  },
]);

export const preview = style({
  minHeight: '80px',
  maxHeight: '240px',
  overflowY: 'auto',
  padding: '9px 12px',
  borderRadius: vars.radius.sm,
  border: `1px solid ${vars.color.border}`,
  backgroundColor: vars.color.bgInput,
  fontSize: fontSize.md,
  lineHeight: 1.5,
  color: vars.color.textPrimary,
});

export const previewEmpty = style({
  color: vars.color.textMuted,
});
