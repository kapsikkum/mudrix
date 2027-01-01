import { globalStyle, style } from '@vanilla-extract/css';

export const base = style({
  maxWidth: '100%',
  maxHeight: '40em',
  // Nothing a formula draws may leave its box: it can move things far outside of it
  contain: 'paint',
});

// Copying gives the source instead (doubled, to win over the message's own rule)
globalStyle(`${base}${base}, ${base}${base} *`, {
  userSelect: 'none',
  WebkitUserSelect: 'none',
});

export const inline = style([
  base,
  {
    display: 'inline-block',
    // Room for what sticks out of a letter, without moving the text around it
    padding: '0.2em 0.1em',
    margin: '-0.2em -0.1em',
  },
]);

export const scrolling = style({
  selectors: { [`${inline}&`]: { display: 'block', overflow: 'auto hidden', margin: 0 } },
});

export const display = style([
  base,
  { display: 'block', overflow: 'auto hidden', padding: '0.3em 0.1em' },
]);

export const tall = style({
  selectors: { [`${base}${base}&`]: { overflowY: 'auto' } },
});

globalStyle(`${display} .katex-display`, { margin: 0 });
globalStyle(`${display} .katex-display > .katex`, { textAlign: 'start' });
// A number follows its formula, instead of lying over one as wide as the message
globalStyle(`${display} .katex-display > .katex > .katex-html > .katex-tag`, {
  position: 'static',
  marginInlineStart: '2em',
});

export const copied = style({
  position: 'absolute',
  width: '1px',
  height: '1px',
  overflow: 'hidden',
  clipPath: 'inset(50%)',
  whiteSpace: 'nowrap',
});
