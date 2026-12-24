import { style, styleVariants } from '@vanilla-extract/css';
import { vars } from '@/theme/vars.css';
import { fontSize } from '@/theme/typeScale';

const base = style({
  display: 'inline-flex',
  alignItems: 'center',
  borderRadius: vars.radius.pill,
  background: vars.color.live,
  color: '#fff',
  fontWeight: 700,
  textTransform: 'uppercase',
  letterSpacing: '0.03em',
  userSelect: 'none',
});

export const sizes = styleVariants({
  sm: [base, { padding: '0 5px', fontSize: fontSize.xs, lineHeight: '14px' }],
  md: [base, { padding: '0 7px', fontSize: fontSize.xs, lineHeight: '18px' }],
});
