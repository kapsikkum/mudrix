import { memo, useCallback, useMemo, useState, useRef, useEffect } from 'react';
import { atom, useAtom, useAtomValue, useSetAtom } from 'jotai';
import { useTranslation } from 'react-i18next';
import type { RoomTimeline, MudrixClient as MatrixClient } from '@mudrix/core';
import { SmileyIcon, WarningIcon, ChatDotsIcon, CheckIcon, CodeIcon } from '@phosphor-icons/react';
import { Tooltip } from '@/app/components/Tooltip';
import { Avatar } from '@/app/components/Avatar';
import { MediaLightbox } from '@/app/components/MediaLightbox/MediaLightbox';
import { useIsHovered, type MessageHover } from '../useMessageHover';
import { MessageActionToolbar } from './MessageActionToolbar';
import { ViewSourceModal } from './ViewSourceModal';
import { EditHistoryModal } from './EditHistoryModal';
import { EventShield } from './EventShield';
import { formatTime } from '@/util/format';
import { formatUserId } from '@/util/matrix';
import { AuthMediaImg } from '@/app/components/AuthMediaImg';
import { useContextMenu, isMenuOpenKey, syntheticMouseEvent } from '@/app/hooks/useContextMenu';
import { useToast } from '@/app/hooks/useToast';
import { useConfirm } from '@/app/hooks/useConfirm';
import { getErrorMessage } from '@/util/error';
import type { ReceiptUser } from '@/app/hooks/useRoomReceipts';
import { prefetchThreadOnHover } from '@/app/features/timeline/prefetchThread';
import { useThreadUnreads } from '@/app/hooks/useHasUnreadThreads';
import { CallHistoryDisplay } from './callEvents';
import { SystemMessageDisplay } from './systemMessages';
import {
  buildReactionMap,
  buildGalleryReactionMap,
  useReactionHandler,
  useGalleryReactionHandler,
  getReactionSenders,
} from './reactions';
import { useImagePacksContext } from '@/app/hooks/useImagePacks';
import { emojiToShortcode } from '@/app/features/timeline/emojiData';
import { togglePin } from './pinning';
import { addReminder, formatReminderTime } from '@/util/reminders';
import { savedEventIdsAtom, toggleSavedMessage } from '@/util/savedMessages';
import { clickedLinkHref, openMessageContextMenu } from './contextMenu';
import { copyMediaImage, saveMedia } from './mediaActions';
import { useSwipeToReply } from '@/app/hooks/useTouchGestures';
import { useMediaQuery } from '@/app/hooks/useMediaQuery';
import { TOUCH_FIRST_QUERY } from '@/theme/uiDensity';
import type { ImagePackImage } from '@/app/hooks/useImagePacks';
import { MessageContent } from './content';
import { MessageGallery } from './GalleryGrid';
import { useRoomMediaViewer } from './RoomMediaViewer';
import { mediaKeysOf } from './roomMedia';
import { useDecryptedMedia } from './encryption';
import { getMediaInfoSpoiler } from './spoiler';
import type { MediaCover } from './MediaSpoiler';
import { markdownToHtml, plainTextToHtml } from '@/util/markdownToHtml';
import { emojiPickerAtom } from '@/app/store/atoms/ui';
import { contextMenuAtom } from '@/app/features/contextMenu/contextMenuAtom';
import {
  entryBody,
  entryEventId,
  entryHtml,
  entryMedia,
  personaAvatar,
  personaColorId,
  useTimelineEntry,
  type EventEntry as MatrixEvent,
} from './entry';
import { useMediaCoveredByPreference } from './privacy';
import { useLoadedMembers } from './members';

function findMxcShortcode(packs: Map<string, ImagePackImage>, mxcUrl: string): string | null {
  for (const [shortcode, img] of packs) {
    if (img.url === mxcUrl) return shortcode;
  }
  return null;
}

const MAX_REACTOR_NAMES = 6;

/** The one-tap reactions at the top of a message's touch sheet. */
const QUICK_REACTION_KEYS = ['👍', '❤️', '😂', '😮', '😢', '🎉'];

const MAX_HIDDEN_MEDIA_EVENTS = 500;

function wrapShortcode(value: string | null | undefined): string | null {
  if (!value) return null;
  return value.startsWith(':') ? value : `:${value}:`;
}

function formatReactors(names: string[]): string {
  if (names.length === 0) return '';
  if (names.length === 1) return names[0];
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  if (names.length <= MAX_REACTOR_NAMES) {
    return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  }
  const shown = names.slice(0, MAX_REACTOR_NAMES - 1).join(', ');
  const others = names.length - (MAX_REACTOR_NAMES - 1);
  return `${shown} and ${others} others`;
}

import {
  buildReplyContent,
  getMediaCaption,
  isCaptionEditable,
  isEditableEvent,
  type ReplyContent,
} from './textContent';
import { ReceiptAvatar } from './receiptAvatar';
import { ReadReceiptsPopover, useReadReceiptsPopover } from './readReceiptsPopover';
import { ReactorsSheet } from './ReactorsSheet';
import { ReactionDetails } from './ReactionDetails';
import * as reactionDetailsCss from './ReactionDetails.css';
import {
  editMessageAtom,
  toggleUserProfileAtom,
  composerDraftKey,
  mentionInsertAtom,
  developerModeAtom,
  hiddenMediaAtom,
  forwardMessageAtom,
  alwaysShowTimeAtom,
  type MessageLayout,
} from '@/app/store/atoms';
import { PollCreatorModal } from '@/app/features/timeline/composer/PollCreatorModal';
import { EditMessageComposer } from './EditMessageComposer';
import { ReplyMediaThumb, isReplyMediaEvent } from './ReplyMediaThumb';
import { extractPollData } from './PollViewer';
import * as css from '../Timeline.css';
import { useExtendedProfile } from '@/app/hooks/useExtendedProfile';
import { useUsernameColor } from '@/app/hooks/useUsernameColor';
import { useRoomRolesContext } from '@/app/features/space/RoomRolesContext';
import { builtinKeyOf, roleColorOf } from '@/app/features/space/spaceRoles';
import { ArrowBendUpLeftIcon, ArrowBendUpRightIcon } from '@/app/components/icons/directional';
import { roleLabel, roleOf, tagColorOf } from '@/app/features/room/roles';
import { RoleIcon } from '@/app/features/room/RoleBits';

const FLOATING_OVERLAY_SELECTOR =
  '[data-emoji-picker], [data-popover], [role="menu"], [role="listbox"], [role="dialog"]';

function isFloatingOverlayTarget(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest(FLOATING_OVERLAY_SELECTOR) !== null;
}

