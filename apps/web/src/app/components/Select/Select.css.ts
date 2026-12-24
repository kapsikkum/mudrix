import { style } from '@vanilla-extract/css';
import { vars } from '@/theme/vars.css';
import { fast } from '@/theme/animations.css';
import { fontSize } from '@/theme/typeScale';
import { CONTROL_HEIGHT } from '@/theme/controls';

const triggerBase = style({
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
  borderRadius: vars.radius.sm,
  fontFamily: vars.font.body,
  textAlign: 'start',
  cursor: 'pointer',
  flexShrink: 0,
  transition: `border-color ${fast}`,
  selectors: {
    '&:focus-visible': {
      borderColor: vars.color.accent,
      outline: 'none',
    },
  },
});

export const trigger = style([triggerBase]);

export const triggerMd = style([
  triggerBase,
  {
    minHeight: CONTROL_HEIGHT,
    padding: '7px 12px',
    fontSize: fontSize.sm,
    backgroundColor: vars.color.bgInput,
    color: vars.color.textPrimary,
    border: `1px solid ${vars.color.border}`,
  },
]);
export const icon = style({
  display: 'flex',
  alignItems: 'center',
  flexShrink: 0,
  color: vars.color.textMuted,
});

export const triggerPill = style([
  triggerBase,
  {
    gap: '6px',
    paddingBlock: '2px',
    paddingInline: '6px 8px',
    fontSize: fontSize.xs,
    fontWeight: 600,
    textTransform: 'capitalize',
    backgroundColor: vars.color.bgTertiary,
    color: vars.color.textPrimary,
    border: `1px solid ${vars.color.border}`,
  },
]);

export const triggerDisabled = style([
  {
    opacity: 0.5,
    cursor: 'not-allowed',
  },
]);

export const value = style({
  flex: 1,
  minWidth: 0,
  color: vars.color.textPrimary,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
});

export const caret = style({
  display: 'flex',
  alignItems: 'center',
  color: vars.color.textMuted,
  flexShrink: 0,
});

export const option = style({
  padding: '6px 8px',
  borderRadius: vars.radius.sm,
  fontSize: fontSize.sm,
  color: vars.color.textPrimary,
  whiteSpace: 'nowrap',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  cursor: 'pointer',
});

// An option with a leading icon or a trailing hint lays them out in a row around its label
export const optionRow = style({
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
});

export const optionIcon = style({
  display: 'flex',
  alignItems: 'center',
  flexShrink: 0,
});

export const optionLabel = style({
  flex: 1,
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
});

export const optionHint = style({
  flexShrink: 0,
  fontSize: fontSize.xs,
  color: vars.color.textMuted,
});

export const groupLabel = style({
  padding: '8px 8px 4px',
  fontSize: fontSize.xs,
  fontWeight: 600,
  color: vars.color.textMuted,
  cursor: 'default',
});

export const optionHighlight = style([
  {
    backgroundColor: vars.color.bgHover,
  },
]);

export const optionSelected = style([
  {
    backgroundColor: vars.color.bgActive,
  },
]);
