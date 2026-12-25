import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAtomValue } from 'jotai';
import {
  developerModeAtom,
  groupImagesAtom,
  hideMembershipEventsAtom,
  hideProfileEventsAtom,
} from '@/app/store/atoms/settings';
import type {
  RoomTimeline,
  TimelineDisplay,
  TimelineEntry,
  TimelineKind,
  UnreadStart,
  MudrixClient,
} from '@mudrix/core';
import { useMembers, useRoomDetails, useTimeline as useCoreTimeline } from '@/app/data';
import { useIgnoredUsers } from '@/app/hooks/useIgnoredUsers';
import { useAutoKeyBackupRestore } from '@/app/hooks/useAutoKeyBackupRestore';
import { formatUserId } from '@/util/matrix';
import { formatDateLabel } from '@/util/format';
import { isPinnedEvent } from '@/app/features/timeline/message/pinning';
import {
  computeRoomPermissions,
  computeMessagePermissions,
  type RoomPermissions,
} from '@/app/features/timeline/message/permissions';
import {
  entryEventId,
  isEventEntry,
  personaAvatar,
  type EventEntry,
  rowEvents,
} from '@/app/features/timeline/message/entry';
import type { ItemRange } from '@/app/hooks/useVirtualPaginator';
import {
  isReceiptAnchorEntry,
  isSystemLine,
  isTimelineRenderedEntry,
  type TimelineHidePrefs,
} from '@/app/hooks/timelineFilter';
import {
  UNREADABLE_PAGES_BEFORE_PAUSE,
  isUnreadablePage,
} from '@/app/features/timeline/message/undecryptable';

export type { EventEntry };

const PAGINATION_LIMIT = 80;
/** Events per history request; the core keeps paging until a few new items show */
const PAGE_EVENTS = 30;
/** A reader who keeps scrolling gets pages that double up to this many */
const MAX_PAGE_EVENTS = 120;
/** A page wanted this soon after the last one means the reader is still scrolling */
const KEEPS_SCROLLING_MS = 1000;
const PAGINATION_TIMEOUT_MS = 25000;

const EMPTY_REDACTED = new Set<string>();
const EMPTY_EDITS = new Map<string, string>();
const EMPTY_GROUPS = new Set<string>();
// Opens at the first unread message, then switches to the live timeline
const MAIN_KIND: TimelineKind = { type: 'unread' };
const LIVE_KIND: TimelineKind = { type: 'main' };

export { isTimelineRenderedEntry, isReceiptAnchorEntry };

export interface TimelineItem {
  event: EventEntry;
  eventId: string;
  isOwn: boolean;
  senderId: string;
  senderName: string;
  senderAvatar: string | null;
  /** The account's own name, when the message shows a per-message profile's instead */
  personaAccountName: string | null;
  isGrouped: boolean;
  showDateSep: boolean;
  dateSepLabel: string;
  isSystemMessage: boolean;
  reactionVersion: number;
  isEdited: boolean;
  isRedacted: boolean;
  isPinned: boolean;
  canEdit: boolean;
  canRedact: boolean;
  canPin: boolean;
  canReact: boolean;
  canReply: boolean;
  isDecrypting: boolean;
  isUndecryptable: boolean;
  isSending: boolean;
  isFailed: boolean;
  sendError: string | null;
  optimisticBody: string | null;
  galleryEvents: EventEntry[] | null;
}

export function itemContainsEvent(item: TimelineItem, eventId: string): boolean {
  if (item.eventId === eventId) return true;
  return item.galleryEvents?.some((e) => entryEventId(e) === eventId) ?? false;
}

/** Whether `eventId` is this entry or one of the images the core grouped into it */
function entryHoldsEvent(entry: EventEntry, eventId: string): boolean {
  if (entryEventId(entry) === eventId) return true;
  return entry.group?.images.some((image) => (image.eventId ?? image.id) === eventId) ?? false;
}

export function indexOfEvent(items: TimelineItem[], eventId: string): number {
  return items.findIndex((item) => itemContainsEvent(item, eventId));
}

export type MemberLookup = (userId: string) => { name: string | null; avatarUrl: string | null };

export interface BuildContext {
  myId: string;
  roomPerms: RoomPermissions;
  pinnedIds: readonly string[];
  ignoredUsers: ReadonlySet<string>;
  lookupMember?: MemberLookup;
  /** Undecryptable events still waiting for their keys ("decrypting...") */
  decryptingIds?: ReadonlySet<string>;
  /** Off: every image is its own message, as other clients show them. Default on. */
  groupImages?: boolean;
  /** Which system lines the user hides. Default: joins and leaves shown, profile changes hidden. */
  hide?: TimelineHidePrefs;
}