export interface MessageProps {
  event: MatrixEvent;
  roomId: string;
  timeline: RoomTimeline | null;
  isOwn: boolean;
  senderId: string;
  senderName: string;
  senderAvatar: string | null;
  /** The account's own name, when the message was sent with a persona */
  personaAccountName?: string | null;
  isGrouped: boolean;
  /** Your latest sent message: the bubble layout marks it Sent until someone has read it. */
  isLastOwn?: boolean;
  variant: MessageLayout;
  isSystemMessage: boolean;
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
  isSending?: boolean;
  isFailed?: boolean;
  sendError?: string | null;
  optimisticBody?: string | null;
  galleryEvents?: MatrixEvent[] | null;
  client: MatrixClient;
  searchQuery?: string;
  receiptUsers?: ReceiptUser[];
  reactionVersion?: number;
  isFlashing?: boolean;
  onReply: (event: MatrixEvent) => void;
  onEdit: (event: MatrixEvent) => void;
  onDelete: (event: MatrixEvent) => void;
  onReport: (event: MatrixEvent) => void;
  onReact: (event: MatrixEvent, anchor?: HTMLElement) => void;
  onThreadClick?: (event: MatrixEvent) => void;
  onResend?: (event: MatrixEvent) => void;
  onCancel?: (event: MatrixEvent) => void;
  onJumpToEvent?: (eventId: string) => void;
  threadId?: string;
  hideReplyQuote?: boolean;
  hideThreadBadge?: boolean;
  hover: MessageHover;
}

