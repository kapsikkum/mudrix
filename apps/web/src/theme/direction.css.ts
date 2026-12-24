import { createVar, globalStyle, style } from '@vanilla-extract/css';

export const inlineSign = createVar();
export const inlineStartSide = createVar();
export const inlineEndSide = createVar();
/** The safe-area inset on the reading start / end side (the insets themselves are physical) */
export const safeInlineStart = createVar();
export const safeInlineEnd = createVar();

globalStyle(':root', {
  vars: {
    [inlineSign]: '1',
    [inlineStartSide]: 'left',
    [inlineEndSide]: 'right',
    [safeInlineStart]: 'var(--safe-left)',
    [safeInlineEnd]: 'var(--safe-right)',
  },
});
globalStyle('[dir="rtl"]', {
  vars: {
    [inlineSign]: '-1',
    [inlineStartSide]: 'right',
    [inlineEndSide]: 'left',
    [safeInlineStart]: 'var(--safe-right)',
    [safeInlineEnd]: 'var(--safe-left)',
  },
});

export const mirrorRtl = style({
  selectors: { '[dir="rtl"] &': { scale: '-1 1' } },
});
