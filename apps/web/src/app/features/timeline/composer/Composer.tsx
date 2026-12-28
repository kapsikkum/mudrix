import {
  memo,
  useState,
  useCallback,
  useEffect,
  useLayoutEffect,
  useId,
  useMemo,
  useRef,
} from 'react';
import { useTranslation } from 'react-i18next';
import type { RoomTimeline, MudrixClient as MatrixClient } from '@mudrix/core';
import {
  PlusIcon,
  SmileyIcon,
  StickerIcon,
  XIcon,
  ChartBarHorizontalIcon,
  DotsThreeVerticalIcon,
  GifIcon,
  MapPinIcon,
  MicrophoneIcon,
  ClockIcon,
  SpinnerGapIcon,
  ProhibitIcon,
} from '@phosphor-icons/react';
import { formatFileSize } from '@/util/format';
import { useAtom, useAtomValue, useSetAtom } from 'jotai';
import {
  stickerPickerAtom,
  editMessageAtom,
  editComposerEmojiInserterAtom,
  editComposerEditorAtom,
  activeChatPaneAtom,
  threadsPanelViewAtom,
} from '@/app/store/atoms';
import type { RoomWidget } from '@/app/hooks/useWidgets';
import { StickerPicker } from '@/app/features/widget/StickerPicker';
import {
  ComposerMediaPicker,
  type MediaTab,
} from '@/app/features/timeline/composer/ComposerMediaPicker';
import { Tooltip } from '@/app/components/Tooltip';
import { useMediaQuery } from '@/app/hooks/useMediaQuery';
import { TOUCH_FIRST_QUERY } from '@/theme/uiDensity';
import { PANEL_OVERLAY_QUERY } from '@/const/breakpoints';
import { AutocompleteDropdown } from '../AutocompleteDropdown';
import { ReplyPreview } from './ReplyPreview';
import { FormatToolbar } from './FormatToolbar';
import { LinkInputPopover } from './LinkInputPopover';
import { ComposerStatus } from './TypingIndicator';
import { useComposer } from './useComposer';
import { PollCreatorModal } from './PollCreatorModal';
import { ScheduleMessageModal } from './ScheduleMessageModal';
import { LocationShareModal } from './LocationShareModal';
import { VoiceRecordComposerTile } from './VoiceRecordComposerTile';
import { AttachmentTray } from './AttachmentTray';
import { ComposerLinkPreview } from '../message/LinkPreview';
import { RichComposer } from './editor/RichComposer';
import { insertEmoji } from './editor/insertEmoji';
import { useComposerIntegrationItems } from '@/app/features/integrations/ui/useComposerIntegrationItems';
import { useRoom, useRoomDetails } from '@/app/data';
import { IntegrationDialogs } from '@/app/features/integrations/ui/IntegrationDialogs';
import { isMod } from './editor/keyboard';
import { ReactEditor } from 'slate-react';
import { Editor, Transforms } from 'slate';
import { anchorFromElement, isMenuOpenKey, useContextMenu } from '@/app/hooks/useContextMenu';
import { contextMenuAtom } from '@/app/features/contextMenu/contextMenuAtom';
import type { ContextMenuItem } from '@/app/features/contextMenu/contextMenuAtom';
import { IdentityWarning } from './IdentityWarning';
import { PersonaStrip } from './PersonaStrip';
import { IdleCaret } from './IdleCaret';
import { ComposerTimelineContext, useSendTimeline } from './composerTimeline';
import type { ReplyTarget } from './sendMessageContent';
import { DEFAULT_KEYBINDS, keybindsAtom, pushToTalkEnabledAtom } from '@/app/store/atoms';
import { isInCallAtom } from '@/app/store/atoms/call';
import { matchesComboDown, parseCombo } from '@/app/features/keyboardShortcuts/keyCombo';
import { IS_MAC } from '@/app/util/platform';
import * as css from '../Composer.css';
import { PaperPlaneRightIcon, ArrowBendUpLeftIcon } from '@/app/components/icons/directional';
import { isRtl } from '@/i18n/direction';