const DEFAULT_HIDE: TimelineHidePrefs = { hideMembership: false, hideProfile: true };

export type BuildItemsSeed = { prevEvent?: EventEntry | null };

/** What the core is told to show, from the appearance settings */
export function timelineDisplay(
  groupImages: boolean,
  hide: TimelineHidePrefs = DEFAULT_HIDE
): TimelineDisplay {
  return {
    groupImages,
    showJoinLeave: !hide.hideMembership,
    showProfileChanges: !hide.hideProfile,
    showStateEvents: hide.showState === true,
  };
}

export function buildItems(
  entries: TimelineEntry[],
  ctx: BuildContext,
  t: (key: string) => string,
  locale: string,
  optimisticRedactedIds: ReadonlySet<string> = EMPTY_REDACTED,
  optimisticEditBodies: ReadonlyMap<string, string> = EMPTY_EDITS,
  seed: BuildItemsSeed = {}
): TimelineItem[] {
  const { myId, roomPerms, pinnedIds, ignoredUsers, lookupMember, decryptingIds } = ctx;
  const items: TimelineItem[] = [];
  const events = entries.filter(isEventEntry);

  const seedEvent = seed.prevEvent ?? null;
  let lastDate = seedEvent ? formatDateLabel(seedEvent.timestamp, t, locale) : '';
  const hide = ctx.hide ?? DEFAULT_HIDE;

  for (let i = 0; i < events.length; i++) {
    const event = events[i];
    if (!isTimelineRenderedEntry(event, hide)) continue;
    const isSystemMessage = isSystemLine(event);
    const isCallEvent = event.content.type === 'call';

    const sender = event.sender;
    if (sender !== myId && !isSystemMessage && !isCallEvent && ignoredUsers.has(sender)) continue;

    const eventId = entryEventId(event);

    const senderId = sender;
    const ts = event.timestamp;
    const dateLabel = formatDateLabel(ts, t, locale);
    const showDateSep = dateLabel !== lastDate;
    lastDate = dateLabel;

    const member = lookupMember?.(senderId);
    const accountName = event.senderName ?? member?.name ?? formatUserId(senderId);
    // A per-message profile (persona) shows its own name and avatar
    const persona = event.persona;
    const senderName = persona?.displayName ?? accountName;
    const senderAvatar = personaAvatar(persona, event.senderAvatar ?? member?.avatarUrl);

    // The core marks a message that continues the one above (same sender, a few minutes apart,
    // not a reply); the first row of the window has nothing above it to continue.
    const isGrouped = !!event.grouped && !showDateSep && (items.length > 0 || seedEvent !== null);

    const isOptimisticallyRedacted = optimisticRedactedIds.has(eventId);
    const optimisticBody = optimisticEditBodies.get(eventId) ?? null;

    // Images sent together, as the core grouped them; one deleted here and now leaves the grid.
    let galleryEvents: EventEntry[] | null = null;
    if (event.group) {
      const images = rowEvents(event).filter((e) => !optimisticRedactedIds.has(entryEventId(e)));
      if (images.length >= 2) galleryEvents = images;
    }

    items.push({
      event,
      eventId,
      isOwn: event.isOwn || senderId === myId,
      senderId,
      senderName,
      senderAvatar,
      personaAccountName: persona?.displayName ? accountName : null,
      isGrouped,
      showDateSep,
      dateSepLabel: dateLabel,
      isSystemMessage: isSystemMessage || isCallEvent,
      reactionVersion: (galleryEvents ?? [event]).reduce(
        (sum, e) => sum + e.reactions.reduce((n, r) => n + r.count, 0),
        0
      ),
      isEdited: event.edited || optimisticBody !== null,
      // A deleted first image leaves the rest of its grid showing
      isRedacted:
        event.content.type === 'redacted' || (isOptimisticallyRedacted && galleryEvents === null),
      isPinned: isPinnedEvent(pinnedIds, eventId),
      ...computeMessagePermissions(event, roomPerms),
      isDecrypting: event.content.type === 'unableToDecrypt' && !!decryptingIds?.has(eventId),
      isUndecryptable: event.content.type === 'unableToDecrypt' && !decryptingIds?.has(eventId),
      isSending: (galleryEvents ?? [event]).some((e) => e.sendState === 'sending'),
      isFailed: event.sendState === 'failed',
      sendError: event.sendState === 'failed' ? event.sendError : null,
      optimisticBody,
      galleryEvents,
    });
  }

  return items;
}

