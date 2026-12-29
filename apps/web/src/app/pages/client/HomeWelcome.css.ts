import { globalStyle, keyframes, style } from '@vanilla-extract/css';
import { vars } from '@/theme/vars.css';
import { fontSize, lineHeight } from '@/theme/typeScale';

/** Phones: everything stacks and fills the width. */
const PHONE = '(max-width: 480px)';
/** Touch screens get bigger targets; a keyboard tip means nothing there. */
const TOUCH = '(max-width: 768px), (pointer: coarse)';
const NO_MOTION = '(prefers-reduced-motion: reduce)';

const appear = keyframes({
  from: { opacity: 0, transform: 'translateY(8px)' },
  to: { opacity: 1, transform: 'none' },
});

/** Entrance: each block rises in a beat after the one above it (`--i` is its place in line). */
export const enter = style({
  animation: `${appear} 320ms cubic-bezier(0.2, 0.7, 0.3, 1) both`,
  animationDelay: 'calc(var(--i, 0) * 55ms)',
  '@media': { [NO_MOTION]: { animation: 'none' } },
});

/** The scroll area; the content centres itself in it while it fits. */
export const home = style({
  flex: 1,
  minWidth: 0,
  height: '100%',
  overflowY: 'auto',
  overscrollBehavior: 'contain',
  // Content scrolling out at the bottom fades away instead of being cut off; the padding below the
  // last block is at least as tall as the fade, so the end of the page is never dimmed.
  maskImage: 'linear-gradient(to bottom, #000 calc(100% - 36px), transparent)',
  WebkitMaskImage: 'linear-gradient(to bottom, #000 calc(100% - 36px), transparent)',
  display: 'flex',
  flexDirection: 'column',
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
  maxWidth: '880px',
  margin: '0 auto',
  display: 'flex',
  flexDirection: 'column',
  gap: '32px',
  containerType: 'inline-size',
  '@media': { [PHONE]: { gap: '24px' } },
});

const oneLine = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } as const;

const focusRing = {
  ':focus-visible': { outline: `2px solid ${vars.color.accent}`, outlineOffset: '-2px' },
} as const;

// ---------- sections ----------

export const section = style({ display: 'flex', flexDirection: 'column', gap: '8px' });

export const sectionHeader = style({
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '12px',
  minHeight: '28px',
});

export const sectionTitle = style({
  minWidth: 0,
  margin: 0,
  fontSize: fontSize.md,
  fontWeight: 600,
  lineHeight: lineHeight.md,
  color: vars.color.textPrimary,
});

export const link = style({
  flexShrink: 0,
  minHeight: '28px',
  margin: '0 -8px',
  padding: '0 8px',
  border: 'none',
  borderRadius: vars.radius.sm,
  background: 'none',
  color: vars.color.textMuted,
  font: 'inherit',
  fontSize: fontSize.sm,
  cursor: 'pointer',
  ':hover': { color: vars.color.textPrimary, backgroundColor: vars.color.bgHover },
  ...focusRing,
  '@media': { '(pointer: coarse)': { minHeight: '44px' } },
});

// ---------- rows ----------

/** Plain rows reach 8px past the headings, so their content lines up and the hover has room. */
export const rows = style({ margin: '0 -8px', padding: 0, listStyle: 'none' });

const rowBase = {
  width: '100%',
  display: 'flex',
  gap: '12px',
  minWidth: 0,
  padding: '8px',
  border: 'none',
  borderRadius: vars.radius.md,
  background: 'none',
  color: vars.color.textPrimary,
  font: 'inherit',
  textAlign: 'start',
  cursor: 'pointer',
  ':hover': { backgroundColor: vars.color.bgHover },
  ':active': { backgroundColor: vars.color.bgActive },
  ...focusRing,
} as const;

export const row = style({ ...rowBase, alignItems: 'center', minHeight: '56px' });

export const rowText = style({
  flex: 1,
  minWidth: 0,
  display: 'flex',
  flexDirection: 'column',
  gap: '2px',
});

