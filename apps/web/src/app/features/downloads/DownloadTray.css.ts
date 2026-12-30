import { style, styleVariants } from '@vanilla-extract/css';
import { vars } from '@/theme/vars.css';
import { fast, med, pulse, slideInRight } from '@/theme/animations.css';
import { fontSize } from '@/theme/typeScale';

export const tray = style({
  listStyle: 'none',
  margin: 0,
  padding: '4px',
  width: 'min(340px, calc(100vw - 40px))',
  maxHeight: '40vh',
  overflowY: 'auto',
  alignSelf: 'flex-end',
  borderRadius: vars.radius.md,
  color: vars.color.textPrimary,
  backgroundColor: vars.color.bgSecondary,
  border: `1px solid ${vars.color.border}`,
  boxShadow: '0 4px 14px rgba(0,0,0,0.22)',
  animation: `${slideInRight} ${med} ease-out`,
  pointerEvents: 'all',
});

export const row = style({
  display: 'flex',
  alignItems: 'center',
  gap: '10px',
  padding: '8px',
});

const iconBase = style({ display: 'inline-flex', flexShrink: 0 });

export const icon = styleVariants({
  running: [iconBase, { color: vars.color.textMuted }],
  done: [iconBase, { color: vars.color.success }],
  failed: [iconBase, { color: vars.color.error }],
});

export const body = style({
  flex: 1,
  minWidth: 0,
  display: 'flex',
  flexDirection: 'column',
  gap: '4px',
});

export const name = style({
  fontSize: fontSize.sm,
  fontWeight: 500,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
});

export const detail = style({
  display: 'flex',
  flexWrap: 'wrap',
  columnGap: '8px',
  fontSize: fontSize.xs,
  color: vars.color.textMuted,
  fontVariantNumeric: 'tabular-nums',
  overflowWrap: 'anywhere',
});

export const link = style({
  padding: 0,
  border: 'none',
  background: 'none',
  font: 'inherit',
  fontWeight: 600,
  color: vars.color.accent,
  cursor: 'pointer',
  selectors: {
    '&:hover': { textDecoration: 'underline' },
    '&:focus-visible': { outline: `2px solid ${vars.color.accent}`, outlineOffset: '2px' },
  },
});

export const track = style({
  height: '4px',
  borderRadius: '999px',
  backgroundColor: vars.color.bgActive,
  overflow: 'hidden',
});

export const fill = style({
  height: '100%',
  borderRadius: '999px',
  backgroundColor: vars.color.accent,
  transition: `width ${fast}`,
});

// No size to measure against, or only the writing is left: the bar just pulses.
export const fillUnknown = style([
  fill,
  { width: '100%', animation: `${pulse} 1.5s ease-in-out infinite` },
]);