interface Props {
  client: MatrixClient;
  roomId: string;
  threadId?: string | null;
  replyTo: ReplyTarget | null;
  onClearReply: () => void;
  timeline?: RoomTimeline | null;
  onSent?: () => void;
  stickerWidget?: RoomWidget | null;
  droppedFile?: File[] | null;
  onDroppedFileConsumed?: () => void;
  className?: string;
}

function typeToFocusBlocked(): boolean {
  if (document.activeElement?.closest('input, textarea, select, [contenteditable="true"]')) {
    return true;
  }
  return !!document.querySelector(
    '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]'
  );
}

/** The message box, or a note in its place where the user may not post */
export const Composer = memo(function Composer(props: Props) {
  const { t } = useTranslation();
  const details = useRoomDetails(props.roomId);
  if (details?.permissions.sendMessages !== false) return <ComposerForm {...props} />;
  return (
    <div className={`${css.composerWrap}${props.className ? ` ${props.className}` : ''}`}>
      <ComposerStatus
        client={props.client}
        roomId={props.roomId}
        timeline={props.timeline ?? null}
        showTyping={!props.threadId}
      />
      <div className={css.readOnlyNote} role="note">
        <ProhibitIcon size={16} aria-hidden />
        {t('timeline.cannotPost')}
      </div>
    </div>
  );
});

