import { style } from '@vanilla-extract/css';
import { vars } from '@/theme/vars.css';
import { fontSize } from '@/theme/typeScale';
import { textarea } from '@/app/features/keybackup/EnterRecoveryKeyModal.css';

export const text = style({
  margin: '0 0 12px',
  color: vars.color.textPrimary,
  fontSize: fontSize.md,
  lineHeight: 1.5,
  selectors: { '&:last-child': { marginBottom: 0 } },
});

export const input = textarea;

export const error = style({
  margin: '8px 0 0',
  color: vars.color.danger,
  fontSize: fontSize.sm,
});
