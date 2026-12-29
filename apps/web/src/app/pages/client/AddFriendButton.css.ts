import { style } from '@vanilla-extract/css';
import { vars } from '@/theme/vars.css';
import { fontSize } from '@/theme/typeScale';

/** The word beside the icon: on a phone the header keeps the icon alone. */
export const label = style({
  '@media': { '(max-width: 480px)': { display: 'none' } },
});

/** Why nothing opened, shown under the picker when a submit names nobody. */
export const error = style({
  margin: '8px 0 0',
  fontSize: fontSize.xs,
  color: vars.color.danger,
});