function galleryEventsEqual(a: TimelineItem, b: TimelineItem): boolean {
  const ga = a.galleryEvents;
  const gb = b.galleryEvents;
  if (!!ga !== !!gb) return false;
  if (!ga || !gb) return true;
  if (ga.length !== gb.length) return false;
  for (let i = 0; i < ga.length; i++) {
    if (ga[i] !== gb[i]) return false;
  }
  return true;
}

function itemsRenderEq(a: TimelineItem, b: TimelineItem): boolean {
  if (a.event !== b.event) return false;
  return (
    a.isRedacted === b.isRedacted &&
    a.reactionVersion === b.reactionVersion &&
    a.isEdited === b.isEdited &&
    a.isPinned === b.isPinned &&
    a.canEdit === b.canEdit &&
    a.canRedact === b.canRedact &&
    a.canPin === b.canPin &&
    a.canReact === b.canReact &&
    a.canReply === b.canReply &&
    a.senderName === b.senderName &&
    a.senderAvatar === b.senderAvatar &&
    a.personaAccountName === b.personaAccountName &&
    a.isGrouped === b.isGrouped &&
    a.showDateSep === b.showDateSep &&
    a.dateSepLabel === b.dateSepLabel &&
    (a.optimisticBody ?? null) === (b.optimisticBody ?? null) &&
    a.isSystemMessage === b.isSystemMessage &&
    galleryEventsEqual(a, b)
  );
}

export function mergePreservingIdentity(
  built: TimelineItem[],
  previous: TimelineItem[]
): TimelineItem[] {
  if (previous.length === 0) return built;
  const prevById = new Map<string, TimelineItem>();
  for (const item of previous) prevById.set(item.event.id, item);
  return built.map((item) => {
    const prev = prevById.get(item.event.id);
    return prev && itemsRenderEq(prev, item) ? prev : item;
  });
}

/** How long an undecryptable event shows as "decrypting..." while its keys may still arrive */
const DECRYPTING_MS = 5000;

/**
 * Undecryptable events seen for less than DECRYPTING_MS. The core retries decryption as keys
 * arrive, so they first show as "decrypting...".
 */
