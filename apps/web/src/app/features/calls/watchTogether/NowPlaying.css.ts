import { globalStyle, keyframes, style } from '@vanilla-extract/css';
import { vars } from '@/theme/vars.css';
import { fontSize } from '@/theme/typeScale';
import { flipX } from '@/theme/direction';

const bounce = keyframes({
  '0%, 100%': { transform: 'scaleY(0.3)' },
  '50%': { transform: 'scaleY(1)' },
});

// Three bars that bounce while the video plays
export const eq = style({
  display: 'inline-flex',
  alignItems: 'flex-end',
  gap: '2px',
  height: '12px',
  color: vars.color.accent,
});

export const eqPlaying = style([eq]);

export const eqBar = style({
  width: '3px',
  height: '100%',
  borderRadius: '1px',
  backgroundColor: 'currentColor',
  transform: 'scaleY(0.3)',
  transformOrigin: 'bottom',
});

globalStyle(`${eqPlaying} ${eqBar}`, {
  animation: `${bounce} 900ms ease-in-out infinite`,
});

globalStyle(`${eqPlaying} ${eqBar}:nth-child(2)`, { animationDelay: '-300ms' });
globalStyle(`${eqPlaying} ${eqBar}:nth-child(3)`, { animationDelay: '-600ms' });

globalStyle(`html.reduce-motion ${eqPlaying} ${eqBar}`, {
  animationName: 'none',
  transform: 'scaleY(0.55)',
});

globalStyle(`html.reduce-motion ${eqPlaying} ${eqBar}:nth-child(2)`, { transform: 'scaleY(1)' });
globalStyle(`html.reduce-motion ${eqPlaying} ${eqBar}:nth-child(3)`, { transform: 'scaleY(0.75)' });

// What is playing, at the top of the call's panel in the sidebar
export const pill = style({
  display: 'flex',
  alignItems: 'center',
  gap: '10px',
  color: vars.color.textPrimary,
});

export const pillCover = style({
  width: '57px',
  height: '32px',
  flexShrink: 0,
  objectFit: 'cover',
  borderRadius: vars.radius.sm,
  backgroundColor: vars.color.bgTertiary,
});

// Music (a Topic channel) has square album art
export const pillCoverSquare = style([pillCover, { width: '32px' }]);

export const pillText = style({
  display: 'flex',
  flexDirection: 'column',
  flex: 1,
  minWidth: 0,
});

export const pillControls = style({
  display: 'flex',
  alignItems: 'center',
  gap: '4px',
  flexShrink: 0,
});

export const pillArtist = style({
  display: 'flex',
  alignItems: 'center',
  gap: '6px',
  minWidth: 0,
  fontSize: fontSize.xs,
  color: vars.color.textMuted,
});

globalStyle(`${pillArtist} ${eq}`, { height: '10px', flexShrink: 0 });

export const pillArtistName = style({
  minWidth: 0,
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
});

const marqueeScroll = keyframes({
  '0%, 15%': { transform: 'translateX(0)' },
  '85%, 100%': { transform: `translateX(${flipX('var(--marquee-distance)')})` },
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
    marginInlineStart: `-${MARQUEE_FADE}`,
    maskImage: `linear-gradient(to right, transparent, #000 ${MARQUEE_FADE}, #000 calc(100% - ${MARQUEE_FADE}), transparent)`,
  },
]);

export const marqueeText = style({
  display: 'inline-block',
});

globalStyle(`${marqueeScrolling} ${marqueeText}`, {
  paddingInlineStart: MARQUEE_FADE,
  paddingInlineEnd: MARQUEE_FADE,
  animation: `${marqueeScroll} var(--marquee-duration) linear infinite alternate`,
});

globalStyle(`${marqueeScrolling}:hover ${marqueeText}`, { animationPlayState: 'paused' });

globalStyle(`html.reduce-motion ${marqueeScrolling} ${marqueeText}`, { animationName: 'none' });