export const Message = memo(function Message({
  event,
  roomId,
  timeline,
  isOwn,
  senderId,
  senderName,
  senderAvatar,
  personaAccountName = null,
  isGrouped,
  isLastOwn = false,
  variant,
  isSystemMessage,
  isEdited,
  isRedacted,
  isPinned,
  canEdit,
  canRedact,
  canPin,
  canReact,
  canReply,
  isDecrypting,
  isUndecryptable,
  isSending = false,
  isFailed = false,
  optimisticBody = null,
  galleryEvents = null,
  client,
  searchQuery = '',
  receiptUsers = [],
  isFlashing = false,
  onReply,
  onEdit,
  onDelete,
  onReport,
  onReact,
  onResend,
  onCancel,
  onJumpToEvent,
  onThreadClick,
  threadId,
  hideReplyQuote = false,
  hideThreadBadge = false,
  hover,
}: MessageProps) {
  const { t, i18n } = useTranslation();
  const msgRowRef = useRef<HTMLDivElement>(null);
  const swipeContentRef = useRef<HTMLDivElement>(null);
  const swipeIconRef = useRef<HTMLSpanElement>(null);
  const toast = useToast();
  const emojiPicker = useAtomValue(emojiPickerAtom);
  const contextMenu = useAtomValue(contextMenuAtom);
  const alwaysShowTime = useAtomValue(alwaysShowTimeAtom);
  const pickerOpenForThisRow =
    emojiPicker?.anchor != null && msgRowRef.current?.contains(emojiPicker.anchor) === true;
  const menuOpenForThisRow =
    contextMenu?.opener != null && msgRowRef.current?.contains(contextMenu.opener) === true;
  const eventKey = entryEventId(event);
  const isHovered = useIsHovered(hover, eventKey);
  const showActions = isHovered || pickerOpenForThisRow || menuOpenForThisRow;
  const [lightboxItem, setLightboxItem] = useState<{
    src: string;
    type: 'image' | 'video';
    initialTime?: number;
    loadingFull?: boolean;
  } | null>(null);
  const [viewSourceEvent, setViewSourceEvent] = useState<MatrixEvent | null>(null);
  const [editHistoryId, setEditHistoryId] = useState<string | null>(null);
  const [devModeEnabled] = useAtom(developerModeAtom);
  const threadUnreads = useThreadUnreads(event.thread ? roomId : null);
  const { openContextMenu } = useContextMenu();
  const toggleProfile = useSetAtom(toggleUserProfileAtom);
  const setMentionInsert = useSetAtom(mentionInsertAtom);
  const confirmDialog = useConfirm();
  const receipts = useReadReceiptsPopover();
  const members = useLoadedMembers(roomId);

  const { data: senderProfile } = useExtendedProfile(client, isGrouped ? null : senderId);
  const colorFor = useUsernameColor();
  const { roles: roomRoles, settings: roomSettings, roleTags } = useRoomRolesContext();
  // A role's colour (a Modern space) replaces the name colour everyone gets by default, and so
  // does the colour the room's role tags give a power level.
  const senderColor =
    (senderId
      ? roleColorOf(
          roomRoles,
          senderId,
          builtinKeyOf(roomSettings, senderId, members.get(senderId)?.powerLevel ?? 0)
        )
      : undefined) ??
    tagColorOf(roleTags, senderId) ??
    // A persona gets a name colour of its own; the account's accent is the account's
    (event.persona?.displayName
      ? colorFor(personaColorId(event.persona, senderId))
      : colorFor(senderId, senderProfile?.accent));
  const senderTagRole = roleTags?.hasEvent && senderId ? roleOf(roleTags, senderId) : undefined;
  const senderRoleIcon = senderTagRole?.icon ? (
    <RoleIcon icon={senderTagRole.icon} label={roleLabel(senderTagRole, t)} />
  ) : null;
  const senderNameStyle = useMemo(
    () => (senderColor ? { color: senderColor } : undefined),
    [senderColor]
  );

  const handleOpenProfile = useCallback(
    (e: React.MouseEvent) => {
      e.stopPropagation();
      if (e.shiftKey) {
        // A mention names the account, not the persona it sent this with
        const name = personaAccountName ?? senderName;
        setMentionInsert({
          composerKey: composerDraftKey(roomId, threadId),
          text: `@${name} `,
          displayName: name,
          userId: senderId,
        });
        return;
      }
      const rect = e.currentTarget.getBoundingClientRect();
      toggleProfile({
        userId: senderId,
        roomId,
        anchorRect: { top: rect.top, left: rect.left, width: rect.width, height: rect.height },
        triggerElement: e.currentTarget as HTMLElement,
      });
    },
    [senderId, roomId, threadId, senderName, personaAccountName, setMentionInsert, toggleProfile]
  );

  const personaVia = personaAccountName ? (
    <button
      type="button"
      className={css.msgPersonaVia}
      onClick={handleOpenProfile}
      title={t('timeline.personaViaLabel', { user: senderId })}
    >
      {t('timeline.personaVia', { name: personaAccountName })}
    </button>
  ) : null;

  const handleMouseEnter = useCallback(() => {
    hover.set(eventKey);
  }, [hover, eventKey]);
  const handleMouseLeave = useCallback(() => {
    hover.set(null);
  }, [hover]);

  const handleRowFocus = useCallback(() => {
    hover.set(eventKey);
  }, [hover, eventKey]);

  const handleRowBlur = useCallback(
    (e: React.FocusEvent) => {
      const next = e.relatedTarget as Node | null;
      if (next && e.currentTarget.contains(next)) return;
      if (isFloatingOverlayTarget(next)) return;
      hover.set(null);
    },
    [hover]
  );

  const handleRowKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    if (isMenuOpenKey(e)) {
      e.preventDefault();
      e.stopPropagation();
      handleContextMenu(syntheticMouseEvent(0, 0, e.currentTarget));
    }
  };

  const contentType = event.content.type;
  const media = entryMedia(event);
  const hasCodeBlock = (entryHtml(event) ?? '').includes('<pre');
  const ts = event.timestamp;
  const myId = client.userId() ?? '';
  const isPollEvent = contentType === 'poll';
  const poll = event.content.type === 'poll' ? event.content.poll : null;
  const isCaptionEvent = isCaptionEditable(event);
  const canEditMessageType =
    (isEditableEvent(event) && !(isCaptionEvent && (galleryEvents?.length ?? 0) >= 2)) ||
    isPollEvent;

  const pollData = useMemo(() => {
    if (!isPollEvent) return null;
    const data = extractPollData(event);
    return {
      question: data.questionText,
      answers: data.answers.map((a) => ({ id: a.id, text: a.label })),
      kind: (poll?.undisclosed ? 'undisclosed' : 'disclosed') as 'disclosed' | 'undisclosed',
    };
  }, [event, isPollEvent, poll]);

  const canEndPoll = isPollEvent && isOwn && !!poll && !poll.ended && !!event.eventId;

  const handleEndPoll = useCallback(
    async (ev: MatrixEvent) => {
      const eventId = ev.eventId;
      if (!eventId || !timeline) return;
      const question = extractPollData(ev).questionText;
      const ok = await confirmDialog({
        title: `${t('timeline.poll.end')}?`,
        confirmLabel: t('timeline.poll.end'),
        message: t('timeline.poll.endConfirmMessage', { question }),
        danger: true,
      });
      if (!ok) return;
      try {
        await timeline.endPoll(eventId);
      } catch (err) {
        toast.error(t('timeline.poll.endFailed', { error: getErrorMessage(err) }));
      }
    },
    [timeline, confirmDialog, toast, t]
  );

  // Decrypted media (encrypted attachments)
  const mediaSpoiler = getMediaInfoSpoiler(media);
  const messageGallery = event.content.type === 'gallery' ? event.content : null;
  const galleryKinds = new Set(messageGallery?.items.map((item) => item.kind));
  const isMediaType =
    contentType === 'image' ||
    contentType === 'video' ||
    galleryKinds.has('image') ||
    galleryKinds.has('video');
  const isGallery = galleryEvents != null && galleryEvents.length >= 2;
  const hasMedia = isMediaType || isGallery;

  // Bubble layout only: media fills the bubble, and a media-only bubble is the picture itself.
  const isBubble = variant === 'classic';
  const mediaCaption = messageGallery
    ? messageGallery.body.trim()
    : !isGallery && media
      ? getMediaCaption(media)
      : undefined;
  const bubbleMedia = isBubble && hasMedia;
  const bubbleMediaOnly =
    bubbleMedia &&
    (isGallery || (!mediaCaption && !galleryKinds.has('audio') && !galleryKinds.has('file')));
  const bubbleSticker = isBubble && contentType === 'sticker';

  const hiddenMedia = useAtomValue(hiddenMediaAtom);
  const setHiddenMedia = useSetAtom(hiddenMediaAtom);
  const setForwardMessage = useSetAtom(forwardMessageAtom);
  const [mediaRevealed, setMediaRevealed] = useState(false);

  // Hiding from the toolbar covers every event in the group, but a hidden image can
  // then be revealed one at a time from the grid.
  const mediaEventIds = useMemo(
    () => (isGallery ? (galleryEvents ?? []) : [event]).map((ev) => entryEventId(ev)),
    [isGallery, galleryEvents, event]
  );
  const isMediaHidden =
    mediaEventIds.length > 0 && mediaEventIds.every((id) => hiddenMedia[id] === true);
  const isCoveredByPreference = useMediaCoveredByPreference(hasMedia ? roomId : null);
  const galleryHiddenEventIds = useMemo(
    () => new Set(mediaEventIds.filter((id) => hiddenMedia[id] === true)),
    [mediaEventIds, hiddenMedia]
  );
  const galleryForceCovered = isCoveredByPreference && !mediaRevealed;

  const mediaCover: MediaCover | null =
    hasMedia && !mediaRevealed && (mediaSpoiler.isSpoiler || isCoveredByPreference || isMediaHidden)
      ? {
          label: mediaSpoiler.isSpoiler ? t('timeline.spoilerMedia') : t('timeline.showMedia'),
          reason: mediaSpoiler.isSpoiler ? mediaSpoiler.reason : undefined,
        }
      : null;
  const mediaEnabled = !hasMedia || mediaCover == null;

  const {
    mediaSrc,
    thumbnailSrc,
    failure: mediaFailure,
    retry: retryMedia,
    loadPlainMedia,
    videoLoad,
    requestFullRes,
    onMediaError,
  } = useDecryptedMedia(event, client, { enabled: mediaEnabled, targetRef: msgRowRef });

  const mediaViewer = useRoomMediaViewer();
  const handleRevealMedia = useCallback(() => {
    setMediaRevealed(true);
    mediaViewer?.markRevealed(mediaKeysOf(isGallery ? (galleryEvents ?? []) : [event]));
    setHiddenMedia((prev) => {
      if (!mediaEventIds.some((id) => prev[id] === true)) return prev;
      const next = { ...prev };
      for (const id of mediaEventIds) delete next[id];
      return next;
    });
  }, [mediaEventIds, setHiddenMedia, mediaViewer, isGallery, galleryEvents, event]);

  const handleRevealMediaEvent = useCallback(
    (eventId: string) => {
      setHiddenMedia((prev) => {
        if (prev[eventId] !== true) return prev;
        const next = { ...prev };
        delete next[eventId];
        return next;
      });
    },
    [setHiddenMedia]
  );

  const handleHideMedia = useCallback(() => {
    setMediaRevealed(false);
    setHiddenMedia((prev) => {
      if (mediaEventIds.length === 0) return prev;
      const next = { ...prev };
      for (const id of mediaEventIds) next[id] = true;
      const keys = Object.keys(next);
      for (const key of keys.slice(0, Math.max(0, keys.length - MAX_HIDDEN_MEDIA_EVENTS))) {
        delete next[key];
      }
      return next;
    });
  }, [mediaEventIds, setHiddenMedia]);

  const handleMediaClick = useCallback(
    (src: string, type: 'image' | 'video' = 'image', opts?: { currentTime?: number }) => {
      if (type === 'video') {
        setLightboxItem({ src, type, initialTime: opts?.currentTime ?? 0 });
        return;
      }
      setLightboxItem({ src, type, loadingFull: true });
      requestFullRes().then((full) => {
        setLightboxItem((prev) =>
          prev?.src === src ? { src: full ?? src, type, loadingFull: false } : prev
        );
      });
    },
    [requestFullRes]
  );

  const handleLightboxClose = useCallback(() => {
    setLightboxItem(null);
  }, []);

  // For galleries, reactions from every member image are merged into one deduped row.
  const reactionMap = useMemo(
    () =>
      isGallery && galleryEvents ? buildGalleryReactionMap(galleryEvents) : buildReactionMap(event),
    [isGallery, event, galleryEvents]
  );
  const singleReactionHandler = useReactionHandler(event, timeline);
  const galleryReactionHandler = useGalleryReactionHandler(galleryEvents ?? [], timeline);
  const handleReactionClick = isGallery ? galleryReactionHandler : singleReactionHandler;

  const imagePacks = useImagePacksContext();

  const [failedReactions, setFailedReactions] = useState<Set<string>>(new Set());
  const markFailed = useCallback((key: string) => {
    setFailedReactions((prev) => new Set(prev).add(key));
  }, []);

  const renderReactionKey = useCallback(
    (key: string) => {
      if (failedReactions.has(key)) return <>{key}</>;

      let imgUrl: string | null = null;

      const shortcode = key.replace(/^:/, '').replace(/:$/, '');
      const pack = imagePacks.get(shortcode);

      if (pack) {
        imgUrl = pack.url;
      } else if (key.startsWith('mxc://')) {
        for (const img of imagePacks.values()) {
          if (img.url === key) {
            imgUrl = key;
            break;
          }
        }
        if (!imgUrl) imgUrl = key;
      }

      if (imgUrl) {
        return (
          <AuthMediaImg
            client={client}
            mxcUrl={imgUrl}
            alt={key}
            className={css.reactionImg}
            onError={() => markFailed(key)}
          />
        );
      }
      return <>{key}</>;
    },
    [client, imagePacks, failedReactions, markFailed]
  );

  const threadSummary = event.thread;
  const threadBadge = useMemo(() => {
    if (hideThreadBadge || isRedacted || isUndecryptable) return null;
    if (!threadSummary || threadSummary.replies === 0) return null;
    const eventId = event.eventId;
    if (!eventId) return null;

    const count = threadSummary.replies;
    const threadUnread = threadUnreads.get(eventId);
    const hasNewReplies = !!threadUnread;
    const newReplyMention = !!threadUnread && threadUnread.mentions > 0;

    const lastEvent = threadSummary.latestSender !== null;
    let previewSenderId = '';
    let previewColorId = '';
    let previewSenderName = '';
    let previewSenderAvatar: string | null = null;
    let previewBody = '';
    if (lastEvent) {
      previewSenderId = threadSummary.latestSender ?? '';
      const member = previewSenderId ? members.get(previewSenderId) : undefined;
      const persona = threadSummary.latestPersona;
      previewColorId = personaColorId(persona, previewSenderId);
      previewSenderName =
        persona?.displayName ||
        member?.displayName ||
        threadSummary.latestSenderName ||
        formatUserId(previewSenderId) ||
        t('common.unknown');
      previewSenderAvatar = personaAvatar(persona, member?.avatarUrl);
      const firstLine = (threadSummary.latestSummary ?? '').split('\n')[0].trim();
      previewBody = threadSummary.latestRedacted
        ? t('timeline.messageDeleted')
        : firstLine ||
          (threadSummary.latestUndecryptable
            ? t('timeline.couldNotDecrypt')
            : t('common.newMessage'));
    }

    return {
      count,
      hasNewReplies,
      newReplyMention,
      lastEvent,
      previewSenderId,
      previewColorId,
      previewSenderName,
      previewSenderAvatar,
      previewBody,
    };
  }, [
    hideThreadBadge,
    isRedacted,
    isUndecryptable,
    threadSummary,
    event.eventId,
    members,
    threadUnreads,
    t,
  ]);

  const handleReactionDelegate = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      if (!canReact) return;
      const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-reaction-key]');
      if (!btn) return;
      const key = btn.dataset.reactionKey;
      if (!key) return;
      const reaction = reactionMap.get(key);
      if (reaction) handleReactionClick(reaction);
    },
    [canReact, reactionMap, handleReactionClick]
  );

  // Touch: a long press on a reaction chip lists who reacted instead of opening the message menu.
  const [reactors, setReactors] = useState<{ key: string; anchor: HTMLElement } | null>(null);
  const reactorsAnchorRef = useRef<HTMLElement | null>(null);
  reactorsAnchorRef.current = reactors?.anchor ?? null;
  const handleReactionContextMenu = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (!window.matchMedia('(pointer: coarse)').matches) return;
    const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-reaction-key]');
    if (!btn?.dataset.reactionKey) return;
    e.preventDefault();
    e.stopPropagation();
    setReactors({ key: btn.dataset.reactionKey, anchor: btn });
  }, []);

  // Pinning
  const handlePin = useCallback(() => {
    const eventId = event.eventId;
    if (!timeline || !eventId) return;
    togglePin(timeline, eventId, isPinned).catch((err) => {
      toast.error(t('timeline.pinFailed', { error: getErrorMessage(err) }));
    });
  }, [timeline, event.eventId, isPinned, toast, t]);

  // Saved messages
  const savedAtom = useMemo(
    () => atom((get) => get(savedEventIdsAtom).has(event.eventId ?? '')),
    [event.eventId]
  );
  const isSaved = useAtomValue(savedAtom);
  const handleSave = useCallback(() => {
    const eventId = event.eventId;
    if (!eventId) return;
    toggleSavedMessage(client, roomId, eventId)
      .then((saved) =>
        toast.success(t(saved ? 'timeline.messageSaved' : 'timeline.messageUnsaved'))
      )
      .catch((err) => toast.error(t('timeline.saveFailed', { error: getErrorMessage(err) })));
  }, [client, roomId, event.eventId, toast, t]);

  // Remind me
  const handleRemind = useCallback(
    (at: number) => {
      const eventId = event.eventId;
      if (!eventId) return;
      addReminder(client, roomId, eventId, at)
        .then(() =>
          toast.success(t('timeline.remind.set', { time: formatReminderTime(at, i18n.language) }))
        )
        .catch((err) => toast.error(t('timeline.remind.failed', { error: getErrorMessage(err) })));
    },
    [client, roomId, event.eventId, toast, t, i18n.language]
  );

  // Save or copy the message's file
  const canSaveMedia = media != null && !isGallery;
  const canCopyImage = canSaveMedia && (contentType === 'image' || contentType === 'sticker');

  const handleSaveMedia = useCallback(() => {
    if (!media) return;
    saveMedia(client, media)
      .then(({ name, path }) => {
        const reveal = window.desktopAPI?.revealFile;
        if (!path || !reveal) return;
        toast.success(t('timeline.mediaSaved', { name }), {
          actionLabel: t('timeline.showInFolder'),
          onClick: () => void reveal(path).catch(() => {}),
        });
      })
      .catch((err) => toast.error(t('timeline.saveMediaFailed', { error: getErrorMessage(err) })));
  }, [client, media, toast, t]);

  const handleCopyImage = useCallback(() => {
    if (!media) return;
    copyMediaImage(client, media)
      .then(() => toast.success(t('timeline.imageCopied')))
      .catch(() => toast.error(t('common.copyImageFailed')));
  }, [client, media, toast, t]);

  // View Source
  const handleViewSource = useCallback((ev: MatrixEvent) => {
    setViewSourceEvent(ev);
  }, []);

  const handleForward = useCallback(
    (ev: MatrixEvent) => {
      if (!ev.eventId) return;
      setForwardMessage({ open: true, roomId, eventId: ev.eventId, preview: entryBody(ev) });
    },
    [roomId, setForwardMessage]
  );

  const handleViewSourceClose = useCallback(() => {
    setViewSourceEvent(null);
  }, []);

  // Context menu
  const handleContextMenu = (e: React.MouseEvent) => {
    // In a gallery, the menu acts on the picture that was pressed rather than the whole group
    const tileId =
      isGallery && e.target instanceof Element
        ? e.target.closest('[data-gallery-event]')?.getAttribute('data-gallery-event')
        : null;
    const target = (tileId && galleryEvents?.find((ev) => entryEventId(ev) === tileId)) || event;
    openMessageContextMenu(e, target, {
      roomId,
      linkHref: clickedLinkHref(e.target, e.currentTarget),
      isOwn,
      canEdit: canEdit && canEditMessageType,
      canRedact,
      canPin,
      canReact,
      canReply,
      canEndPoll,
      canHideMedia: hasMedia && !isMediaHidden,
      isDecrypting,
      isUndecryptable,
      isRedacted,
      isPinned,
      isSaved,
      devModeEnabled,
      t,
      openContextMenu,
      quickReactions: canReact
        ? {
            keys: QUICK_REACTION_KEYS,
            active: QUICK_REACTION_KEYS.filter((k) => reactionMap.get(k)?.isOwn),
            onPick: (key) =>
              handleReactionClick(
                reactionMap.get(key) ?? { key, count: 0, isOwn: false, ownEventIds: [] }
              ),
          }
        : undefined,
      callbacks: {
        onReply,
        onThreadClick,
        onEdit,
        onDelete,
        onReport,
        onEndPoll: handleEndPoll,
        onReact: (ev, anchorEl) => onReact(ev, anchorEl),
        onPin: handlePin,
        onSave: handleSave,
        onRemind: handleRemind,
        onHideMedia: handleHideMedia,
        onViewSource: handleViewSource,
        onForward: isPollEvent ? undefined : handleForward,
        onSaveMedia: canSaveMedia ? handleSaveMedia : undefined,
        onCopyImage: canCopyImage ? handleCopyImage : undefined,
      },
    });
  };

  const handleToolbarContextMenu = (e: React.MouseEvent) => {
    const el = e.currentTarget instanceof HTMLElement ? e.currentTarget : null;
    if (!el) {
      handleContextMenu(e);
      return;
    }
    const rect = (el.parentElement ?? el).getBoundingClientRect();
    handleContextMenu(
      syntheticMouseEvent(0, 0, el, {
        x: rect.left,
        y: rect.top,
        width: rect.width,
        height: rect.height,
        placement: 'bottom-end',
      })
    );
  };

  // Reply quote
  const inReplyTo = !isRedacted && !isUndecryptable ? event.inReplyTo : null;
  const replyTarget = useTimelineEntry(inReplyTo?.eventId);
  const displayReply: ReplyContent | null = useMemo(() => {
    if (!inReplyTo) return null;
    if (replyTarget) return buildReplyContent(replyTarget);
    if (inReplyTo.state !== 'ready') return null;
    return buildReplyContent({
      kind: 'event',
      id: inReplyTo.eventId,
      itemKey: inReplyTo.eventId,
      eventId: inReplyTo.eventId,
      sender: inReplyTo.sender,
      senderName: inReplyTo.senderName,
      senderAvatar: null,
      persona: inReplyTo.persona,
      timestamp: 0,
      isOwn: inReplyTo.sender === myId,
      isEditable: false,
      content: inReplyTo.content,
      inReplyTo: null,
      threadRoot: null,
      thread: null,
      edited: false,
      forwarded: false,
      reactions: [],
      sendState: null,
      readBy: [],
      mentions: null,
      sendError: null,
      linkPreviews: null,
      customContent: null,
      shield: null,
    });
  }, [inReplyTo, replyTarget, myId]);

  const unavailableReplyId =
    inReplyTo?.state === 'unavailable' && !replyTarget ? inReplyTo.eventId : null;
  const requestedReplyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!unavailableReplyId || !timeline) return;
    if (requestedReplyRef.current === unavailableReplyId) return;
    requestedReplyRef.current = unavailableReplyId;
    timeline.loadReplyDetails(unavailableReplyId).catch(() => {});
  }, [unavailableReplyId, timeline]);

  const handleQuickReact = useCallback(
    (e: React.MouseEvent<HTMLButtonElement>) => {
      e.stopPropagation();
      onReact(event, e.currentTarget);
    },
    [event, onReact]
  );

  const handleThreadClick = useCallback(() => {
    onThreadClick?.(event);
  }, [event, onThreadClick]);

  // Inline editing
  const [editState, setEditState] = useAtom(editMessageAtom);
  const isEditing = editState?.eventId === eventKey;

  const cancelEdit = useCallback(() => {
    setEditState(null);
    hover.set(null);
  }, [setEditState, hover]);

  const editPollModal = isEditing && isPollEvent && (
    <PollCreatorModal
      open={true}
      onClose={cancelEdit}
      client={client}
      roomId={editState?.roomId ?? ''}
      threadId={editState?.threadId ?? null}
      editEventId={editState?.eventId}
      initialPoll={pollData ?? undefined}
    />
  );

  const touchFirst = useMediaQuery(TOUCH_FIRST_QUERY);
  const canSwipeReply =
    touchFirst &&
    canReply &&
    !isRedacted &&
    !isDecrypting &&
    !isUndecryptable &&
    !isFailed &&
    !isSending;
  useSwipeToReply(msgRowRef, swipeContentRef, swipeIconRef, () => onReply(event), canSwipeReply);

  if (event.content.type === 'call') {
    return <CallHistoryDisplay call={event.content.call} client={client} roomId={roomId} />;
  }

  if (isSystemMessage) {
    const display = (
      <SystemMessageDisplay event={event} senderName={senderName} client={client} roomId={roomId} />
    );
    if (!devModeEnabled || !event.eventId) return display;
    // Developer mode: right-click a system line to see the event behind it.
    return (
      <div
        onContextMenu={(e) =>
          openContextMenu(e, [
            {
              label: t('timeline.viewSource'),
              icon: <CodeIcon size={14} />,
              onClick: () => handleViewSource(event),
            },
          ])
        }
      >
        {display}
        <ViewSourceModal
          event={viewSourceEvent}
          roomId={roomId}
          client={client}
          onClose={handleViewSourceClose}
        />
      </div>
    );
  }

  const innerContent =
    galleryEvents != null && galleryEvents.length >= 2 ? (
      <MessageGallery
        events={galleryEvents}
        client={client}
        senderName={senderName}
        senderAvatar={senderAvatar}
        forceCovered={galleryForceCovered}
        hiddenEventIds={galleryHiddenEventIds}
        coverLabel={t('timeline.showMedia')}
        onRevealTile={handleRevealMediaEvent}
      />
    ) : (
      <MessageContent
        event={event}
        client={client}
        timeline={timeline}
        hideCaption={isEditing}
        mediaSrc={mediaSrc}
        thumbnailSrc={thumbnailSrc}
        mediaFailure={mediaFailure}
        onRetryMedia={retryMedia}
        isRedacted={isRedacted}
        isEventDecrypting={isDecrypting}
        isUndecryptable={isUndecryptable}
        searchQuery={searchQuery}
        myId={myId}
        senderName={senderName}
        loadPlainMedia={loadPlainMedia}
        onMediaClick={handleMediaClick}
        roomId={roomId}
        optimisticBody={optimisticBody}
        requestFullRes={requestFullRes}
        videoLoad={videoLoad}
        onMediaError={onMediaError}
        mediaCover={mediaCover}
        onRevealMedia={handleRevealMedia}
        onMentionClick={(userId, rect) =>
          toggleProfile({
            userId,
            roomId,
            anchorRect: { top: rect.top, left: rect.left, width: rect.width, height: rect.height },
          })
        }
      />
    );

  const messageContent =
    event.forwarded && !isRedacted ? (
      <div className={css.forwarded}>
        <div className={css.forwardedLabel}>
          <ArrowBendUpRightIcon size={14} />
          {t('timeline.forwardedLabel')}
        </div>
        {innerContent}
      </div>
    ) : (
      innerContent
    );

  const showEncryptedBanner = isDecrypting || isUndecryptable;
  const showFailedUI = isFailed && !isEdited && !isRedacted;
  const showShield =
    !!event.shield &&
    !isSystemMessage &&
    !isRedacted &&
    !isSending &&
    !isFailed &&
    !isUndecryptable &&
    !isDecrypting;
  const actionToolbar = showActions && !isRedacted && !showEncryptedBanner && !showFailedUI && (
    <MessageActionToolbar
      event={event}
      canEdit={canEdit && canEditMessageType}
      canPin={canPin}
      canReact={canReact}
      canReply={canReply}
      canEndPoll={canEndPoll}
      isPinned={isPinned}
      canHideMedia={hasMedia && !isMediaHidden}
      onHideMedia={handleHideMedia}
      onReply={onReply}
      onThreadClick={onThreadClick}
      onReact={onReact}
      onEdit={onEdit}
      onEndPoll={handleEndPoll}
      onPin={handlePin}
      onMore={handleToolbarContextMenu}
      beside={isBubble}
    />
  );

  const reactionsBar = !showEncryptedBanner &&
    !showFailedUI &&
    !isRedacted &&
    reactionMap.size > 0 && (
      <div
        className={[
          css.reactionsBar,
          isBubble ? css.reactionsBarBubble : null,
          isBubble && isOwn ? css.reactionsBarBubbleOwn : null,
        ]
          .filter(Boolean)
          .join(' ')}
        role="group"
        aria-label={t('timeline.reactions')}
        onClick={handleReactionDelegate}
        onContextMenu={handleReactionContextMenu}
      >
        {Array.from(reactionMap.values())
          .sort((a, b) => b.count - a.count)
          .map((r) => {
            const shortcode =
              wrapShortcode(r.shortcode) ??
              emojiToShortcode(r.key) ??
              wrapShortcode(
                r.key.startsWith('mxc://') ? findMxcShortcode(imagePacks, r.key) : null
              ) ??
              r.key;
            const senders = getReactionSenders(
              isGallery ? (galleryEvents ?? []) : [event],
              r.key,
              (userId) => members.get(userId)
            );
            return (
              <Tooltip
                key={r.key}
                interactive
                placement="top"
                className={reactionDetailsCss.tooltip}
                content={
                  <ReactionDetails
                    client={client}
                    emoji={
                      shortcode === r.key && !r.key.startsWith('mxc://')
                        ? null
                        : renderReactionKey(r.key)
                    }
                    shortcode={shortcode}
                    senders={senders}
                  />
                }
              >
                <button
                  type="button"
                  data-reaction-key={r.key}
                  data-own={r.isOwn}
                  className={r.isOwn ? css.reactionChipOwn : css.reactionChip}
                  aria-label={t('timeline.reactedWith', {
                    emoji: shortcode,
                    names: formatReactors(senders.map((s) => s.name)),
                    count: senders.length,
                  })}
                >
                  {renderReactionKey(r.key)}
                  <span className={css.reactionCount}>{r.count}</span>
                </button>
              </Tooltip>
            );
          })}
        {canReact && (
          <button
            type="button"
            className={css.reactionQuickAdd}
            onClick={handleQuickReact}
            aria-label={t('timeline.react')}
          >
            <SmileyIcon size={20} weight="fill" />
          </button>
        )}
        {reactors && (
          <ReactorsSheet
            anchorRef={reactorsAnchorRef}
            client={client}
            senders={getReactionSenders(
              isGallery ? (galleryEvents ?? []) : [event],
              reactors.key,
              (userId) => members.get(userId)
            )}
            emoji={renderReactionKey(reactors.key)}
            onClose={() => setReactors(null)}
          />
        )}
      </div>
    );

  const MAX_VISIBLE_WITH_OVERFLOW = 3;
  const MAX_VISIBLE_NO_OVERFLOW = 4;
  const hasMoreReaders = receiptUsers.length > MAX_VISIBLE_NO_OVERFLOW;
  const maxVisible = hasMoreReaders ? MAX_VISIBLE_WITH_OVERFLOW : MAX_VISIBLE_NO_OVERFLOW;
  const visibleReceipts = receiptUsers.slice(0, maxVisible);
  const overflowCount = receiptUsers.length - visibleReceipts.length;

  const readReceiptBar = (
    <div className={[css.readReceiptRow, hasCodeBlock ? css.readReceiptRowSpaced : null].join(' ')}>
      {[...visibleReceipts].reverse().map((u) => (
        <ReceiptAvatar key={u.userId} user={u} client={client} onClick={receipts.openFor} />
      ))}
      {overflowCount > 0 && (
        <button
          type="button"
          className={css.readReceiptOverflowBtn}
          aria-label={t('timeline.readReceiptsOverflow', { count: overflowCount })}
          aria-haspopup="listbox"
          onClick={(e) => receipts.openFor(e.currentTarget)}
        >
          +{overflowCount}
        </button>
      )}
    </div>
  );

  // Bubble layout: Signal/Telegram-style status under the bubble. Who has read up to a message shows
  // under it; your latest message that nobody has read yet says Sent.
  const bubbleStatus =
    variant === 'classic' &&
    (receiptUsers.length > 0 || (isOwn && isLastOwn && !isSending && !isFailed)) ? (
      <div className={[css.bubbleStatusRow, isOwn ? css.bubbleStatusRowOwn : null].join(' ')}>
        {receiptUsers.length > 0 ? (
          <>
            {readReceiptBar}
            {isOwn && <span>{t('timeline.seen', { defaultValue: 'Seen' })}</span>}
          </>
        ) : (
          <>
            <CheckIcon size={11} weight="bold" />
            <span>{t('timeline.sent', { defaultValue: 'Sent' })}</span>
          </>
        )}
      </div>
    ) : null;

  const failedUI = showFailedUI && (
    <div className={css.sendFailedRow}>
      <WarningIcon size={14} className={css.sendFailedIcon} />
      <span className={css.sendFailedText}>{t('timeline.sendFailedGeneric')}</span>
      <button type="button" className={css.sendRetryBtn} onClick={() => onResend?.(event)}>
        {t('common.retry')}
      </button>
      <button type="button" className={css.sendDiscardBtn} onClick={() => onCancel?.(event)}>
        {t('common.cancel')}
      </button>
    </div>
  );

  // The quoted message as it reads after the sender's name: text, a picture or a placeholder.
  const replyBody = displayReply ? (
    <>
      {displayReply.isUndecryptable ? (
        <span>{t('timeline.couldNotDecrypt')}</span>
      ) : displayReply.event && isReplyMediaEvent(displayReply.event) ? (
        <ReplyMediaThumb
          event={displayReply.event}
          client={client}
          roomId={roomId}
          body={displayReply.body.substring(0, 100)}
        />
      ) : displayReply.mxcUrl ? (
        <AuthMediaImg
          client={client}
          mxcUrl={displayReply.mxcUrl}
          width={24}
          height={24}
          alt={displayReply.body || ''}
          placeholder="none"
          className={css.replyImage}
        />
      ) : (
        <span
          className={css.replyText}
          dir="auto"
          dangerouslySetInnerHTML={{
            __html: displayReply.formattedBody
              ? markdownToHtml(displayReply.formattedBody, myId, true, false, true)
              : plainTextToHtml(displayReply.body.substring(0, 100), myId, true),
          }}
        />
      )}
      {!displayReply.isUndecryptable &&
      !(displayReply.event && isReplyMediaEvent(displayReply.event)) &&
      !displayReply.formattedBody &&
      displayReply.body.length > 100
        ? '...'
        : ''}
    </>
  ) : null;
  const replyPersona = displayReply?.event?.persona;
  const replyName = displayReply
    ? (replyPersona?.displayName ??
      members.get(displayReply.senderId)?.displayName ??
      displayReply.senderName ??
      formatUserId(displayReply.senderId))
    : '';
  // A role's colour also marks the names in reply quotes, as it does the sender's.
  const replySenderColor = displayReply
    ? (roleColorOf(
        roomRoles,
        displayReply.senderId,
        builtinKeyOf(
          roomSettings,
          displayReply.senderId,
          members.get(displayReply.senderId)?.powerLevel ?? 0
        )
      ) ??
      tagColorOf(roleTags, displayReply.senderId) ??
      colorFor(personaColorId(replyPersona, displayReply.senderId)))
    : undefined;
  const hasReplyLine =
    variant === 'modern' &&
    !hideReplyQuote &&
    !!inReplyTo &&
    (!!displayReply || inReplyTo.state === 'pending');

  const contentClass =
    variant === 'classic'
      ? isGrouped
        ? isOwn
          ? css.msgContentClassicGroupedOwn
          : css.msgContentClassicGrouped
        : isOwn
          ? css.msgContentClassicOwn
          : css.msgContentClassic
      : isGrouped
        ? css.msgContentGrouped
        : css.msgContent;

  const rowClass = [
    isGrouped ? css.msgRowGrouped : css.msgRow,
    showActions ? css.msgRowActive : null,
    isOwn ? css.msgRowOwn : null,
    isSending ? css.msgSending : null,
    isFailed ? css.msgFailed : null,
  ]
    .filter(Boolean)
    .join(' ');

  const bubbleExtraClass = [
    bubbleMedia ? css.bubbleMedia : null,
    bubbleMediaOnly ? css.bubbleMediaOnly : null,
    bubbleSticker ? css.bubbleSticker : null,
  ]
    .filter(Boolean)
    .join(' ');
  const bubbleContentClass = bubbleExtraClass
    ? `${contentClass} ${bubbleExtraClass}`
    : contentClass;

  const messageBubble = (
    <div className={isEditing ? contentClass : bubbleContentClass}>
      {isBubble ? (
        <>
          {messageContent}
          {/* A media-only bubble overlays its time (and any warning) on the picture. */}
          {!isEditing && bubbleMediaOnly && (
            <div
              className={[
                css.bubbleMediaOverlay,
                contentType === 'video' ? css.bubbleMediaOverlayVideo : null,
              ]
                .filter(Boolean)
                .join(' ')}
            >
              {showShield && (
                <span className={css.bubbleOverlayShield}>
                  <EventShield shield={event.shield} />
                </span>
              )}
              <span className={css.bubbleTimePill}>{formatTime(ts, i18n.language)}</span>
            </div>
          )}
          {!isEditing && !bubbleMediaOnly && (
            <div className={css.bubbleMetaRow}>
              <span className={css.bubbleGroupedTime}>{formatTime(ts, i18n.language)}</span>
              {showShield && <EventShield shield={event.shield} />}
            </div>
          )}
          {!isEditing && isGrouped && isEdited && (
            <button
              type="button"
              className={css.editedMarkerGroupedClassic}
              onClick={() => setEditHistoryId(event.eventId)}
              title={t('timeline.editHistory.open')}
            >
              {t('timeline.edited')}
            </button>
          )}
        </>
      ) : (
        <>
          <div className={showShield ? css.msgContentShieldRow : css.msgContentNoShield}>
            <div className={showShield ? css.msgContentShieldBody : css.msgContentNoShield}>
              {messageContent}
            </div>
            {showShield && <EventShield shield={event.shield} />}
          </div>
          {!isEditing && isGrouped && isEdited && (
            <button
              type="button"
              className={css.editedMarkerGrouped}
              onClick={() => setEditHistoryId(event.eventId)}
              title={t('timeline.editHistory.open')}
            >
              {t('timeline.edited')}
            </button>
          )}
        </>
      )}
    </div>
  );

  return (
    <div
      ref={msgRowRef}
      className={rowClass}
      onMouseEnter={handleMouseEnter}
      onMouseDown={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      onContextMenu={handleContextMenu}
      onFocusCapture={handleRowFocus}
      onBlurCapture={handleRowBlur}
      onKeyDown={handleRowKeyDown}
      tabIndex={0}
      role="group"
      data-hovered={showActions ? 'true' : 'false'}
      data-swipe-reply={canSwipeReply ? '' : undefined}
    >
      {canSwipeReply && (
        <span ref={swipeIconRef} className={css.swipeReplyIcon} aria-hidden>
          <ArrowBendUpLeftIcon size={18} weight="bold" />
        </span>
      )}
      <div
        ref={swipeContentRef}
        className={`${css.msgHoverRegion} ${css.msgJumpFlash}`}
        data-flashing={isFlashing ? 'true' : undefined}
      >
        {hasReplyLine && !displayReply && (
          <div className={css.replyLineRow}>
            <span className={css.replyConnector} />
            <div className={css.replyLineButton} aria-hidden="true" style={{ cursor: 'default' }}>
              <span className={css.replyQuoteSkeleton} />
            </div>
          </div>
        )}
        {hasReplyLine && displayReply && (
          <div className={css.replyLineRow}>
            <span className={css.replyConnector} aria-hidden="true" />
            <button
              type="button"
              className={css.replyLineButton}
              onClick={() => onJumpToEvent?.(displayReply.eventId)}
            >
              <Avatar
                name={replyName}
                id={displayReply.senderId}
                mxcUrl={members.get(displayReply.senderId)?.avatarUrl ?? undefined}
                client={client}
                size="xs"
                placeholder="logo"
              />
              <strong style={replySenderColor ? { color: replySenderColor } : undefined}>
                @<bdi>{replyName}</bdi>
              </strong>{' '}
              {replyBody}
            </button>
          </div>
        )}
        <div className={css.msgAvatarCol}>
          {!isGrouped && (
            <button
              type="button"
              onClick={handleOpenProfile}
              aria-label={senderName}
              style={{
                background: 'none',
                border: 'none',
                padding: 0,
                cursor: 'pointer',
                lineHeight: 0,
              }}
            >
              <Avatar
                name={senderName}
                id={senderId}
                mxcUrl={senderAvatar}
                client={client}
                size={variant === 'classic' ? 'xs' : 'sm'}
                placeholder="logo"
              />
            </button>
          )}
        </div>

        <div className={css.msgBody}>
          {!isGrouped ? (
            <div className={css.msgMeta}>
              <button
                type="button"
                className={css.msgSender}
                style={senderNameStyle}
                onClick={handleOpenProfile}
              >
                <bdi>{senderName}</bdi>
              </button>
              {senderRoleIcon}
              {personaVia}
              {/* A media-only bubble carries its time in the overlay pill instead; bubble layout
                  carries it at the bottom of every bubble, so the header has the name alone. */}
              {!bubbleMediaOnly && variant !== 'classic' && (
                <span className={alwaysShowTime ? css.msgTimeShown : css.msgTime}>
                  {formatTime(ts, i18n.language)}
                </span>
              )}
              {isEdited && (
                <button
                  type="button"
                  className={css.editedMarkerHeader}
                  onClick={() => setEditHistoryId(event.eventId)}
                  title={t('timeline.editHistory.open')}
                >
                  {t('timeline.edited')}
                </button>
              )}
            </div>
          ) : null}

          {!hideReplyQuote && !hasReplyLine && !displayReply && inReplyTo?.state === 'pending' && (
            <div className={css.replyQuote} aria-hidden="true" style={{ cursor: 'default' }}>
              <span className={css.replyQuoteSkeleton} />
            </div>
          )}

          {!hideReplyQuote && !hasReplyLine && displayReply && (
            <button
              type="button"
              className={css.replyQuote}
              onClick={() => onJumpToEvent?.(displayReply.eventId)}
            >
              <strong style={replySenderColor ? { color: replySenderColor } : undefined}>
                <bdi>{replyName}</bdi>:{' '}
              </strong>
              {replyBody}
            </button>
          )}

          {/* Kept mounted while its caption is edited: rebuilding a picture makes the list jump */}
          {(!isEditing || (isCaptionEvent && !isPollEvent)) &&
            (isBubble ? (
              <div className={isOwn ? css.msgBubbleRowOwn : css.msgBubbleRow}>
                {messageBubble}
                {!isEditing && <div className={css.msgActionsSlot}>{actionToolbar}</div>}
              </div>
            ) : (
              messageBubble
            ))}
          {isEditing && !isPollEvent && editState && (
            <EditMessageComposer client={client} editState={editState} onClose={cancelEdit} />
          )}

          {failedUI}

          {reactionsBar}

          {!isEditing && threadBadge && (
            <Tooltip content={t('timeline.threadReplies', { count: threadBadge.count })}>
              <button
                type="button"
                className={css.threadBadge}
                onClick={handleThreadClick}
                {...(event.eventId ? prefetchThreadOnHover(client, roomId, event.eventId) : {})}
              >
                <span className={css.threadBadgeIconWrap}>
                  <ChatDotsIcon size={16} />
                  {threadBadge.hasNewReplies && (
                    <span
                      className={
                        threadBadge.newReplyMention ? css.threadBadgeDotMention : css.threadBadgeDot
                      }
                    />
                  )}
                </span>
                <span className={css.threadBadgeCount}>{threadBadge.count}</span>
                {threadBadge.lastEvent && (
                  <>
                    <Avatar
                      name={threadBadge.previewSenderName}
                      id={threadBadge.previewSenderId}
                      mxcUrl={threadBadge.previewSenderAvatar}
                      client={client}
                      size="xs"
                      placeholder="logo"
                    />
                    <span
                      className={css.threadBadgeName}
                      style={{
                        color:
                          (roleColorOf(
                            roomRoles,
                            threadBadge.previewSenderId,
                            builtinKeyOf(
                              roomSettings,
                              threadBadge.previewSenderId,
                              members.get(threadBadge.previewSenderId)?.powerLevel ?? 0
                            )
                          ) ??
                            tagColorOf(roleTags, threadBadge.previewSenderId) ??
                            colorFor(threadBadge.previewColorId)) ||
                          undefined,
                      }}
                    >
                      <span className={css.threadBadgeNameText}>
                        <bdi>{threadBadge.previewSenderName}</bdi>
                      </span>
                      :
                    </span>
                    <span className={css.threadBadgeBody} dir="auto">
                      <bdi>{threadBadge.previewBody}</bdi>
                    </span>
                  </>
                )}
              </button>
            </Tooltip>
          )}

          {!isEditing && bubbleStatus}
        </div>
        {!isEditing && !isBubble && actionToolbar}
      </div>

      {variant !== 'classic' && readReceiptBar}

      <ReadReceiptsPopover
        client={client}
        roomId={roomId}
        users={receiptUsers}
        anchorRef={receipts.anchorRef}
        open={receipts.open}
        onClose={receipts.close}
      />

      {lightboxItem && (
        <MediaLightbox
          src={lightboxItem.src}
          type={lightboxItem.type}
          initialTime={lightboxItem.initialTime}
          loadingFull={lightboxItem.loadingFull}
          name={senderName}
          filename={media ? (media.caption ?? media.filename) : undefined}
          client={client}
          avatarMxc={senderAvatar}
          avatarId={senderId}
          onShowInChat={mediaViewer?.showInChat(event)}
          onClose={handleLightboxClose}
        />
      )}
      <ViewSourceModal
        event={viewSourceEvent}
        roomId={roomId}
        client={client}
        onClose={handleViewSourceClose}
      />
      <EditHistoryModal
        client={client}
        roomId={roomId}
        eventId={editHistoryId}
        onClose={() => setEditHistoryId(null)}
      />
      {editPollModal}
    </div>
  );
});
