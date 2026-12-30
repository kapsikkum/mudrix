import { globalStyle, style } from '@vanilla-extract/css';
import { vars } from '@/theme/vars.css';
import { slideInRight, med, fast } from '@/theme/animations.css';
import { fontSize } from '@/theme/typeScale';
import { zIndex } from '@/theme/zIndex';
import { safeInlineEnd } from '@/theme/direction.css';

export const container = style({
  position: 'fixed',
  // Above the composer and the phone tab bar, so a toast never covers what is being typed or sent
  bottom: 'calc(84px + env(safe-area-inset-bottom))',
  insetInlineEnd: `calc(20px + ${safeInlineEnd})`,
  zIndex: zIndex.toast,
  display: 'flex',
  flexDirection: 'column',
  gap: '8px',
  pointerEvents: 'none',
});

// The viewer has its buttons along the bottom; at the top only the one that closes it
globalStyle(`body:has([data-media-viewer]) ${container}`, {
  top: 'calc(64px + env(safe-area-inset-top))',
  bottom: 'auto',
});

export const list = style({
  display: 'flex',
  flexDirection: 'column',
  gap: '8px',
  selectors: { '&:empty': { display: 'none' } },
});

export const toast = style({
  display: 'flex',
  alignItems: 'center',
  gap: '10px',
  padding: '10px 16px',
  borderRadius: vars.radius.md,
  fontSize: fontSize.sm,
  fontWeight: 500,
  color: vars.color.textPrimary,
  backgroundColor: vars.color.bgSecondary,
  border: `1px solid ${vars.color.border}`,
  boxShadow: '0 4px 14px rgba(0,0,0,0.22)',
  animation: `${slideInRight} ${med} ease-out`,
  pointerEvents: 'all',
  maxWidth: 'min(360px, calc(100vw - 40px))',
});

const outline = (color: string) => style([toast, { borderColor: color }]);

export const toastInfo = outline(vars.color.accent);
export const toastSuccess = outline(vars.color.success);
export const toastError = outline(vars.color.error);
export const toastWarning = outline(vars.color.warning);

export const clickable = style({
  cursor: 'pointer',
  transition: `background-color ${fast}`,
  textAlign: 'start',
  font: 'inherit',
  selectors: {
    '&:hover': { backgroundColor: vars.color.bgHover },
    '&:focus-visible': { outline: `2px solid ${vars.color.accent}`, outlineOffset: '2px' },
  },
});

export const message = style({
  flex: 1,
  minWidth: 0,
});

export const action = style({
  fontWeight: 600,
  fontSize: fontSize.sm,
  whiteSpace: 'nowrap',
  padding: '4px 10px',
  borderRadius: vars.radius.sm,
  backgroundColor: vars.color.bgTertiary,
  color: vars.color.textPrimary,
  transition: `background-color ${fast}`,
  selectors: {
    [`${clickable}:hover &`]: { backgroundColor: vars.color.bgActive },
  },
});
