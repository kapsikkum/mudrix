import { style } from '@vanilla-extract/css';
import { fast } from '@/theme/animations.css';
import { vars } from '@/theme/vars.css';

export const mark = style({
  position: 'relative',
  display: 'inline-flex',
  flexShrink: 0,
  alignItems: 'center',
  justifyContent: 'center',
  width: '16px',
  height: '16px',
  marginInlineStart: '6px',
  verticalAlign: 'middle',
  borderRadius: vars.radius.sm,
  color: vars.color.textMuted,
  cursor: 'help',
  transition: `color ${fast}`,
  // A bigger target than the logo, without moving the label it sits beside
  '::before': { content: '""', position: 'absolute', inset: '-6px' },
  ':hover': { color: vars.color.accent },
});

export const logo = style({ width: '16px', height: '16px' });