export const rowTitle = style({
  ...oneLine,
  minWidth: 0,
  fontSize: fontSize.md,
  fontWeight: 500,
  lineHeight: 1.3,
});

export const rowTitleUnread = style([rowTitle, { fontWeight: 700 }]);

export const rowSub = style({
  ...oneLine,
  fontSize: fontSize.sm,
  lineHeight: 1.35,
  color: vars.color.textMuted,
});

export const time = style({
  flexShrink: 0,
  fontSize: fontSize.xs,
  fontVariantNumeric: 'tabular-nums',
  color: vars.color.textMuted,
});

export const voiceIcon = style({ marginInlineEnd: '6px', verticalAlign: '-2px' });

// ---------- waiting for you ----------

/** The one raised block on Home: these are the things that want an answer. */
export const waiting = style({
  padding: '12px 16px 8px',
  borderRadius: vars.radius.lg,
  border: `1px solid ${vars.color.border}`,
  backgroundColor: vars.color.bgPrimary,
});

export const waitingHeader = style([sectionHeader, { marginBottom: '4px' }]);

export const waitingRows = style([rows]);

export const inviteRow = style({
  display: 'flex',
  alignItems: 'center',
  gap: '4px',
  minWidth: 0,
  paddingInlineEnd: '8px',
  '@container': {
    // The buttons move under the name, in line with it, instead of squeezing it.
    '(max-width: 480px)': { flexDirection: 'column', alignItems: 'stretch', paddingBottom: '8px' },
  },
});

export const inviteActions = style({
  display: 'flex',
  gap: '8px',
  flexShrink: 0,
  '@container': {
    '(max-width: 480px)': { paddingInlineStart: '60px' },
  },
});

export const mentionRow = style({ ...rowBase, alignItems: 'flex-start' });

export const mentionHead = style({ display: 'flex', alignItems: 'baseline', gap: '12px' });

globalStyle(`${mentionHead} > ${rowTitle}`, { flex: 1 });

export const mentionRoom = style({ fontWeight: 400, color: vars.color.textMuted });

export const mentionBody = style({
  display: '-webkit-box',
  WebkitBoxOrient: 'vertical',
  WebkitLineClamp: 2,
  overflow: 'hidden',
  overflowWrap: 'anywhere',
  fontSize: fontSize.sm,
  lineHeight: lineHeight.sm,
});

// ---------- friends ----------

export const friends = style({
  display: 'grid',
  gridTemplateColumns: 'repeat(6, minmax(0, 1fr))',
  margin: '0 -8px',
  padding: 0,
  listStyle: 'none',
  '@container': {
    '(max-width: 520px)': { gridTemplateColumns: 'repeat(4, minmax(0, 1fr))' },
  },
});

/** Always a single row: a narrow pane shows fewer people, not more height. */
export const friend = style({
  minWidth: 0,
  '@container': {
    '(max-width: 520px)': { selectors: { '&:nth-child(n + 5)': { display: 'none' } } },
  },
});

export const friendTile = style({
  ...rowBase,
  flexDirection: 'column',
  alignItems: 'center',
  gap: '8px',
  padding: '8px 4px',
});

export const friendName = style({
  ...oneLine,
  maxWidth: '100%',
  fontSize: fontSize.sm,
  lineHeight: lineHeight.sm,
});

export const noFriends = style({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  justifyContent: 'space-between',
  gap: '12px',
});

export const noFriendsText = style({
  flex: '1 1 260px',
  margin: 0,
  fontSize: fontSize.sm,
  lineHeight: lineHeight.sm,
  color: vars.color.textMuted,
});

// ---------- jump back in ----------

export const recentGrid = style({
  display: 'grid',
  gridTemplateColumns: 'minmax(0, 1fr)',
  columnGap: '16px',
  margin: '0 -8px',
  padding: 0,
  listStyle: 'none',
  '@container': {
    '(min-width: 600px)': { gridTemplateColumns: 'repeat(2, minmax(0, 1fr))' },
  },
});

export const recentMeta = style({
  flexShrink: 0,
  display: 'flex',
  alignItems: 'center',
  gap: '8px',
});