function useDecryptingIds(events: EventEntry[]): ReadonlySet<string> {
  const firstSeen = useRef(new Map<string, number>());
  const [now, setNow] = useState(() => Date.now());
  const ids = useMemo(() => {
    const seen = firstSeen.current;
    const current = Date.now();
    const result = new Set<string>();
    for (const event of events) {
      if (event.content.type !== 'unableToDecrypt') continue;
      const id = entryEventId(event);
      if (!seen.has(id)) seen.set(id, current);
      if (current - (seen.get(id) ?? current) < DECRYPTING_MS) result.add(id);
    }
    return result;
    // `now` re-evaluates the set when a window ends
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [events, now]);
  useEffect(() => {
    if (ids.size === 0) return undefined;
    const timer = window.setTimeout(() => setNow(Date.now()), DECRYPTING_MS);
    return () => window.clearTimeout(timer);
  }, [ids]);
  return ids;
}

export function useBuildContext(client: MudrixClient, roomId: string | null): BuildContext {
  const myId = client.userId() ?? '';
  const details = useRoomDetails(roomId);
  const { data: members } = useMembers(roomId);
  const ignored = useIgnoredUsers();
  const groupImages = useAtomValue(groupImagesAtom);
  const hideMembership = useAtomValue(hideMembershipEventsAtom);
  const hideProfile = useAtomValue(hideProfileEventsAtom);
  const showState = useAtomValue(developerModeAtom);
  const hide = useMemo(
    () => ({ hideMembership, hideProfile, showState }),
    [hideMembership, hideProfile, showState]
  );

  const ignoredUsers = useMemo(() => new Set(ignored), [ignored]);
  const roomPerms = useMemo(() => computeRoomPermissions(details), [details]);
  const pinnedIds = details?.pinnedEventIds;
  const lookupMember = useMemo<MemberLookup | undefined>(() => {
    if (!members) return undefined;
    const byId = new Map(members.map((m) => [m.userId, m]));
    return (userId) => {
      const member = byId.get(userId);
      return { name: member?.displayName ?? null, avatarUrl: member?.avatarUrl ?? null };
    };
  }, [members]);

  const context = useMemo(
    () => ({
      myId,
      roomPerms,
      pinnedIds: pinnedIds ?? [],
      ignoredUsers,
      lookupMember,
      groupImages,
      hide,
    }),
    [myId, roomPerms, pinnedIds, ignoredUsers, lookupMember, groupImages, hide]
  );
  return context;
}

function findUnread(
  entries: TimelineEntry[],
  myId: string
): { firstUnread: string | null; readUpTo: string | null } {
  const marker = entries.findIndex((e) => e.kind === 'readMarker');
  if (marker === -1) return { firstUnread: null, readUpTo: null };
  let readUpTo: string | null = null;
  for (let i = marker - 1; i >= 0; i--) {
    const entry = entries[i];
    if (isReceiptAnchorEntry(entry)) {
      readUpTo = entryEventId(entry);
      break;
    }
  }
  for (let i = marker + 1; i < entries.length; i++) {
    const entry = entries[i];
    if (!isReceiptAnchorEntry(entry)) continue;
    if (entry.sender === myId) continue;
    return { firstUnread: entryEventId(entry), readUpTo };
  }
  return { firstUnread: null, readUpTo };
}

interface PendingJump {
  roomId: string;
  eventId: string;
  onLoad: (absIndex: number, eventId: string) => void;
  timer: ReturnType<typeof setTimeout>;
}

function isCollapsedAway(event: EventEntry, expanded: ReadonlySet<string>): boolean {
  const group = event.memberGroup;
  return !!group && group !== event.id && !expanded.has(group);
}

function indexOfEventId(
  events: EventEntry[],
  eventId: string,
  collapsedHeads?: ReadonlyMap<string, string>
): number {
  const index = events.findIndex((e) => entryHoldsEvent(e, eventId));
  if (index !== -1 || !collapsedHeads) return index;
  return indexById(events, collapsedHeads.get(eventId));
}

interface WindowState {
  events: EventEntry[];
  range: ItemRange;
  epoch: number;
  /** Which timeline the events come from; a new one starts a fresh window */
  source: string;
}

function initialRange(length: number): ItemRange {
  return { start: Math.max(length - PAGINATION_LIMIT, 0), end: length };
}

function indexById(events: EventEntry[], id: string | undefined): number {
  if (id === undefined) return -1;
  return events.findIndex((e) => e.id === id);
}

function indexOfShown(events: EventEntry[], entry: EventEntry | undefined): number {
  if (!entry) return -1;
  const index = indexById(events, entry.id);
  return index === -1 && entry.memberGroup ? indexById(events, entry.memberGroup) : index;
}

function adjustWindow(
  prev: WindowState,
  events: EventEntry[],
  atBottom: boolean,
  source: string
): WindowState {
  if (events.length === 0) {
    return { events, range: { start: 0, end: 0 }, epoch: prev.epoch, source };
  }
  if (prev.events.length === 0 || prev.range.end <= prev.range.start || prev.source !== source) {
    return { events, range: initialRange(events.length), epoch: prev.epoch + 1, source };
  }
  const startIdx = indexOfShown(events, prev.events[prev.range.start]);
  const endIdx = indexOfShown(events, prev.events[prev.range.end - 1]);
  if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) {
    if (prev.range.end === prev.events.length) {
      return { events, range: initialRange(events.length), epoch: prev.epoch, source };
    }
    const start = Math.min(prev.range.start, events.length);
    const end = Math.min(Math.max(prev.range.end, start), events.length);
    return {
      events,
      range: end > start ? { start, end } : initialRange(events.length),
      epoch: prev.epoch,
      source,
    };
  }
  let start = startIdx;
  let end = endIdx + 1;
  const lastGroup = events[endIdx].memberGroup;
  while (lastGroup && end < events.length && events[end].memberGroup === lastGroup) end++;
  const wasAtEnd = prev.range.end === prev.events.length;
  if (wasAtEnd && atBottom && end < events.length) {
    const appended = events.length - end;
    end = events.length;
    start = Math.min(start + appended, end - 1);
  }
  return { events, range: { start, end }, epoch: prev.epoch, source };
}

