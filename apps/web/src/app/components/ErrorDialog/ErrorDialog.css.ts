import { style } from '@vanilla-extract/css';
import { vars } from '@/theme/vars.css';
import { fontSize, lineHeight } from '@/theme/typeScale';

export const content = style({
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  textAlign: 'center',
  gap: '12px',
  paddingTop: '8px',
});

export const iconBadge = style({
  width: '52px',
  height: '52px',
  borderRadius: vars.radius.pill,
  backgroundColor: `color-mix(in srgb, ${vars.color.danger} 14%, transparent)`,
  color: vars.color.danger,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  flexShrink: 0,
});

export const title = style({
  margin: 0,
  fontSize: fontSize.lg,
  lineHeight: lineHeight.lg,
  fontWeight: 600,
  color: vars.color.textPrimary,
});

export const message = style({
  margin: 0,
  fontSize: fontSize.md,
  lineHeight: lineHeight.md,
  color: vars.color.textMuted,
  maxWidth: '340px',
  overflowWrap: 'anywhere',
});

export const details = style({
  width: '100%',
  marginTop: '4px',
  textAlign: 'start',
  borderRadius: vars.radius.sm,
  border: `1px solid ${vars.color.border}`,
  backgroundColor: vars.color.bgPrimary,
  padding: '8px 10px',
});

export const detailsSummary = style({
  cursor: 'pointer',
  fontSize: fontSize.xs,
  lineHeight: lineHeight.xs,
  fontWeight: 500,
  color: vars.color.textMuted,
  userSelect: 'none',
});

export const detailsBody = style({
  margin: '8px 0 0',
  fontSize: fontSize.xs,
  lineHeight: lineHeight.sm,
  color: vars.color.textMuted,
  fontFamily: 'monospace',
  whiteSpace: 'pre-wrap',
  wordBreak: 'break-word',
  maxHeight: '140px',
  overflowY: 'auto',
});

export const footer = style({
  justifyContent: 'center',
  paddingTop: '8px',
});

export const okayButton = style({
  width: '100%',
});
