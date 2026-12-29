import { style } from '@vanilla-extract/css';
import { vars } from '@/theme/vars.css';
import { scaleIn, fast } from '@/theme/animations.css';
import { zIndex } from '@/theme/zIndex';
import { fontSize } from '@/theme/typeScale';

export const group = style({
  display: 'flex',
  flexDirection: 'column',
  gap: '20px',
  paddingTop: '16px',
  borderTop: `1px solid ${vars.color.border}`,
});

export const groupTitle = style({
  margin: 0,
  fontSize: fontSize.rem105,
  fontWeight: 600,
  color: vars.color.textPrimary,
});

export const note = style({
  margin: 0,
  fontSize: fontSize.rem82,
  color: vars.color.textMuted,
  lineHeight: 1.5,
});

export const customizerLayout = style({
  display: 'flex',
  gap: '20px',
  alignItems: 'flex-start',
  '@media': {
    'screen and (max-width: 900px)': {
      flexDirection: 'column',
    },
  },
});

export const editorCol = style({
  flex: '1 1 260px',
  minWidth: 0,
  display: 'flex',
  flexDirection: 'column',
  gap: '16px',
});

export const previewCol = style({
  flex: '0 0 280px',
  width: '280px',
  position: 'sticky',
  top: '20px',
  display: 'flex',
  flexDirection: 'column',
  gap: '10px',
  overflow: 'visible',
  '@media': {
    'screen and (max-width: 900px)': {
      position: 'static',
      width: '100%',
      maxWidth: '300px',
      margin: '0 auto',
    },
  },
});

export const previewHeading = style({
  fontSize: fontSize.rem75,
  fontWeight: 600,
  color: vars.color.textMuted,
  margin: 0,
});

/* --- Accent Swatches & Input --- */

export const swatches = style({
  display: 'flex',
  flexWrap: 'wrap',
  gap: '8px',
  marginBottom: '10px',
});

export const swatch = style({
  width: '28px',
  height: '28px',
  borderRadius: '50%',
  border: '2px solid transparent',
  cursor: 'pointer',
  padding: 0,
  boxShadow: `inset 0 0 0 1px rgba(0,0,0,0.25)`,
  selectors: {
    '&[aria-pressed="true"]': {
      borderColor: vars.color.textPrimary,
      outline: `2px solid ${vars.color.bgSecondary}`,
      outlineOffset: '-4px',
    },
    '&:focus-visible': { outline: `2px solid ${vars.color.accent}`, outlineOffset: '2px' },
  },
});

export const colorInputRow = style({
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
  flexWrap: 'wrap',
});

export const colorInput = style({
  width: '36px',
  height: '28px',
  padding: 0,
  border: `1px solid ${vars.color.border}`,
  borderRadius: vars.radius.sm,
  backgroundColor: 'transparent',
  cursor: 'pointer',
});

export const hexInput = style({
  width: '110px',
  fontFamily: 'monospace',
});

export const accentPreview = style({
  display: 'inline-flex',
  alignItems: 'center',
  padding: '4px 12px',
  borderRadius: vars.radius.sm,
  fontSize: fontSize.rem80,
  fontWeight: 600,
});

export const statusRow = style({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '10px',
});

/* --- Floating Save Bar --- */

export const floatingSaveBar = style({
  position: 'sticky',
  bottom: '16px',
  zIndex: zIndex.pinned,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '16px',
  padding: '12px 20px',
  borderRadius: vars.radius.md,
  backgroundColor: vars.color.bgPrimary,
  border: `1px solid ${vars.color.border}`,
  boxShadow: '0 8px 32px rgba(0,0,0,0.4)',
  animation: `${scaleIn} ${fast} ease`,
});

export const floatingSaveText = style({
  fontSize: fontSize.rem88,
  fontWeight: 600,
  color: vars.color.textPrimary,
});

export const floatingSaveActions = style({
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
});

// ---------- badges ----------

export const badgeList = style({
  display: 'flex',
  flexDirection: 'column',
  gap: '8px',
});

export const badgeItem = style({
  display: 'flex',
  alignItems: 'center',
  gap: '12px',
  padding: '10px 12px',
  borderRadius: vars.radius.md,
  border: `1px solid ${vars.color.border}`,
  backgroundColor: vars.color.bgPrimary,
});

export const badgeIcon = style({
  display: 'flex',
  flexShrink: 0,
});

export const badgeText = style({
  flex: 1,
  minWidth: 0,
  display: 'flex',
  flexDirection: 'column',
  gap: '2px',
});

export const badgeTitle = style({
  fontSize: fontSize.rem90,
  fontWeight: 600,
  color: vars.color.textPrimary,
});

export const badgeHint = style({
  fontSize: fontSize.rem80,
  lineHeight: 1.4,
  color: vars.color.textMuted,
});

export const badgeAuto = style({
  flexShrink: 0,
  padding: '2px 8px',
  borderRadius: vars.radius.pill,
  fontSize: fontSize.rem72,
  fontWeight: 600,
  color: vars.color.textMuted,
  backgroundColor: vars.color.bgTertiary,
});
