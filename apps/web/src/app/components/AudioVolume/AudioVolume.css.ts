import { style } from '@vanilla-extract/css';
import { vars } from '@/theme/vars.css';
import { fast } from '@/theme/animations.css';

export const wrap = style({
  display: 'flex',
  alignItems: 'center',
  flexShrink: 0,
  // Phones have keys for this, and iOS ignores a page's volume
  '@media': { '(hover: none)': { display: 'none' } },
});

export const slider = style({
  display: 'flex',
  alignItems: 'center',
  width: 0,
  opacity: 0,
  overflow: 'hidden',
  transition: `width ${fast}, opacity ${fast}`,
  selectors: {
    [`${wrap}:hover &, ${wrap}:focus-within &`]: {
      width: '72px',
      opacity: 1,
      paddingInlineEnd: '4px',
    },
  },
});

export const button = style({
  width: '24px',
  height: '24px',
  borderRadius: vars.radius.sm,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: 0,
  border: 'none',
  cursor: 'pointer',
  flexShrink: 0,
  backgroundColor: 'transparent',
  color: vars.color.textMuted,
  transition: `background-color ${fast}, color ${fast}`,
  ':hover': { backgroundColor: vars.color.bgHover, color: vars.color.textPrimary },
});
