import { globalStyle, keyframes, style } from '@vanilla-extract/css';
import { vars } from '@/theme/vars.css';
import { fast } from '@/theme/animations.css';
import { fontSize } from '@/theme/typeScale';

export const hero = style({
  display: 'flex',
  alignItems: 'flex-start',
  gap: '20px',
  paddingBottom: '20px',
  marginBottom: '20px',
  borderBottom: `1px solid ${vars.color.border}`,
});

export const heroInfo = style({
  display: 'flex',
  flex: 1,
  minWidth: 0,
  flexDirection: 'column',
  alignItems: 'flex-start',
  // As tall as the logo, so the name sits beside its middle when there are no buttons below it
  justifyContent: 'center',
  minHeight: '64px',
  gap: '12px',
});

export const nameRow = style({
  display: 'flex',
  alignItems: 'center',
  gap: '10px',
});

export const appName = style({
  fontSize: fontSize.rem140,
  fontWeight: 600,
  lineHeight: 1.2,
  color: vars.color.textPrimary,
});

export const versionTag = style({
  fontSize: fontSize.rem75,
  fontWeight: 600,
  padding: '2px 8px',
  borderRadius: vars.radius.sm,
  backgroundColor: vars.color.bgTertiary,
  border: `1px solid ${vars.color.border}`,
  color: vars.color.textMuted,
});

export const heroActions = style({
  display: 'flex',
  alignItems: 'center',
  flexWrap: 'wrap',
  gap: '8px',
  ':empty': { display: 'none' },
});

/** A row of link buttons under a section heading. */
export const linkRow = style({
  display: 'flex',
  alignItems: 'center',
  flexWrap: 'wrap',
  gap: '8px',
});

/** The "include pre-releases" switch under the buttons. */
export const prereleaseRow = style({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '8px',
  fontSize: fontSize.rem85,
  color: vars.color.textMuted,
  cursor: 'pointer',
});

/** The result of a manual update check; quiet unless it failed. */
export const updateStatus = style({
  fontSize: fontSize.rem85,
  lineHeight: 1.35,
  color: vars.color.textMuted,
  selectors: {
    '&[data-error="true"]': { color: vars.color.error },
  },
});

export const sourceBtn = style({
  display: 'inline-flex',
  alignItems: 'center',
  boxSizing: 'border-box',
  gap: '8px',
  // Links and buttons start from different line heights; the same box keeps them one height.
  minHeight: '34px',
  lineHeight: 1.25,
  padding: '6px 16px',
  borderRadius: vars.radius.sm,
  border: `1px solid ${vars.color.border}`,
  backgroundColor: vars.color.bgTertiary,
  color: vars.color.textPrimary,
  cursor: 'pointer',
  textDecoration: 'none',
  fontFamily: vars.font.body,
  fontSize: fontSize.rem85,
  fontWeight: 500,
  whiteSpace: 'nowrap',
  transition: `border-color ${fast}, background-color ${fast}, opacity ${fast}`,
  ':hover': { borderColor: vars.color.accent, textDecoration: 'none' },
  selectors: {
    // A button that is working says so: dimmed, and the pointer shows progress.
    '&:disabled': { opacity: 0.7, cursor: 'progress' },
  },
});

const spin = keyframes({ to: { transform: 'rotate(360deg)' } });

const fadeIn = keyframes({ from: { opacity: 0 }, to: { opacity: 1 } });

/** A button's label: it fades in when it changes, and out just before it changes back. */
export const label = style({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '8px',
  opacity: 1,
  transition: 'opacity 0.4s ease',
  animation: `${fadeIn} 0.4s ease`,
});

/** An icon that turns while its button is busy. */
export const spinning = style({ animation: `${spin} 0.9s linear infinite` });

export const downloadBtn = style([
  sourceBtn,
  {
    backgroundColor: vars.color.accent,
    borderColor: vars.color.accent,
    color: vars.color.onAccent,
    selectors: {
      '&:hover': {
        backgroundColor: vars.color.accentHover,
        borderColor: vars.color.accentHover,
      },
    },
  },
]);

export const credit = style({
  margin: '0 0 10px',
  fontSize: fontSize.rem90,
  lineHeight: 1.5,
  color: vars.color.textMuted,
});

globalStyle(`${credit} a`, { fontSize: 'inherit' });
