import { style } from '@vanilla-extract/css';
import { vars } from '@/theme/vars.css';

export const window = style({
  position: 'relative',
  display: 'flex',
  flexDirection: 'column',
  height: '100vh',
  overflow: 'hidden',
  backgroundColor: vars.color.bgSecondary,
  color: vars.color.textPrimary,
});

export const notice = style({
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '8px',
  height: '100vh',
  padding: '0 24px',
  textAlign: 'center',
  backgroundColor: vars.color.bgSecondary,
  color: vars.color.textPrimary,
});

export const noticeTitle = style({
  margin: 0,
  fontSize: '1.3rem',
  fontWeight: 700,
});

export const noticeBody = style({
  margin: 0,
  color: vars.color.textMuted,
});