export interface UseTimelineResult {
  timeline: RoomTimeline | null;
  entries: TimelineEntry[];
  items: TimelineItem[];
  events: EventEntry[];
  buildContext: BuildContext;
  range: ItemRange;
  eventsLength: number;
  liveTimelineLinked: boolean;
  /** Newer messages than those loaded may follow */
  canPaginateForward: boolean;
  /** Opened at an event (a reply, search result or date) rather than the room's own timeline */
  jumped: boolean;
  /** Index of the first unread message to open at, -1 while it is not loaded, null for the bottom */
  openAtIndex: number | null;
  canPaginateBack: boolean;
  rangeAtStart: boolean;
  rangeAtEnd: boolean;
  isPaginating: boolean;
  /** Scrollback stopped by itself because the older history is all messages this device cannot read. */
  backfillPaused: boolean;
  timelineResetEpoch: number;
  firstUnreadEventId: string | null;
  readUpToEventId: string | null;
  clearUnreadDivider: () => void;
  unreadStart: UnreadStart | null;
  setRange: (range: ItemRange) => void;
  /** `manual` loads a page even while scrollback is paused on unreadable history. */
  handlePaginate: (backwards: boolean, options?: { manual?: boolean }) => Promise<void>;
  getEventAtIndex: (index: number) => EventEntry | undefined;
  getEventIndex: (eventId: string) => number | undefined;
  loadEventTimeline: (
    eventId: string,
    onLoad: (absIndex: number, eventId: string) => void,
    onError: (err: Error | null) => void
  ) => Promise<void>;
  setInitialTimeline: () => void;
}

export interface UseTimelineOptions {
  kind?: TimelineKind;
  onScrollbackError?: (retry: () => void) => void;
  optimisticRedactedIds?: ReadonlySet<string>;
  optimisticEditBodies?: ReadonlyMap<string, string>;
  isAtBottom?: () => boolean;
  /** Whether the scroller sits at its very bottom, so newer messages should load */
  isAtScrollEnd?: () => boolean;
  expandedMemberGroups?: ReadonlySet<string>;
}