export const unreadDot = style({
  width: '8px',
  height: '8px',
  borderRadius: '50%',
  backgroundColor: vars.color.accent,
});

export const badgeMention = style({
  minWidth: '20px',
  padding: '1px 6px',
  borderRadius: vars.radius.pill,
  fontSize: fontSize.xs,
  fontWeight: 600,
  lineHeight: 1.5,
  textAlign: 'center',
  color: '#fff',
  backgroundColor: vars.color.danger,
});

// ---------- setup and first steps ----------

export const actionItem = style({ position: 'relative' });

export const actionRow = style([row, { paddingInlineEnd: '12px' }]);

export const actionIcon = style({
  flexShrink: 0,
  display: 'flex',
  justifyContent: 'center',
  width: '40px',
  color: vars.color.textMuted,
});

export const actionIconWarning = style([actionIcon, { color: vars.color.warning }]);

export const actionDesc = style({
  fontSize: fontSize.sm,
  lineHeight: lineHeight.sm,
  color: vars.color.textMuted,
});

export const chevron = style({ flexShrink: 0, color: vars.color.textMuted });

export const dismiss = style({
  position: 'absolute',
  top: '50%',
  insetInlineEnd: '36px',
  transform: 'translateY(-50%)',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
  width: '28px',
  height: '28px',
  padding: 0,
  border: 'none',
  borderRadius: vars.radius.sm,
  background: 'none',
  color: vars.color.textMuted,
  cursor: 'pointer',
  ':hover': { backgroundColor: vars.color.bgActive, color: vars.color.textPrimary },
  ':focus-visible': { outline: `2px solid ${vars.color.accent}`, outlineOffset: '-2px' },
});

/** Room for the dismiss button beside the text it would otherwise cover. */
globalStyle(`${actionItem}:has(${dismiss}) ${rowText}`, { paddingInlineEnd: '36px' });

export const startBar = style({ display: 'flex', flexWrap: 'wrap', gap: '8px' });

export const startButton = style({
  display: 'inline-flex',
  alignItems: 'center',
  gap: '8px',
  minHeight: '36px',
  padding: '6px 12px',
  border: `1px solid ${vars.color.border}`,
  borderRadius: vars.radius.md,
  background: 'none',
  color: vars.color.textPrimary,
  font: 'inherit',
  fontSize: fontSize.sm,
  textAlign: 'start',
  cursor: 'pointer',
  ':hover': { backgroundColor: vars.color.bgHover },
  ...focusRing,
  '@media': { '(pointer: coarse)': { minHeight: '44px' } },
});

globalStyle(`${startButton} > svg`, { flexShrink: 0, color: vars.color.textMuted });

// ---------- live now ----------

/** On a wide screen the Active now panel beside Home already shows these. */
export const liveOnlyNarrow = style({
  '@media': { '(width > 768px)': { display: 'none' } },
});

export const liveRow = style({
  display: 'flex',
  alignItems: 'center',
  gap: '12px',
  minHeight: '56px',
  padding: '8px',
});

export const avatarStack = style({ display: 'flex', flexShrink: 0 });

export const stackItem = style({
  display: 'flex',
  borderRadius: '50%',
  boxShadow: `0 0 0 2px ${vars.color.bgSecondary}`,
  selectors: { '& + &': { marginInlineStart: '-8px' } },
});

// ---------- keyboard tip ----------

export const hint = style({
  fontSize: fontSize.sm,
  lineHeight: 1.6,
  color: vars.color.textMuted,
  '@media': { [TOUCH]: { display: 'none' } },
});

export const kbd = style({
  display: 'inline-block',
  margin: '0 2px',
  padding: '1px 6px',
  fontFamily: 'inherit',
  fontSize: fontSize.xs,
  lineHeight: 1.5,
  borderRadius: vars.radius.sm,
  border: `1px solid ${vars.color.border}`,
  borderBottomWidth: '2px',
  backgroundColor: vars.color.bgTertiary,
  color: vars.color.textPrimary,
});
