import { style } from '@vanilla-extract/css';
import { vars } from '@/theme/vars.css';

export const preview = style({
  display: 'flex',
  flexDirection: 'column',
  gap: '12px',
  width: '100%',
  maxWidth: '320px',
  minHeight: 0,
});

export const card = style({
  position: 'relative',
  display: 'flex',
  flexDirection: 'column',
  minHeight: 0,
  borderRadius: '16px',
  backgroundColor: vars.color.bgPrimary,
  border: `1px solid ${vars.color.border}`,
  boxShadow: '0 8px 28px rgba(0,0,0,0.35)',
  selectors: {
    // Frames reach past the card's edges
    '&[data-framed]': { marginTop: '36px', marginBottom: '32px' },
  },
});

export const memberList = style({
  flexShrink: 0,
  padding: '4px',
  borderRadius: vars.radius.md,
  backgroundColor: vars.color.bgPrimary,
  border: `1px solid ${vars.color.border}`,
});
