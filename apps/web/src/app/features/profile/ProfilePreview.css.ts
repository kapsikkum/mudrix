import { style } from '@vanilla-extract/css';
import { vars } from '@/theme/vars.css';
import { zIndex } from '@/theme/zIndex';
import { fontSize } from '@/theme/typeScale';

export const card = style({
  position: 'relative',
  borderRadius: '16px',
  backgroundColor: vars.color.bgPrimary,
  border: `1px solid ${vars.color.border}`,
  boxShadow: '0 8px 32px rgba(0,0,0,0.3)',
  display: 'flex',
  flexDirection: 'column',
  overflow: 'visible',
  width: '100%',
  minHeight: '340px',
  selectors: {
    // Frames reach past the card's edges
    '&[data-framed]': { marginTop: '36px', marginBottom: '32px' },
  },
});

export const compact = style({ minHeight: 0 });

export const bannerWrap = style({
  position: 'relative',
  height: '110px',
  width: '100%',
  backgroundColor: vars.color.bgTertiary,
  flexShrink: 0,
  borderStartStartRadius: '15px',
  borderStartEndRadius: '15px',
  overflow: 'hidden',
  selectors: { [`${compact} &`]: { height: '84px' } },
});

export const banner = style({
  position: 'absolute',
  inset: 0,
  width: '100%',
  height: '100%',
  objectFit: 'cover',
});

export const bannerFallback = style({
  position: 'absolute',
  inset: 0,
  width: '100%',
  height: '100%',
});

export const avatarRow = style({
  position: 'relative',
  marginTop: '-42px',
  paddingInlineStart: '16px',
  display: 'flex',
  alignItems: 'center',
  zIndex: zIndex.above,
});

export const avatarWrap = style({
  position: 'relative',
  padding: '6px',
  borderRadius: '50%',
  backgroundColor: vars.color.bgPrimary,
  lineHeight: 0,
  display: 'inline-flex',
  boxShadow: `0 0 0 1px ${vars.color.border}`,
});

export const body = style({
  margin: '12px 16px 16px',
  padding: '12px 16px',
  borderRadius: vars.radius.md,
  backgroundColor: vars.color.bgSecondary,
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'flex-start',
  gap: '4px',
  zIndex: zIndex.above,
  position: 'relative',
});

export const displayName = style({
  fontSize: fontSize.lg,
  fontWeight: 600,
  color: vars.color.textPrimary,
  lineHeight: 1.25,
  wordBreak: 'break-word',
});

export const userId = style({
  fontSize: fontSize.rem80,
  color: vars.color.textMuted,
});

export const pronouns = style({
  fontSize: fontSize.rem78,
  color: vars.color.textSecondary,
});

export const divider = style({
  width: '100%',
  height: '1px',
  backgroundColor: vars.color.border,
  margin: '8px 0',
});

export const sectionHeader = style({
  fontSize: fontSize.rem75,
  fontWeight: 600,
  color: vars.color.textMuted,
  marginBottom: '2px',
});

export const bio = style({
  fontSize: fontSize.rem82,
  color: vars.color.textPrimary,
  lineHeight: 1.45,
  whiteSpace: 'pre-wrap',
  wordBreak: 'break-word',
});
