import { style } from '@vanilla-extract/css';
import { vars } from '@/theme/vars.css';

export const blocked = style({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '8px',
  marginTop: '6px',
  color: vars.color.warning,
  fontSize: '0.85rem',
});
