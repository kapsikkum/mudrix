import { globalStyle, style } from '@vanilla-extract/css';
import { vars } from '@/theme/vars.css';
import { inlineEndSide } from '@/theme/direction.css';

/** A drawn track, filled up to `--fill`. */
export const range = style({
  flex: 1,
  minWidth: 0,
  height: '16px',
  margin: 0,
  appearance: 'none',
  background: 'transparent',
  cursor: 'pointer',
  ':disabled': { opacity: 0.4, cursor: 'not-allowed' },
  ':focus-visible': { outline: 'none' },
});

const fillTrack = {
  height: '4px',
  borderRadius: '2px',
  background: `linear-gradient(to ${inlineEndSide}, ${vars.color.accent} var(--fill, 100%), ${vars.color.border} var(--fill, 100%))`,
};
const fillThumb = {
  appearance: 'none',
  width: '14px',
  height: '14px',
  marginTop: '-6px',
  borderRadius: '50%',
  border: 'none',
  backgroundColor: '#fff',
  boxShadow: '0 1px 3px rgba(0, 0, 0, 0.4)',
} as const;

globalStyle(`${range}::-webkit-slider-runnable-track`, fillTrack);
globalStyle(`${range}::-moz-range-track`, fillTrack);
globalStyle(`${range}::-webkit-slider-thumb`, fillThumb);
globalStyle(`${range}::-moz-range-thumb`, { ...fillThumb, marginTop: 0 });
globalStyle(`${range}:focus-visible::-webkit-slider-thumb`, {
  boxShadow: `0 0 0 3px rgba(${vars.color.accentRgb}, 0.45)`,
});
globalStyle(`${range}:focus-visible::-moz-range-thumb`, {
  boxShadow: `0 0 0 3px rgba(${vars.color.accentRgb}, 0.45)`,
});