function ComposerForm({
  client,
  roomId,
  threadId,
  replyTo,
  onClearReply,
  onSent,
  stickerWidget,
  droppedFile,
  onDroppedFileConsumed,
  className,
  timeline: providedTimeline,
}: Props) {
  const { t } = useTranslation();
  const { timeline, getTimeline } = useSendTimeline(client, roomId, threadId, providedTimeline);
  const room = useRoom(roomId);
  const encryptionKnown = room != null;
  const isEncrypted = room?.isEncrypted === true;
  const timelineContext = useMemo(
    () => ({ roomId, threadId: threadId ?? null, getTimeline }),
    [roomId, threadId, getTimeline]
  );
  const stickerPickerOpen = useAtomValue(stickerPickerAtom);
  const setStickerPickerOpen = useSetAtom(stickerPickerAtom);
  const editState = useAtomValue(editMessageAtom);
  const editComposerEmojiInserter = useAtomValue(editComposerEmojiInserterAtom);
  const editingInThisRoom = editState?.roomId === roomId && editComposerEmojiInserter != null;
  const editEditor = useAtomValue(editComposerEditorAtom);
  const shortcutEditor =
    editEditor &&
    editState?.roomId === roomId &&
    (editState.threadId ?? null) === (threadId ?? null)
      ? editEditor
      : null;
  const [mediaPickerOpen, setMediaPickerOpen] = useState(false);
  // On phones the picker is docked under the message box (see ComposerMediaPicker), not floating.
  const pickerDocked = useMediaQuery(PANEL_OVERLAY_QUERY);
  const [mediaPickerTab, setMediaPickerTab] = useState<MediaTab>('emoji');
  // The docked picker has tabs of its own, so one button opens all of it
  const emojiActive = mediaPickerOpen && (pickerDocked || mediaPickerTab === 'emoji');
  const stickerActive = mediaPickerOpen && mediaPickerTab === 'sticker';
  const gifActive = mediaPickerOpen && mediaPickerTab === 'gif';
  const [gifSending, setGifSending] = useState(false);
  const [pollOpen, setPollOpen] = useState(false);
  const [locationOpen, setLocationOpen] = useState(false);
  const [voiceOpen, setVoiceOpen] = useState(false);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const autocompleteListId = useId();

  const { openContextMenuAt } = useContextMenu();
  const contextMenu = useAtomValue(contextMenuAtom);
  const [moreOpener, setMoreOpener] = useState<HTMLElement | null>(null);
  const moreOpen = !!contextMenu && contextMenu.opener === moreOpener;

  const {
    editor,
    editorValue,
    fileInputRef,
    composerWrapRef,
    toolbar,
    autocomplete,
    uploadProgress,
    uploadFileInfo,
    compressing,
    cancelUpload,
    handleEditorChange,
    handleEditorKeyDown,
    handlePaste,
    handleFileSelect,
    handleAutocompleteSelect,
    handleAutocompleteHover,
    applyFormat,
    updateToolbar,
    linkPopover,
    submitLink,
    cancelLink,
    sendMessage,
    scheduleSend,
    isEmpty,
    attachments,
    removeAttachment,
    updateAttachment,
    setVideoQuality,
    draftText,
    cancelReply,
    replyCancelledNotice,
    dismissReplyCancelledNotice,
    integrationOwner,
    linkPreview,
  } = useComposer({
    client,
    roomId,
    threadId,
    getTimeline,
    replyTo,
    onClearReply,
    onSent,
    droppedFile,
    onDroppedFileConsumed,
  });

  const insertIntegrationText = useCallback(
    (text: string) => insertEmoji(editor, text, undefined, !pickerDocked),
    [editor, pickerDocked]
  );
  const integrationItems = useComposerIntegrationItems(
    roomId,
    insertIntegrationText,
    integrationOwner,
    draftText
  );

  const openMoreMenu = useCallback(
    (e: React.MouseEvent<HTMLButtonElement> | React.KeyboardEvent<HTMLButtonElement>) => {
      const trigger = e.currentTarget;
      const items: ContextMenuItem[] = [
        {
          label: t('composer.poll.create'),
          icon: <ChartBarHorizontalIcon size={14} />,
          onClick: () => setPollOpen(true),
        },
        {
          label: t('composer.location.share'),
          icon: <MapPinIcon size={14} />,
          onClick: () => setLocationOpen(true),
        },
        {
          label: t('composer.voice.record'),
          icon: <MicrophoneIcon size={14} />,
          onClick: () => setVoiceOpen(true),
        },
        {
          label: t('composer.schedule.menu'),
          icon: <ClockIcon size={14} />,
          onClick: () => setScheduleOpen(true),
        },
      ];
      if (stickerWidget) {
        items.push({
          label: stickerWidget.name || t('composer.stickers'),
          icon: <StickerIcon size={14} />,
          onClick: () => setStickerPickerOpen(true),
        });
      }
      items.push(...integrationItems);
      setMoreOpener(trigger);
      openContextMenuAt(items, anchorFromElement(trigger), trigger);
    },
    [openContextMenuAt, setStickerPickerOpen, stickerWidget, integrationItems, t]
  );

  // The send button only shows once there is something to send; the tools it replaces come back
  // when the box is cleared.
  const hasContent = !(isEmpty && attachments.length === 0);

  const [popoverStyle, setPopoverStyle] = useState<React.CSSProperties>({});

  // Opening the docked picker puts the keyboard away: the picker takes its place.
  useEffect(() => {
    if (!pickerDocked || !mediaPickerOpen) return;
    if (document.activeElement instanceof HTMLElement && ReactEditor.isFocused(editor)) {
      document.activeElement.blur();
    }
  }, [pickerDocked, mediaPickerOpen, editor]);

  const inCall = useAtomValue(isInCallAtom);
  const keybinds = useAtomValue(keybindsAtom);
  const pushToTalk = useAtomValue(pushToTalkEnabledAtom);
  const threadOpen = useAtomValue(threadsPanelViewAtom)?.type === 'thread';
  const touchFirst = useMediaQuery(TOUCH_FIRST_QUERY);
  const composerBoxRef = useRef<HTMLDivElement>(null);
  const [typeTarget, setTypeTarget] = useState(false);
  const pane = threadId ? 'thread' : 'main';
  const [activePanes, setActivePane] = useAtom(activeChatPaneAtom);
  const activePane = activePanes[roomId] ?? 'main';
  const isTypeTarget = !threadOpen || activePane === pane;
  const activePaneRef = useRef(activePane);
  activePaneRef.current = activePane;

  useEffect(() => {
    if (!threadOpen) return;
    const onPointerDown = (e: PointerEvent) => {
      const own = composerWrapRef.current?.closest('[data-chat-pane]');
      if (own && e.target instanceof Node && own.contains(e.target))
        setActivePane({ roomId, pane });
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => document.removeEventListener('pointerdown', onPointerDown, true);
  }, [threadOpen, pane, roomId, composerWrapRef, setActivePane]);

  // Typing in a thread should go into the thread, not sit behind the panel
  useEffect(() => {
    if (!threadId || touchFirst || activePaneRef.current !== 'thread') return;
    const frame = requestAnimationFrame(() => {
      try {
        Transforms.select(editor, Editor.end(editor, []));
        ReactEditor.focus(editor);
      } catch {
        // editor not mounted
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [threadId, roomId, touchFirst, editor]);

  useEffect(() => {
    if (touchFirst || !isTypeTarget) {
      setTypeTarget(false);
      return;
    }
    let frame = 0;
    const update = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const wrap = composerWrapRef.current;
        setTypeTarget(
          !!wrap &&
            wrap.isConnected &&
            wrap.getClientRects().length > 0 &&
            document.hasFocus() &&
            !typeToFocusBlocked()
        );
      });
    };
    update();
    document.addEventListener('focusin', update);
    document.addEventListener('focusout', update);
    window.addEventListener('focus', update);
    window.addEventListener('blur', update);
    const observer = new MutationObserver(update);
    observer.observe(document.body, { childList: true });
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('focusin', update);
      document.removeEventListener('focusout', update);
      window.removeEventListener('focus', update);
      window.removeEventListener('blur', update);
      observer.disconnect();
    };
  }, [touchFirst, isTypeTarget, composerWrapRef]);

  useEffect(() => {
    if (!isTypeTarget) return;
    const composerVisible = () => {
      const wrap = composerWrapRef.current;
      return !!wrap && wrap.isConnected && wrap.getClientRects().length > 0;
    };
    const focusTarget = () => {
      const target = shortcutEditor ?? editor;
      ReactEditor.focus(target);
      Transforms.select(target, Editor.end(target, []));
      return target;
    };
    const handler = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      const selectAll =
        (IS_MAC ? e.metaKey : e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'a';
      if (selectAll) {
        if (typeToFocusBlocked() || !composerVisible()) return;
        e.preventDefault();
        const target = focusTarget();
        Transforms.select(target, Editor.range(target, []));
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key.length !== 1) return;
      if (typeToFocusBlocked()) return;
      if (e.key === ' ' && document.activeElement?.closest('button, a, [role="button"]')) return;
      if (inCall) {
        const bound = [
          keybinds.toggleMute,
          keybinds.toggleDeafen,
          keybinds.toggleScreenShare ?? DEFAULT_KEYBINDS.toggleScreenShare ?? '',
          pushToTalk ? keybinds.pushToTalk : '',
        ];
        if (bound.some((combo) => matchesComboDown(e, parseCombo(combo)))) return;
      }
      if (!composerVisible()) return;
      e.preventDefault();
      focusTarget().insertText(e.key);
    };
    const pasteHandler = (e: ClipboardEvent) => {
      if (e.defaultPrevented || !e.clipboardData) return;
      if (typeToFocusBlocked() || !composerVisible()) return;
      const target = focusTarget();
      if (target === editor) {
        handlePaste(e as unknown as React.ClipboardEvent<HTMLDivElement>);
        if (e.defaultPrevented) return;
      }
      e.preventDefault();
      target.insertData(e.clipboardData);
    };
    window.addEventListener('keydown', handler);
    window.addEventListener('paste', pasteHandler);
    return () => {
      window.removeEventListener('keydown', handler);
      window.removeEventListener('paste', pasteHandler);
    };
  }, [
    isTypeTarget,
    editor,
    shortcutEditor,
    handlePaste,
    composerWrapRef,
    inCall,
    keybinds,
    pushToTalk,
  ]);

  useLayoutEffect(() => {
    const wrap = composerWrapRef.current;
    if (!wrap) return;
    const rect = wrap.getBoundingClientRect();
    const bottom = window.innerHeight - rect.top + 4;
    setPopoverStyle(
      isRtl()
        ? { left: rect.left + 12, bottom }
        : { right: window.innerWidth - rect.right + 12, bottom }
    );
  }, [composerWrapRef, mediaPickerOpen]);

  return (
    <ComposerTimelineContext.Provider value={timelineContext}>
      <div
        ref={composerWrapRef}
        className={`${css.composerWrap}${className ? ` ${className}` : ''}`}
        onKeyDown={(e) => {
          if (isMod(e) && e.key === ';') {
            e.preventDefault();
            if (emojiActive) {
              setMediaPickerOpen(false);
              requestAnimationFrame(() => ReactEditor.focus(editor));
            } else {
              setMediaPickerTab('emoji');
              setMediaPickerOpen(true);
            }
          }
        }}
      >
        <ComposerStatus
          client={client}
          roomId={roomId}
          timeline={timeline}
          showTyping={!threadId}
        />

        <AutocompleteDropdown
          state={autocomplete.state}
          client={client}
          onSelect={handleAutocompleteSelect}
          onHover={handleAutocompleteHover}
          anchorRef={composerWrapRef}
          listId={autocompleteListId}
        />

        <div className={css.inputArea}>
          {toolbar && (
            <FormatToolbar activeFormats={toolbar.activeFormats} onFormat={applyFormat} />
          )}

          {linkPopover && (
            <LinkInputPopover
              defaultUrl={linkPopover.defaultValue}
              onSubmit={submitLink}
              onCancel={cancelLink}
            />
          )}

          <div ref={composerBoxRef} className={css.composerBox}>
            {typeTarget && !shortcutEditor && (
              <IdleCaret editor={editor} value={editorValue} boxRef={composerBoxRef} />
            )}
            <IdentityWarning client={client} roomId={roomId} />
            <PersonaStrip client={client} roomId={roomId} text={draftText} />
            {gifSending && (
              <div className={css.statusStrip} role="status">
                <SpinnerGapIcon size={14} className={`icon-spin ${css.replyIcon}`} />
                <span className={css.replyText}>{t('composer.sendingGif')}</span>
              </div>
            )}
            {uploadProgress !== null && uploadFileInfo && (
              <div className={css.uploadStrip} role="status">
                <SpinnerGapIcon size={14} className={`icon-spin ${css.replyIcon}`} />
                <span className={css.replyText}>
                  <span className={css.statusName}>
                    <bdi>{uploadFileInfo.name}</bdi>
                  </span>
                  <span className={css.statusMeta}>
                    {uploadFileInfo.total > 1 &&
                      `${uploadFileInfo.current}/${uploadFileInfo.total} · `}
                    {formatFileSize(uploadFileInfo.size)}
                    {compressing
                      ? ` · ${t('composer.compressing', { percent: Math.round(uploadProgress * 100) })}`
                      : uploadProgress > 0 && ` · ${Math.round(uploadProgress * 100)}%`}
                  </span>
                </span>
                <Tooltip content={t('composer.cancelUpload')}>
                  <button
                    type="button"
                    className={css.replyCancel}
                    onClick={cancelUpload}
                    aria-label={t('composer.cancelUpload')}
                  >
                    <XIcon size={14} />
                  </button>
                </Tooltip>
                <div className={css.uploadProgressTrack}>
                  {compressing || uploadProgress > 0 ? (
                    <div
                      className={css.uploadProgressFill}
                      style={{ width: `${Math.round(uploadProgress * 100)}%` }}
                    />
                  ) : (
                    <div className={css.uploadProgressIndeterminate} />
                  )}
                </div>
              </div>
            )}
            {replyTo && (
              <ReplyPreview
                replyTo={replyTo}
                onClear={cancelReply}
                client={client}
                roomId={roomId}
              />
            )}
            {replyCancelledNotice && !replyTo && (
              <div className={css.statusStrip} role="status">
                <ArrowBendUpLeftIcon size={14} className={css.replyIcon} />
                <span className={css.replyText}>{t('composer.replyCancelled')}</span>
                <Tooltip content={t('common.close')}>
                  <button
                    type="button"
                    className={css.replyCancel}
                    onClick={dismissReplyCancelledNotice}
                    aria-label={t('common.close')}
                  >
                    <XIcon size={14} />
                  </button>
                </Tooltip>
              </div>
            )}
            <AttachmentTray
              attachments={attachments}
              onRemove={removeAttachment}
              onUpdate={updateAttachment}
              onQualityChange={setVideoQuality}
            />
            {linkPreview.url && attachments.length === 0 && (
              <ComposerLinkPreview
                client={client}
                url={linkPreview.url}
                onRemove={() => {
                  linkPreview.dismiss();
                  ReactEditor.focus(editor);
                }}
              />
            )}
            <div className={css.inputRow}>
              <Tooltip content={t('composer.attach')}>
                <button
                  type="button"
                  className={css.attachBtn}
                  onClick={() => fileInputRef.current?.click()}
                  aria-label={t('composer.attach')}
                >
                  <PlusIcon size={18} />
                </button>
              </Tooltip>
              <input
                ref={fileInputRef}
                type="file"
                multiple
                className={css.hiddenInput}
                onChange={handleFileSelect}
              />

              <RichComposer
                editor={editor}
                value={editorValue}
                onChange={handleEditorChange}
                onSend={sendMessage}
                onKeyDown={handleEditorKeyDown}
                onSelectionChange={updateToolbar}
                onPaste={handlePaste}
                placeholder={
                  isEncrypted
                    ? t('encryption.composerEncrypted')
                    : encryptionKnown
                      ? t('encryption.composerUnencrypted')
                      : t('composer.typeMessage')
                }
                className={css.richEditor}
                client={client}
                ariaLabel={t('composer.messageInput')}
                autocompleteListId={autocompleteListId}
                autocompleteOpen={
                  autocomplete.state.open && autocomplete.state.suggestions.length > 0
                }
                autocompleteActiveId={
                  autocomplete.state.open && autocomplete.state.suggestions.length > 0
                    ? `${autocompleteListId}-option-${autocomplete.state.selectedIndex}`
                    : undefined
                }
              />

              {voiceOpen ? (
                <VoiceRecordComposerTile
                  client={client}
                  roomId={roomId}
                  threadId={threadId}
                  replyTo={replyTo}
                  myId={client.userId() ?? undefined}
                  onReplySent={onClearReply}
                  onClose={() => setVoiceOpen(false)}
                />
              ) : (
                <>
                  <Tooltip content={t('common.emoji')}>
                    <button
                      type="button"
                      className={emojiActive ? css.emojiBtnActive : css.emojiBtn}
                      aria-label={t('common.emoji')}
                      aria-pressed={emojiActive}
                      onClick={() => {
                        if (emojiActive) {
                          setMediaPickerOpen(false);
                        } else {
                          setMediaPickerTab('emoji');
                          setMediaPickerOpen(true);
                        }
                      }}
                    >
                      <SmileyIcon size={20} weight={emojiActive ? 'fill' : 'regular'} />
                    </button>
                  </Tooltip>

                  {!hasContent && (
                    <>
                      {!pickerDocked && (
                        <>
                          <Tooltip content={t('composer.stickers')}>
                            <button
                              type="button"
                              className={stickerActive ? css.emojiBtnActive : css.emojiBtn}
                              aria-label={t('composer.stickers')}
                              aria-pressed={stickerActive}
                              onClick={() => {
                                if (stickerActive) {
                                  setMediaPickerOpen(false);
                                } else {
                                  setMediaPickerTab('sticker');
                                  setMediaPickerOpen(true);
                                }
                              }}
                            >
                              <StickerIcon size={20} weight={stickerActive ? 'fill' : 'regular'} />
                            </button>
                          </Tooltip>

                          <Tooltip content={t('composer.gif')}>
                            <button
                              type="button"
                              className={gifActive ? css.emojiBtnActive : css.emojiBtn}
                              aria-label={t('composer.gif')}
                              aria-pressed={gifActive}
                              onClick={() => {
                                if (gifActive) {
                                  setMediaPickerOpen(false);
                                } else {
                                  setMediaPickerTab('gif');
                                  setMediaPickerOpen(true);
                                }
                              }}
                            >
                              <GifIcon size={20} weight="bold" />
                            </button>
                          </Tooltip>
                        </>
                      )}

                      <Tooltip content={t('common.moreOptions')}>
                        <button
                          type="button"
                          className={moreOpen ? css.moreBtnActive : css.moreBtn}
                          aria-label={t('common.moreOptions')}
                          aria-haspopup="menu"
                          aria-expanded={moreOpen}
                          onClick={openMoreMenu}
                          onKeyDown={(e) => {
                            if (!isMenuOpenKey(e)) return;
                            e.preventDefault();
                            e.stopPropagation();
                            openMoreMenu(e);
                          }}
                        >
                          <DotsThreeVerticalIcon size={20} weight="bold" />
                        </button>
                      </Tooltip>
                    </>
                  )}

                  {hasContent && (
                    <Tooltip content={t('composer.send')}>
                      <button
                        type="button"
                        className={css.sendBtn}
                        // Tapping the button must not take focus from the message box, or the
                        // keyboard closes after every send.
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={sendMessage}
                        // The tools menu is hidden while there is a draft, so "Send later" for
                        // that draft is on the send button's own menu.
                        onContextMenu={(e) => {
                          e.preventDefault();
                          openContextMenuAt(
                            [
                              {
                                label: t('composer.schedule.menu'),
                                icon: <ClockIcon size={14} />,
                                onClick: () => setScheduleOpen(true),
                              },
                            ],
                            anchorFromElement(e.currentTarget),
                            e.currentTarget
                          );
                        }}
                        disabled={!encryptionKnown || attachments.some((a) => a.oversized)}
                        aria-label={t('composer.send')}
                      >
                        <PaperPlaneRightIcon size={18} weight="fill" />
                      </button>
                    </Tooltip>
                  )}
                </>
              )}
            </div>
          </div>
        </div>

        {stickerWidget && stickerPickerOpen && (
          <div className={css.popoverLayerFixed} style={popoverStyle}>
            <StickerPicker
              client={client}
              roomId={roomId}
              threadId={threadId}
              widgetUrl={stickerWidget.url}
              widgetName={stickerWidget.name}
              replyTo={replyTo}
              onReplySent={onClearReply}
            />
          </div>
        )}
        {mediaPickerOpen && (
          <div
            className={pickerDocked ? undefined : css.popoverLayerFixed}
            style={pickerDocked ? undefined : popoverStyle}
          >
            <ComposerMediaPicker
              client={client}
              roomId={roomId}
              threadId={threadId}
              tab={mediaPickerTab}
              onTabChange={setMediaPickerTab}
              replyTo={replyTo}
              onReplySent={onClearReply}
              onPickEmoji={(emoji: string, mxcUrl?: string) => {
                if (editingInThisRoom && editComposerEmojiInserter) {
                  editComposerEmojiInserter(emoji, mxcUrl);
                } else {
                  // A docked picker stays open, so the keyboard must not come back with each emoji.
                  insertEmoji(editor, emoji, mxcUrl, !pickerDocked);
                }
              }}
              onClose={() => setMediaPickerOpen(false)}
              onGifStatusChange={setGifSending}
            />
          </div>
        )}
      </div>

      <PollCreatorModal
        open={pollOpen}
        onClose={() => setPollOpen(false)}
        client={client}
        roomId={roomId}
        threadId={threadId}
      />

      <ScheduleMessageModal
        open={scheduleOpen}
        onClose={() => setScheduleOpen(false)}
        client={client}
        roomId={roomId}
        draftPreview={draftText}
        onSchedule={scheduleSend}
      />

      <IntegrationDialogs
        owner={integrationOwner}
        client={client}
        roomId={roomId}
        onInsertLink={insertIntegrationText}
      />

      <LocationShareModal
        open={locationOpen}
        onClose={() => setLocationOpen(false)}
        client={client}
        roomId={roomId}
        threadId={threadId}
        replyTo={replyTo}
        myId={client.userId() ?? undefined}
        onReplySent={onClearReply}
      />
    </ComposerTimelineContext.Provider>
  );
}