export function useTimeline(
  client: MudrixClient,
  roomId: string,
  options: UseTimelineOptions = {}
): UseTimelineResult {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const baseKind = options.kind ?? MAIN_KIND;
  const myId = client.userId() ?? '';
  const [focus, setFocus] = useState<{ roomId: string; eventId: string } | null>(null);
  const focusEventId = focus?.roomId === roomId ? focus.eventId : null;
  const focusKind = useMemo<TimelineKind | null>(
    () => (focusEventId ? { type: 'event', eventId: focusEventId } : null),
    [focusEventId]
  );
  // Leaving a jumped-to message goes to the newest messages, not back to the first unread one
  const [jumpedIn, setJumpedIn] = useState<string | null>(null);
  if (focusEventId && jumpedIn !== roomId) setJumpedIn(roomId);
  const kind = focusKind ?? (jumpedIn === roomId && !options.kind ? LIVE_KIND : baseKind);
  /** The message whose surroundings are loaded up to the newest one */
  const [newestLoadedFor, setNewestLoadedFor] = useState<string | null>(null);
  const focusRef = useRef(focusEventId);
  focusRef.current = focusEventId;

  const optimisticRedactedIds = options.optimisticRedactedIds ?? EMPTY_REDACTED;
  const optimisticEditBodies = options.optimisticEditBodies ?? EMPTY_EDITS;
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const baseContext = useBuildContext(client, roomId);
  const display = useMemo(
    () => timelineDisplay(baseContext.groupImages !== false, baseContext.hide),
    [baseContext.groupImages, baseContext.hide]
  );
  const core = useCoreTimeline(client, roomId, kind, true, display);
  const { entries, timeline } = core;
  const liveRef = useRef(core.live);
  liveRef.current = core.live;
  const events = useMemo(() => entries.filter(isEventEntry), [entries]);
  const expandedGroups = options.expandedMemberGroups ?? EMPTY_GROUPS;
  const shownEvents = useMemo(
    () =>
      events.some((e) => isCollapsedAway(e, expandedGroups))
        ? events.filter((e) => !isCollapsedAway(e, expandedGroups))
        : events,
    [events, expandedGroups]
  );
  const collapsedHeads = useMemo(() => {
    const heads = new Map<string, string>();
    for (const event of events) {
      if (event.memberGroup && isCollapsedAway(event, expandedGroups)) {
        heads.set(entryEventId(event), event.memberGroup);
        heads.set(event.id, event.memberGroup);
      }
    }
    return heads;
  }, [events, expandedGroups]);
  const collapsedHeadsRef = useRef(collapsedHeads);
  collapsedHeadsRef.current = collapsedHeads;
  const decryptingIds = useDecryptingIds(events);
  // A readable key backup can still hold the keys of history this device never received: fetch
  // them once, rather than waiting for someone to open a message's help and press restore.
  const hasUnreadable = events.some(
    (event) => event.content.type === 'unableToDecrypt' && !decryptingIds.has(entryEventId(event))
  );
  useAutoKeyBackupRestore(client, hasUnreadable);
  const buildContext = useMemo(
    () => ({ ...baseContext, decryptingIds }),
    [baseContext, decryptingIds]
  );
  const eventsLength = shownEvents.length;

  const [windowState, setWindowState] = useState<WindowState>({
    events: [],
    range: { start: 0, end: 0 },
    epoch: 0,
    source: '',
  });
  const source = `${JSON.stringify(kind)}|${core.live}`;
  let currentWindow = windowState;
  if (windowState.events !== shownEvents) {
    currentWindow = adjustWindow(
      windowState,
      shownEvents,
      optionsRef.current.isAtBottom?.() ?? false,
      source
    );
    setWindowState(currentWindow);
  }
  const { range } = currentWindow;
  const windowRef = useRef(currentWindow);
  windowRef.current = currentWindow;

  const [ownAtStart, setOwnAtStart] = useState(false);
  const [isPaginating, setIsPaginating] = useState(false);
  const fetchingRef = useRef(false);

  // Older history that is all unreadable would otherwise load page after page: folded rows never
  // fill the screen, so the top of the timeline stays in view. After two such pages scrollback
  // waits for a gesture, and starts by itself again once one of those messages can be read.
  const [backfillPaused, setBackfillPaused] = useState(false);
  const backfillPausedRef = useRef(false);
  const unreadablePagesRef = useRef(0);
  const frontIdRef = useRef<string | null>(null);
  const unreadableAtPauseRef = useRef(0);
  const atStart = core.atStart || ownAtStart;
  const atStartRef = useRef(atStart);
  atStartRef.current = atStart;

  const [unread, setUnread] = useState<{ firstUnread: string | null; readUpTo: string | null }>({
    firstUnread: null,
    readUpTo: null,
  });
  const [unreadStart, setUnreadStart] = useState<UnreadStart | null>(null);
  if (core.unreadStart && !unreadStart) setUnreadStart(core.unreadStart);
  const [dividerCleared, setDividerCleared] = useState(false);
  const checkedUnreadRef = useRef<string | null>(null);
  useEffect(() => {
    if (checkedUnreadRef.current === roomId || (!focusEventId && !timeline)) return;
    checkedUnreadRef.current = roomId;
    if (!focusEventId || options.kind) return;
    // Opened at a message before the first unread one was known
    void client
      .timelineOf(roomId, MAIN_KIND)
      .then((opened) => opened.unreadStart())
      .then((start) => {
        if (start && checkedUnreadRef.current === roomId) setUnreadStart(start);
      })
      .catch(() => undefined);
  }, [client, roomId, focusEventId, timeline, options.kind]);
  const unreadLatchRef = useRef(false);
  const unreadOldestRef = useRef<string | null>(null);

  // Reset state on room change so old data is never visible.
  const kindKey = JSON.stringify(kind);
  const baseKindKey = JSON.stringify(baseKind);
  useEffect(() => {
    setOwnAtStart(false);
    setIsPaginating(false);
    fetchingRef.current = false;
    backfillPausedRef.current = false;
    unreadablePagesRef.current = 0;
    frontIdRef.current = null;
    setBackfillPaused(false);
  }, [roomId, kindKey]);
  useEffect(() => {
    const front = events[0]?.id ?? null;
    const prevFront = frontIdRef.current;
    frontIdRef.current = front;
    const isUnreadable = (e: EventEntry) => e.content.type === 'unableToDecrypt';
    const unreadable = events.filter(isUnreadable).length;
    if (backfillPausedRef.current && unreadable < unreadableAtPauseRef.current) {
      backfillPausedRef.current = false;
      unreadablePagesRef.current = 0;
      setBackfillPaused(false);
      return;
    }
    if (!prevFront || !front || prevFront === front) return;
    const at = events.findIndex((e) => e.id === prevFront);
    if (at <= 0) return;
    const page = events.slice(0, at);
    if (isUnreadablePage(page.length, page.filter(isUnreadable).length)) {
      unreadablePagesRef.current += 1;
      if (unreadablePagesRef.current >= UNREADABLE_PAGES_BEFORE_PAUSE) {
        backfillPausedRef.current = true;
        unreadableAtPauseRef.current = unreadable;
        setBackfillPaused(true);
      }
    } else {
      unreadablePagesRef.current = 0;
      backfillPausedRef.current = false;
      setBackfillPaused(false);
    }
  }, [events]);
  useEffect(() => {
    setFocus((prev) => (prev?.roomId === roomId ? prev : null));
    unreadLatchRef.current = false;
    unreadOldestRef.current = null;
    setUnread({ firstUnread: null, readUpTo: null });
    checkedUnreadRef.current = null;
    setUnreadStart(null);
    setDividerCleared(false);
    setJumpedIn(null);
    setNewestLoadedFor(null);
  }, [roomId, baseKindKey]);

  // Until the read marker turns up, look again whenever older messages were loaded
  if (!unreadLatchRef.current && events.length > 0 && unreadOldestRef.current !== events[0].id) {
    unreadOldestRef.current = events[0].id;
    const found = findUnread(entries, myId);
    if (found.readUpTo !== null || entries.some((e) => e.kind === 'readMarker')) {
      unreadLatchRef.current = true;
    }
    if (found.firstUnread !== unread.firstUnread || found.readUpTo !== unread.readUpTo) {
      setUnread(found);
    }
  }

  const clearUnreadDivider = useCallback(() => {
    unreadLatchRef.current = true;
    setDividerCleared(true);
  }, []);

  const prevItemsRef = useRef<TimelineItem[]>([]);
  const prevRoomRef = useRef(roomId);
  if (prevRoomRef.current !== roomId) {
    prevRoomRef.current = roomId;
    prevItemsRef.current = [];
  }
  const items = useMemo(() => {
    const start = Math.max(0, Math.min(range.start, eventsLength));
    const end = Math.max(start, Math.min(range.end, eventsLength));
    if (start >= end && eventsLength > 0) return prevItemsRef.current;
    const slice = shownEvents.slice(start, end);
    const prevEvent = start > 0 ? (shownEvents[start - 1] ?? null) : null;
    let built: TimelineItem[];
    try {
      built = buildItems(
        slice,
        buildContext,
        t,
        locale,
        optimisticRedactedIds,
        optimisticEditBodies,
        { prevEvent }
      );
    } catch (err) {
      console.error('[useTimeline] buildItems failed, keeping last render', err);
      return prevItemsRef.current;
    }
    const merged = mergePreservingIdentity(built, prevItemsRef.current);
    prevItemsRef.current = merged;
    return merged;
  }, [
    range.start,
    range.end,
    shownEvents,
    eventsLength,
    buildContext,
    t,
    locale,
    optimisticRedactedIds,
    optimisticEditBodies,
  ]);

  const setRange = useCallback((next: ItemRange) => {
    setWindowState((prev) => ({ ...prev, range: next }));
  }, []);

  const setInitialTimeline = useCallback(() => {
    if (focusRef.current) {
      setFocus(null);
      return;
    }
    // Still around the read marker: the live timeline starts at the newest message
    if (!liveRef.current) {
      void timelineRef.current?.goLive();
      return;
    }
    setWindowState((prev) => ({
      ...prev,
      range: initialRange(prev.events.length),
      epoch: prev.epoch + 1,
    }));
  }, []);

  const timelineRef = useRef(timeline);
  timelineRef.current = timeline;

  const lastPageRef = useRef({ events: PAGE_EVENTS, at: -Infinity });
  const paginateOnce = useCallback(async (): Promise<boolean> => {
    const tl = timelineRef.current;
    if (!tl) return false;
    const last = lastPageRef.current;
    const events =
      performance.now() - last.at < KEEPS_SCROLLING_MS
        ? Math.min(last.events * 2, MAX_PAGE_EVENTS)
        : PAGE_EVENTS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const reachedStart = await Promise.race([
        tl.paginateBack(events),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('Scrollback request timed out')),
            PAGINATION_TIMEOUT_MS
          );
        }),
      ]);
      if (reachedStart) setOwnAtStart(true);
      lastPageRef.current = { events, at: performance.now() };
      return reachedStart;
    } finally {
      clearTimeout(timer);
    }
  }, []);

  const handlePaginate = useCallback(
    async (backwards: boolean, options?: { manual?: boolean }) => {
      if (!backwards) {
        // A timeline opened at an event, or around the read marker, has newer messages to
        // load; at the newest one it hands over to the live timeline again
        const tl = timelineRef.current;
        if (!tl || fetchingRef.current) return;
        const startedAt = focusRef.current;
        const atShownEnd = () =>
          windowRef.current.range.end === windowRef.current.events.length &&
          !!optionsRef.current.isAtScrollEnd?.();
        if (!focusRef.current && (liveRef.current || !atShownEnd())) return;
        fetchingRef.current = true;
        setIsPaginating(true);
        try {
          const atLive = await tl.paginateForward(PAGINATION_LIMIT);
          if (atLive && startedAt && focusRef.current === startedAt) {
            // Live again only once you are down there, or it would pull you away from the message
            if (atShownEnd()) setFocus(null);
            else setNewestLoadedFor(startedAt);
          }
        } catch {
          const { onScrollbackError } = optionsRef.current;
          if (onScrollbackError) onScrollbackError(() => void handlePaginate(backwards));
        } finally {
          fetchingRef.current = false;
          setIsPaginating(false);
        }
        return;
      }
      if (fetchingRef.current || atStartRef.current || !timelineRef.current) return;
      if (backfillPausedRef.current && !options?.manual) return;
      fetchingRef.current = true;
      setIsPaginating(true);
      const forRoom = roomId;
      try {
        await paginateOnce();
      } catch {
        if (forRoom !== prevRoomRef.current) return;
        const { onScrollbackError } = optionsRef.current;
        if (onScrollbackError) onScrollbackError(() => void handlePaginate(backwards));
      } finally {
        fetchingRef.current = false;
        setIsPaginating(false);
      }
    },
    [roomId, paginateOnce]
  );

  const getEventAtIndex = useCallback((index: number) => windowRef.current.events[index], []);
  const getEventIndex = useCallback((eventId: string) => {
    const index = indexOfEventId(windowRef.current.events, eventId, collapsedHeadsRef.current);
    return index === -1 ? undefined : index;
  }, []);

  const pendingJumpRef = useRef<PendingJump | null>(null);

  const finishJump = useCallback((jump: PendingJump) => {
    if (pendingJumpRef.current !== jump) return false;
    pendingJumpRef.current = null;
    clearTimeout(jump.timer);
    return true;
  }, []);

  useEffect(() => {
    const jump = pendingJumpRef.current;
    if (!jump || jump.roomId !== roomId || focusEventId !== jump.eventId) return;
    const index = indexOfEventId(shownEvents, jump.eventId, collapsedHeads);
    if (index === -1) return;
    finishJump(jump);
    setWindowState((prev) =>
      prev.events === shownEvents
        ? {
            ...prev,
            range: {
              start: Math.max(index - PAGINATION_LIMIT, 0),
              end: Math.min(index + PAGINATION_LIMIT, shownEvents.length),
            },
          }
        : prev
    );
    jump.onLoad(index, jump.eventId);
  }, [shownEvents, collapsedHeads, roomId, focusEventId, finishJump]);

  useEffect(
    () => () => {
      const jump = pendingJumpRef.current;
      if (jump) finishJump(jump);
    },
    [roomId, finishJump]
  );

  const loadEventTimeline = useCallback(
    async (
      eventId: string,
      onLoad: (absIndex: number, eventId: string) => void,
      onError: (err: Error | null) => void
    ) => {
      const index = getEventIndex(eventId);
      if (index !== undefined) {
        onLoad(index, eventId);
        return;
      }
      const previous = pendingJumpRef.current;
      if (previous) finishJump(previous);
      try {
        await client.eventSource(roomId, eventId);
      } catch (err) {
        onError(err instanceof Error ? err : null);
        return;
      }
      if (roomId !== prevRoomRef.current) return;
      const jump: PendingJump = {
        roomId,
        eventId,
        onLoad,
        timer: setTimeout(() => {
          if (!finishJump(jump)) return;
          setFocus(null);
          onError(null);
        }, PAGINATION_TIMEOUT_MS),
      };
      pendingJumpRef.current = jump;
      setFocus({ roomId, eventId });
    },
    [client, roomId, getEventIndex, finishJump]
  );

  return {
    timeline,
    entries,
    items,
    events,
    buildContext,
    range,
    eventsLength,
    liveTimelineLinked: focusEventId === null && core.live,
    canPaginateForward: focusEventId === null ? !core.live : newestLoadedFor !== focusEventId,
    jumped: focusEventId !== null,
    openAtIndex:
      core.openAt === null
        ? null
        : indexById(currentWindow.events, collapsedHeads.get(core.openAt) ?? core.openAt),
    canPaginateBack: !atStart,
    rangeAtStart: range.start === 0,
    rangeAtEnd: range.end === eventsLength,
    isPaginating: isPaginating || core.loading,
    backfillPaused,
    timelineResetEpoch: currentWindow.epoch,
    firstUnreadEventId: dividerCleared ? null : (unreadStart?.eventId ?? unread.firstUnread),
    unreadStart,
    readUpToEventId: unread.readUpTo,
    clearUnreadDivider,
    setRange,
    handlePaginate,
    getEventAtIndex,
    getEventIndex,
    loadEventTimeline,
    setInitialTimeline,
  };
}
