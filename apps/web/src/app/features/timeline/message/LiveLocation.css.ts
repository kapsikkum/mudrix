import { style } from '@vanilla-extract/css';
import { vars } from '@/theme/vars.css';

export const message = style({
  display: 'inline-flex',
  alignItems: 'flex-start',
  gap: '8px',
  maxWidth: '420px',
});

export const details = style({
  display: 'flex',
  flexDirection: 'column',
  gap: '2px',
  minWidth: 0,
});

export const icon = style({
  flexShrink: 0,
  marginTop: '2px',
  color: vars.color.accent,
});

export const iconEnded = style([icon, { color: vars.color.textMuted }]);

export const title = style({
  fontWeight: 600,
  color: vars.color.textPrimary,
});

export const ended = style({
  color: vars.color.textSecondary,
});

export const status = style({
  display: 'flex',
  flexWrap: 'wrap',
  columnGap: '12px',
  fontSize: '0.85em',
  color: vars.color.textSecondary,
});

export const actions = style({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  columnGap: '16px',
  rowGap: '4px',
});

const action = style({
  padding: 0,
  border: 'none',
  background: 'none',
  font: 'inherit',
  fontWeight: 500,
  textAlign: 'start',
  textDecoration: 'none',
  cursor: 'pointer',
  ':hover': { textDecoration: 'underline' },
  ':disabled': { opacity: 0.6, cursor: 'default', textDecoration: 'none' },
});

export const link = style([action, { color: vars.color.accent }]);

export const stop = style([action, { color: vars.color.danger }]);

export const bar = style({
  listStyle: 'none',
  margin: 0,
  padding: '4px 0',
  maxHeight: '144px',
  overflowY: 'auto',
  flexShrink: 0,
  backgroundColor: vars.color.bgTertiary,
  borderBottom: `1px solid ${vars.color.border}`,
  fontSize: '0.9rem',
});

export const barRow = style({
  display: 'flex',
  alignItems: 'flex-start',
  gap: '8px',
  padding: '6px 16px',
});

export const barText = style({
  display: 'flex',
  flexDirection: 'column',
  flex: 1,
  minWidth: 0,
});

export const name = style({
  fontWeight: 600,
  color: vars.color.textPrimary,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
});
