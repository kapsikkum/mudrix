import { globalStyle, style } from '@vanilla-extract/css';
import { backdrop } from '@/theme/backdrop';
import { vars } from '@/theme/vars.css';
import { fast } from '@/theme/animations.css';
import { TABLET_QUERY } from '@/const/breakpoints';
import { fontSize } from '@/theme/typeScale';

export const TITLE_BAR_HEIGHT = 40;

const SPACE_BAR_WIDTH = 64;
const CORNER_RADIUS = 8;

const drag = { WebkitAppRegion: 'drag' } as Record<string, string>;
const noDrag = { WebkitAppRegion: 'no-drag' } as Record<string, string>;

export const titleBar = style({
  ...drag,
  position: 'relative',
  flexShrink: 0,
  height: `${TITLE_BAR_HEIGHT}px`,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'flex-end',
  paddingLeft: '8px',
  paddingRight: 'calc(100vw - env(titlebar-area-x, 0px) - env(titlebar-area-width, 100vw) + 8px)',
  ...backdrop('primary'),
  userSelect: 'none',
  zIndex: 2,
  '::before': {
    content: '""',
    position: 'absolute',
    left: `${SPACE_BAR_WIDTH - 1}px`,
    top: '100%',
    width: '1px',
    height: `${CORNER_RADIUS}px`,
    ...backdrop('primary'),
    pointerEvents: 'none',
  },
  '::after': {
    content: '""',
    position: 'absolute',
    left: `${SPACE_BAR_WIDTH - 1}px`,
    right: 0,
    top: 'calc(100% - 1px)',
    height: `${CORNER_RADIUS + 1}px`,
    borderTop: `1px solid ${vars.color.border}`,
    borderLeft: `1px solid ${vars.color.border}`,
    borderTopLeftRadius: `${CORNER_RADIUS}px`,
    pointerEvents: 'none',
  },
  selectors: {
    'html.desktop-darwin:not(.desktop-fullscreen) &': { paddingLeft: '80px' },
    // Drawn traffic lights stay in fullscreen: they are the only way out besides the keyboard
    'html.desktop-controls-left &': { paddingLeft: '80px' },
    'html.desktop-controls-right &': { paddingRight: 0 },
  },
  '@media': {
    '(max-width: 768px)': { display: 'none' },
    // The sidebar is a drawer here, so the bar has no space column to curve around.
    [TABLET_QUERY]: { paddingLeft: '4px' },
  },
});
globalStyle(`${titleBar}::before`, { '@media': { [TABLET_QUERY]: { display: 'none' } } });
globalStyle(`${titleBar}::after`, {
  '@media': { [TABLET_QUERY]: { left: 0, borderLeft: 'none', borderTopLeftRadius: 0 } },
});

export const titleBarFixed = style([
  titleBar,
  {
    position: 'fixed',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 10,
    backgroundColor: 'transparent',
    '::before': { display: 'none' },
    '::after': { display: 'none' },
  },
]);

export const start = style({
  ...noDrag,
  display: 'flex',
  alignItems: 'center',
  marginRight: 'auto',
});

export const center = style({
  ...noDrag,
  position: 'absolute',
  left: '50%',
  transform: 'translateX(-50%)',
  width: 'min(480px, 40vw)',
});

export const end = style({
  ...noDrag,
  display: 'flex',
  alignItems: 'center',
  gap: '4px',
});

export const search = style({
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
  width: '100%',
  height: '28px',
  padding: '0 8px 0 10px',
  borderRadius: vars.radius.md,
  border: `1px solid ${vars.color.border}`,
  backgroundColor: vars.color.bgSecondary,
  color: vars.color.textMuted,
  fontSize: fontSize.sm,
  cursor: 'pointer',
  transition: `border-color ${fast}, color ${fast}`,
  ':hover': {
    borderColor: `rgba(${vars.color.accentRgb}, 0.5)`,
    color: vars.color.textPrimary,
  },
});

export const searchLabel = style({
  flex: 1,
  minWidth: 0,
  textAlign: 'left',
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
});

/** One pill for the whole shortcut ("Ctrl K"), as the old app showed it. */
export const searchKbd = style({
  flexShrink: 0,
  fontSize: fontSize.xs,
  fontFamily: 'inherit',
  lineHeight: 1,
  padding: '4px 6px',
  borderRadius: vars.radius.sm,
  backgroundColor: vars.color.bgTertiary,
  color: vars.color.textMuted,
});

export const windowControls = style({
  ...noDrag,
  display: 'flex',
  alignSelf: 'stretch',
  marginLeft: '8px',
});

export const windowButton = style({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: '46px',
  height: '100%',
  color: vars.color.textMuted,
  transition: `background-color ${fast}, color ${fast}`,
  ':hover': {
    backgroundColor: vars.color.bgHover,
    color: vars.color.textPrimary,
  },
});

export const closeButton = style([
  windowButton,
  {
    ':hover': {
      backgroundColor: '#c42b1c',
      color: '#ffffff',
    },
  },
]);

export const kdeControls = style({
  ...noDrag,
  display: 'flex',
  alignItems: 'center',
  alignSelf: 'stretch',
  gap: '4px',
  marginLeft: '8px',
  paddingRight: '8px',
});

/** Breeze: round buttons that light up under the pointer */
export const kdeButton = style({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: '24px',
  height: '24px',
  borderRadius: '50%',
  color: vars.color.textMuted,
  transition: `background-color ${fast}, color ${fast}`,
  ':hover': {
    backgroundColor: vars.color.bgHover,
    color: vars.color.textPrimary,
  },
  ':active': {
    backgroundColor: vars.color.bgTertiary,
  },
});

export const kdeClose = style({
  ':hover': {
    backgroundColor: '#da4453',
    color: '#ffffff',
  },
  ':active': {
    backgroundColor: '#b53a46',
    color: '#ffffff',
  },
});

export const macControls = style({
  ...noDrag,
  position: 'absolute',
  left: '14px',
  top: 0,
  bottom: 0,
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
});

export const macGlyph = style({
  opacity: 0,
  color: 'rgba(0, 0, 0, 0.6)',
  transition: `opacity ${fast}`,
});

globalStyle(`${macControls}:hover ${macGlyph}`, { opacity: 1 });

export const macButton = style({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: '12px',
  height: '12px',
  borderRadius: '50%',
  boxShadow: 'inset 0 0 0 0.5px rgba(0, 0, 0, 0.25)',
  ':active': { filter: 'brightness(0.8)' },
});

export const macClose = style({ backgroundColor: '#ff5f57' });
export const macMinimize = style({ backgroundColor: '#febc2e' });
export const macMaximize = style({ backgroundColor: '#28c840' });
