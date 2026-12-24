import { globalStyle, keyframes, style } from '@vanilla-extract/css';
import { fontSize } from '@/theme/typeScale';

const marqueeScroll = keyframes({
  '0%, 15%': { transform: 'translateX(0)' },
  '85%, 100%': { transform: 'translateX(var(--marquee-distance))' },
});

export const marquee = style({
  display: 'block',
  minWidth: 0,
  overflow: 'hidden',
  fontSize: fontSize.sm,
  fontWeight: 600,
  lineHeight: 1.35,
  whiteSpace: 'nowrap',
});

const MARQUEE_FADE = '10px';

export const marqueeScrolling = style([
  marquee,
  {
    marginLeft: `-${MARQUEE_FADE}`,
    maskImage: `linear-gradient(to right, transparent, #000 ${MARQUEE_FADE}, #000 calc(100% - ${MARQUEE_FADE}), transparent)`,
  },
]);

export const marqueeText = style({
  display: 'inline-block',
});

globalStyle(`${marqueeScrolling} ${marqueeText}`, {
  paddingLeft: MARQUEE_FADE,
  paddingRight: MARQUEE_FADE,
  animation: `${marqueeScroll} var(--marquee-duration) linear infinite alternate`,
});

globalStyle(`${marqueeScrolling}:hover ${marqueeText}`, { animationPlayState: 'paused' });

globalStyle(`html.reduce-motion ${marqueeScrolling} ${marqueeText}`, { animationName: 'none' });
