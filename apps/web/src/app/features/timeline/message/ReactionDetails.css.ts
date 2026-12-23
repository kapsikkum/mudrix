import { globalStyle, style } from '@vanilla-extract/css';
import { vars } from '@/theme/vars.css';
import { chatSize } from '../chatDisplay';

/** Added to the tooltip box: a card that wraps and scrolls instead of a one-line label. */
export const tooltip = style({
  display: 'flex',
  flexDirection: 'column',
  padding: '8px',
  borderRadius: vars.radius.md,
  whiteSpace: 'normal',
  maxWidth: '240px',
  maxHeight: '260px',
});

export const details = style({
  display: 'flex',
  flexDirection: 'column',
  minHeight: 0,
});

export const header = style({
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
  padding: '2px 8px 8px',
  marginBottom: '4px',
  borderBottom: `1px solid ${vars.color.border}`,
  minWidth: 0,
});

export const emoji = style({
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  flexShrink: 0,
  width: '28px',
  height: '28px',
  fontSize: '26px',
  lineHeight: 1,
});

globalStyle(`${emoji} img`, { width: '28px', height: '28px' });

export const shortcode = style({
  fontSize: chatSize(0.85),
  fontWeight: 600,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
});

export const list = style({
  listStyle: 'none',
  margin: 0,
  padding: 0,
  minHeight: 0,
  overflowY: 'auto',
  overscrollBehavior: 'contain',
});

export const row = style({
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
  padding: '5px 8px',
  minWidth: 0,
});

export const name = style({
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
  color: vars.color.textPrimary,
  fontSize: chatSize(0.85),
  fontWeight: 500,
});
