import { style } from '@vanilla-extract/css';
import { vars } from '@/theme/vars.css';
import { fontSize } from '@/theme/typeScale';

export const toolbar = style({
  display: 'flex',
  flexWrap: 'wrap',
  gap: '8px',
  marginTop: '12px',
});

export const list = style({
  display: 'flex',
  flexDirection: 'column',
  gap: '4px',
  marginTop: '12px',
});

export const row = style({
  display: 'flex',
  alignItems: 'center',
  gap: '10px',
  width: '100%',
  padding: '10px 12px',
  border: 'none',
  borderRadius: vars.radius.md,
  background: vars.color.bgSecondary,
  color: vars.color.textPrimary,
  font: 'inherit',
  textAlign: 'start',
  cursor: 'pointer',
  selectors: {
    '&:hover:not(:disabled)': { background: vars.color.bgHover },
    '&:disabled': { cursor: 'default' },
  },
});

export const swatch = style({
  width: '14px',
  height: '14px',
  borderRadius: '50%',
  flexShrink: 0,
  boxSizing: 'border-box',
  border: `1.5px solid ${vars.color.textMuted}`,
});

export const rowName = style({
  fontWeight: 600,
  fontSize: fontSize.md,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  minWidth: 0,
});

export const rowLevel = style({
  marginInlineStart: 'auto',
  fontSize: fontSize.sm,
  color: vars.color.textMuted,
  flexShrink: 0,
});

export const rowEdit = style({
  color: vars.color.textMuted,
  flexShrink: 0,
});

export const form = style({
  display: 'flex',
  flexDirection: 'column',
  gap: '16px',
});

export const swatches = style({
  display: 'flex',
  flexWrap: 'wrap',
  gap: '8px',
});

export const swatchButton = style({
  width: '28px',
  height: '28px',
  borderRadius: '50%',
  border: `2px solid ${vars.color.border}`,
  background: vars.color.bgTertiary,
  color: vars.color.textMuted,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: 0,
  cursor: 'pointer',
});

export const swatchSelected = style({
  outline: `2px solid ${vars.color.accent}`,
  outlineOffset: '2px',
});

// The native colour input sits under a round swatch so it looks like the others
export const customSwatch = style({
  position: 'relative',
  overflow: 'hidden',
});

export const colorInput = style({
  position: 'absolute',
  inset: 0,
  width: '100%',
  height: '100%',
  opacity: 0,
  cursor: 'pointer',
  border: 'none',
  padding: 0,
});

export const iconRow = style({
  display: 'flex',
  alignItems: 'center',
  flexWrap: 'wrap',
  gap: '8px',
});

export const iconSlot = style({
  position: 'relative',
  flexShrink: 0,
});

export const iconRemove = style({
  position: 'absolute',
  top: '-4px',
  insetInlineEnd: '-4px',
  width: '16px',
  height: '16px',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  padding: 0,
  border: `1px solid ${vars.color.border}`,
  borderRadius: '50%',
  backgroundColor: vars.color.bgTertiary,
  color: vars.color.textMuted,
  cursor: 'pointer',
  ':hover': { color: vars.color.textPrimary },
});

export const buttonIcon = style({
  marginInlineEnd: '6px',
  flexShrink: 0,
});

export const removeBtn = style({
  marginInlineEnd: 'auto',
});
