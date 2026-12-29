import { globalStyle, style } from '@vanilla-extract/css';
import { vars } from '@/theme/vars.css';
import { fontSize, lineHeight } from '@/theme/typeScale';

const visuallyHidden = {
  position: 'absolute',
  width: '1px',
  height: '1px',
  margin: '-1px',
  overflow: 'hidden',
  clipPath: 'inset(50%)',
  whiteSpace: 'nowrap',
} as const;

export const page = style({
  flex: 1,
  minWidth: 0,
  height: '100%',
  overflowY: 'auto',
  overscrollBehavior: 'contain',
  padding:
    '24px max(24px, env(safe-area-inset-right)) calc(40px + env(safe-area-inset-bottom)) max(24px, env(safe-area-inset-left))',
  color: vars.color.textPrimary,
  '@media': {
    '(max-width: 768px)': {
      padding:
        '16px max(16px, env(safe-area-inset-right)) calc(40px + env(safe-area-inset-bottom)) max(16px, env(safe-area-inset-left))',
    },
  },
});

export const inner = style({
  width: '100%',
  maxWidth: '760px',
  margin: '0 auto',
  display: 'flex',
  flexDirection: 'column',
  gap: '24px',
  containerType: 'inline-size',
});

/** A phone names the page in the app's own header already. */
export const title = style({
  margin: '0 0 -8px',
  fontSize: fontSize.lg,
  fontWeight: 600,
  lineHeight: lineHeight.lg,
  '@media': { '(max-width: 768px)': visuallyHidden },
});

export const toolbar = style({ display: 'flex', alignItems: 'center', gap: '8px' });

globalStyle(`${toolbar} > :first-child`, { flex: 1, minWidth: 0 });

export const status = style({
  margin: 0,
  fontSize: fontSize.sm,
  color: vars.color.textMuted,
});

export const empty = style({ paddingBlock: '64px' });

export const group = style({ display: 'flex', flexDirection: 'column', gap: '4px' });

export const groupTitle = style({
  margin: 0,
  fontSize: fontSize.sm,
  fontWeight: 600,
  lineHeight: lineHeight.sm,
});

export const groupCount = style({
  marginInlineStart: '4px',
  fontWeight: 400,
  fontVariantNumeric: 'tabular-nums',
  color: vars.color.textMuted,
});

/** The rows reach 8px past the headings, so their text lines up and the hover has room. */
export const rows = style({ margin: '0 -8px', padding: 0, listStyle: 'none' });

export const row = style({
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
  minWidth: 0,
  paddingInlineEnd: '8px',
  borderRadius: vars.radius.md,
  ':hover': { backgroundColor: vars.color.bgHover },
});

export const requestRow = style([
  row,
  {
    '@container': {
      '(max-width: 480px)': { flexDirection: 'column', alignItems: 'stretch', gap: 0 },
    },
  },
]);

export const rowMain = style({
  flex: '1 1 0',
  minWidth: 0,
  display: 'flex',
  alignItems: 'center',
  gap: '12px',
  minHeight: '56px',
  padding: '8px',
  border: 'none',
  borderRadius: vars.radius.md,
  background: 'none',
  color: 'inherit',
  font: 'inherit',
  textAlign: 'start',
  cursor: 'pointer',
  ':focus-visible': { outline: `2px solid ${vars.color.accent}`, outlineOffset: '-2px' },
});

export const rowText = style({
  flex: 1,
  minWidth: 0,
  display: 'flex',
  flexDirection: 'column',
  gap: '2px',
});

const oneLine = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } as const;

export const rowName = style({
  ...oneLine,
  fontSize: fontSize.md,
  fontWeight: 500,
  lineHeight: 1.3,
});

export const rowSub = style({
  ...oneLine,
  fontSize: fontSize.sm,
  lineHeight: 1.35,
  color: vars.color.textMuted,
});

export const rowActions = style({
  display: 'flex',
  alignItems: 'center',
  gap: '4px',
  flexShrink: 0,
});

globalStyle(`${requestRow} > ${rowActions}`, {
  '@container': {
    '(max-width: 480px)': { paddingInlineStart: '60px', paddingBottom: '8px' },
  },
});
