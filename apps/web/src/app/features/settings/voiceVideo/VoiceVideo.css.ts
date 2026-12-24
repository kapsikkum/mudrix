import { style } from '@vanilla-extract/css';
import { vars } from '@/theme/vars.css';
import { fontSize } from '@/theme/typeScale';
import { inlineStartSide } from '@/theme/direction.css';

export const field = style({
  display: 'flex',
  flexDirection: 'column',
  gap: '6px',
  marginBottom: '16px',
});

export const columns = style({
  display: 'grid',
  gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
  columnGap: '24px',
  rowGap: '16px',
  alignItems: 'start',
  marginBottom: '16px',
});

export const micTest = style({
  display: 'flex',
  alignItems: 'center',
  gap: '12px',
  marginBottom: '12px',
});

export const monitorWarning = style({
  display: 'flex',
  alignItems: 'flex-start',
  gap: '6px',
  color: vars.color.warning,
  fontSize: fontSize.rem82,
  lineHeight: 1.5,
  margin: '0 0 8px',
});

export const meter = style({
  position: 'relative',
  flex: 1,
  height: '10px',
  borderRadius: '999px',
  overflow: 'hidden',
  backgroundColor: vars.color.bgTertiary,
});

export const meterFill = style({
  position: 'absolute',
  inset: 0,
  transformOrigin: `${inlineStartSide} center`,
  backgroundColor: vars.color.success,
  transition: 'transform 60ms linear',
});

export const preview = style({
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'flex-start',
  gap: '12px',
});

export const previewFrame = style({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: '100%',
  maxWidth: '360px',
  aspectRatio: '16 / 9',
  borderRadius: vars.radius.md,
  overflow: 'hidden',
  backgroundColor: vars.color.bgTertiary,
});

export const previewVideo = style({
  width: '100%',
  height: '100%',
  objectFit: 'cover',
  transform: 'scaleX(-1)',
});

export const previewIcon = style({
  color: vars.color.textMuted,
});
