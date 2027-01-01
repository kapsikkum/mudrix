import {
  useRef,
  useState,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  type KeyboardEvent,
  type ClipboardEvent,
} from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import type { RoomTimeline, MudrixClient } from '@mudrix/core';
import { useAtom, useAtomValue, useSetAtom } from 'jotai';
import {
  typingIndicatorsAtom,
  markdownAtom,
  serverUploadLimitAtom,
  composerAttachmentsAtom,
  sendAsGalleryAtom,
  composerDraftKey,
  composerDraftsAtom,
  composerFocusRequestAtom,
  mentionInsertAtom,
  commandActionsAtom,
  editMessageAtom,
  emoticonsToEmojiAtom,
  type ComposerAttachment,
} from '@/app/store/atoms';
import { useAllRooms, useMembers, useRoom } from '@/app/data';
import { useToast } from '@/app/hooks/useToast';
import { useConfirm } from '@/app/hooks/useConfirm';
import { useErrorDialog } from '@/app/hooks/useErrorDialog';
import { type ErrorContext, getErrorMessage } from '@/util/error';
import { replaceEmoticonsInValue } from '@/util/emoticons';
import { formatFileSize } from '@/util/format';
import { Editor, Transforms, type Descendant } from 'slate';
import { ReactEditor } from 'slate-react';
import { useAutocomplete } from '../useAutocomplete';
import type { Suggestion } from '../useAutocomplete';
import { callUiAtom } from '@/app/store/atoms/call';
import {
  canCompressVideo,
  compressVideo,
  probeVideoCompression,
  type VideoQuality,
} from '@/util/videoCompress';
import { isProcessableImage, prepareImage, willProcessImage } from '@/util/imageSanitize';
import { defaultVideoQuality, qualityTarget, useVideoUploadPrefs } from './videoUpload';
import { useImageUploadOptions } from './imageUpload';
import { cancelAttachmentUpload, startAttachmentUpload } from './attachmentUploads';
import { getAttachmentQuality, setAttachmentQuality } from './attachmentQuality';
import { parseCommand, getCommandDefinition } from './commands';
import { useIntegrationCommands } from '@/app/features/integrations/ui/useIntegrationCommands';
import { useIntegrationLauncher } from '@/app/features/integrations/ui/runtime';
import type { FormatType } from './FormatToolbar';
import type { CommandContext } from './commands';
import { toMarkdown } from './editor/toMarkdown';
import { buildTextContent } from './editor/buildTextContent';
import { applyInlineMarkdown } from './editor/applyMarkdown';
import {
  applyReplyMetadata,
  applyThreadRelation,
  sendTextMessage,
  textMessageFrom,
  type ReplyTarget,
  type TextMessage,
} from './sendMessageContent';
import { editStateFor, findAdjacentEditableMessage } from '../message/editNavigation';
import { useRichEditor } from './useRichEditor';
import { useComposerLinkPreview, type ComposerLinkPreview } from './useComposerLinkPreview';
import { sendGif } from './sendGif';
import { sendWithFiles, type OutgoingFile } from './outbox';
import { planParts } from './outgoingParts';
import { hasGifConsent, parseGifLink, resolveGifLink } from './gifProviders';
import { scheduleMessage } from './delayedEvents';
import { hasEscapeLayer } from '@/app/hooks/escapeLayers';
import { nextReplyCancelled, replyEscapeAction, showReplyCancelledNotice } from './replyEscape';
import { emptyDocument, type CustomEditor, type MentionElement } from './editor/types';

const EMPTY_ATTACHMENTS: ComposerAttachment[] = [];

/** Forgets a draft that was sent from a composer that has since moved to another room or thread. */
function forgetSentDraft(drafts: Map<string, Descendant[]>, key: string, sentText: string) {
  const saved = drafts.get(key);
  if (saved && toMarkdown(saved).markdown.trim() === sentText) drafts.delete(key);
}

interface UseComposerOptions {
  client: MudrixClient;
  roomId: string;
  threadId?: string | null;
  getTimeline: () => Promise<RoomTimeline>;
  replyTo: ReplyTarget | null;
  onClearReply: () => void;
  onSent?: () => void;
  droppedFile?: File[] | null;
  onDroppedFileConsumed?: () => void;
}

const QUEUED_SEND_TIMEOUT_MS = 10_000;

export interface ComposerState {
  editor: CustomEditor;
  editorValue: Descendant[];
  fileInputRef: React.RefObject<HTMLInputElement | null>;
  composerWrapRef: React.RefObject<HTMLDivElement | null>;

  toolbar: { activeFormats: FormatType[] } | null;
  autocomplete: ReturnType<typeof useAutocomplete>;

  handleEditorChange: (value: Descendant[]) => void;
  handleEditorKeyDown: (e: KeyboardEvent<HTMLDivElement>) => void;
  handlePaste: (e: ClipboardEvent<HTMLDivElement>) => void;
  handleFileSelect: (e: React.ChangeEvent<HTMLInputElement>) => void;
  handleAutocompleteSelect: (suggestion: Suggestion) => void;
  handleAutocompleteHover: (index: number) => void;
  applyFormat: (fmt: FormatType, e?: React.MouseEvent) => Promise<void>;
  updateToolbar: () => void;
  linkPopover: { defaultValue: string } | null;
  submitLink: (url: string) => void;
  cancelLink: () => void;
  sendMessage: () => Promise<void>;
  /** Has the homeserver send the composer's text after `delayMs` (send later). Rejects on failure. */
  scheduleSend: (delayMs: number) => Promise<void>;
  /** Plain-text preview of the composer content (empty when there is none). */
  draftText: string;
  /**
   * Detaches the reply target but keeps the draft, and keeps saying so until it is sent:
   * the text is about to go out as a regular message, not as the reply it was written for.
   */
  cancelReply: () => void;
  /** Whether that notice is showing (a draft remains that lost its reply target). */
  replyCancelledNotice: boolean;
  dismissReplyCancelledNotice: () => void;
  /** Identifies this composer to the integration dialogs it opens (api confirmation). */
  integrationOwner: string;
  isEmpty: boolean;
  /** The link preview that will be attached to the message, and the composer's card for it */
  linkPreview: ComposerLinkPreview;
  attachments: ComposerAttachment[];
  removeAttachment: (id: string) => void;
  updateAttachment: (
    id: string,
    patch: Partial<Pick<ComposerAttachment, 'caption' | 'spoiler'>> & { name?: string }
  ) => void;
  /** Picks whether a video is sent as it is or re-encoded smaller when the message is sent. */
  setVideoQuality: (id: string, quality: VideoQuality) => void;
}

function revokeAttachment(item: ComposerAttachment): void {
  if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
}

export function useComposer({
  client,
  roomId,
  threadId,
  getTimeline,
  replyTo,
  onClearReply,
  onSent,
  droppedFile,
  onDroppedFileConsumed,
}: UseComposerOptions): ComposerState {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const typingIndicators = useAtomValue(typingIndicatorsAtom);
  const markdownEnabled = useAtomValue(markdownAtom);
  const maxUploadBytes = useAtomValue(serverUploadLimitAtom);
  const videoPrefs = useVideoUploadPrefs();
  const imageOptions = useImageUploadOptions();
  // Decided early, so a dropped video already knows whether it can be shrunk.
  useEffect(() => {
    void probeVideoCompression();
  }, []);
  /** What a file is sent as when nothing was picked for it: the settings decide for videos. */
  const defaultQuality = useCallback(
    (file: File): VideoQuality =>
      file.type.startsWith('video/')
        ? defaultVideoQuality(videoPrefs, file.size, maxUploadBytes, canCompressVideo())
        : 'original',
    [videoPrefs, maxUploadBytes]
  );
  const [mentionInsert, setMentionInsert] = useAtom(mentionInsertAtom);
  const setEditMessage = useSetAtom(editMessageAtom);
  const confirmDialog = useConfirm();
  const { showErrorFrom } = useErrorDialog();
  const toast = useToast();
  const commandActions = useAtomValue(commandActionsAtom);
  const callUi = useAtomValue(callUiAtom);
  const { data: members } = useMembers(roomId);
  const rooms = useAllRooms();
  const room = useRoom(roomId);
  const encryptionKnown = room != null;
  const isEncrypted = room?.isEncrypted === true;
  const myId = client.userId() ?? '';

  const fileInputRef = useRef<HTMLInputElement>(null);
  const composerWrapRef = useRef<HTMLDivElement>(null);

  const {
    editor,
    value: editorValue,
    toolbar,
    updateToolbar,
    applyFormat,
    linkPopover,
    submitLink,
    cancelLink,
    autocomplete,
    handleChange: handleRichChange,
    handleKeyDown: handleRichKeyDown,
    handleAutocompleteSelect,
    handleAutocompleteHover,
    clearValue: clearEditorValue,
    setValue: setEditorValue,
    isEmpty,
  } = useRichEditor({
    client,
    roomId,
  });

  const integrationCommands = useIntegrationCommands();
  const integrationOwner = useId();
  const integrationLauncher = useIntegrationLauncher(integrationOwner, roomId);
  const setComposerText = useCallback(
    (text: string) => {
      Transforms.select(editor, Editor.end(editor, []));
      Transforms.insertText(editor, text);
      ReactEditor.focus(editor);
    },
    [editor]
  );
  const drafts = useAtomValue(composerDraftsAtom);
  const draftKey = composerDraftKey(roomId, threadId);
  const draftKeyRef = useRef(draftKey);
  draftKeyRef.current = draftKey;

  // Switching room or thread swaps in that conversation's unsent draft (or an empty box).
  useLayoutEffect(() => {
    const doc = drafts.get(draftKey) ?? emptyDocument();
    editor.selection = null;
    editor.history = { undos: [], redos: [] };
    editor.children = doc;
    editor.onChange();
    setEditorValue(doc);
  }, [drafts, draftKey, editor, setEditorValue]);

  const clearEditor = useCallback(() => {
    clearEditorValue();
    drafts.delete(draftKey);
  }, [clearEditorValue, drafts, draftKey]);

  /** Puts a draft that was cleared for sending back into the editor, formatting and all. */
  const restoreEditorValue = useCallback(
    (value: Descendant[]) => {
      editor.children = value;
      setEditorValue([...value]);
      drafts.set(draftKey, value);
      Transforms.select(editor, Editor.end(editor, []));
    },
    [editor, setEditorValue, drafts, draftKey]
  );
  const draftText = useMemo(
    () => (isEmpty ? '' : toMarkdown(editorValue).markdown.trim()),
    [isEmpty, editorValue]
  );
  // Losing the reply target (Escape, or the preview's ×) keeps the draft: say so until it is
  // sent, so nobody sends a regular message thinking it still replies to the quoted message.
  const [replyCancelled, setReplyCancelled] = useState(false);
  useEffect(() => {
    if (replyTo) setReplyCancelled(false);
  }, [replyTo]);
  // The notice belongs to the draft it was raised for, not to whatever room comes next.
  useEffect(() => {
    setReplyCancelled(false);
  }, [draftKey]);
  const cancelReply = useCallback(() => {
    setReplyCancelled(true);
    onClearReply();
  }, [onClearReply]);
  const dismissReplyCancelledNotice = useCallback(() => setReplyCancelled(false), []);
  const linkPreview = useComposerLinkPreview(draftText, room?.isEncrypted, true);
  const { choiceFor: linkPreviewChoiceFor, reset: resetLinkPreview } = linkPreview;

  const emoticonsToEmoji = useAtomValue(emoticonsToEmojiAtom);
  const typingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isTypingRef = useRef(false);

  const [allAttachments, setAllAttachments] = useAtom(composerAttachmentsAtom);
  const attachments = allAttachments[draftKey] ?? EMPTY_ATTACHMENTS;
  const replyCancelledNotice = showReplyCancelledNotice({
    cancelled: replyCancelled,
    hasReply: !!replyTo,
    hasDraft: !isEmpty || attachments.length > 0,
  });
  // Sending or emptying the draft ends the notice for good: clear the flag itself so it
  // cannot resurface on the next unrelated draft typed in this room.
  const hasComposerDraft = !isEmpty || attachments.length > 0;
  useEffect(() => {
    setReplyCancelled((prev) =>
      nextReplyCancelled({ cancelled: prev, hasReply: !!replyTo, hasDraft: hasComposerDraft })
    );
  }, [hasComposerDraft, replyTo]);
  const setAttachments = useCallback(
    (update: (prev: ComposerAttachment[]) => ComposerAttachment[]) =>
      setAllAttachments((all) => {
        const next = update(all[draftKey] ?? EMPTY_ATTACHMENTS);
        const copy = { ...all };
        if (next.length > 0) copy[draftKey] = next;
        else delete copy[draftKey];
        return copy;
      }),
    [draftKey, setAllAttachments]
  );
  const sendTyping = useCallback(
    (typing: boolean) => {
      if (!typingIndicators || threadId) return;
      if (typing === isTypingRef.current) return;
      isTypingRef.current = typing;
      getTimeline()
        .then((timeline) => timeline.setTyping(typing))
        .catch(() => {});
    },
    [getTimeline, threadId, typingIndicators]
  );

  useEffect(() => {
    return () => {
      if (isTypingRef.current) {
        isTypingRef.current = false;
        getTimeline()
          .then((timeline) => timeline.setTyping(false))
          .catch(() => {});
      }
    };
  }, [getTimeline]);

  useEffect(() => {
    if (replyTo) {
      ReactEditor.focus(editor);
    }
  }, [replyTo, editor]);

  useEffect(() => {
    if (mentionInsert?.composerKey !== draftKey) return;
    const mentionNode: MentionElement = {
      type: 'mention',
      userId: mentionInsert.userId,
      displayName: mentionInsert.displayName,
      children: [{ text: '' }],
    };
    ReactEditor.focus(editor);
    Transforms.insertNodes(editor, mentionNode);
    Transforms.move(editor, { unit: 'offset' });
    Transforms.insertText(editor, ' ');
    setMentionInsert(null);
  }, [mentionInsert, draftKey, editor, setMentionInsert]);

  const handleEditorChange = useCallback(
    (value: Descendant[]) => {
      handleRichChange(value);
      drafts.set(draftKey, value);
      sendTyping(true);
      if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
      typingTimerRef.current = setTimeout(() => sendTyping(false), 4000);
    },
    [handleRichChange, sendTyping, drafts, draftKey]
  );

  const sendingRef = useRef(false);

  const sendAsGallery = useAtomValue(sendAsGalleryAtom);
  const compressTargetOf = useCallback(
    (a: ComposerAttachment) =>
      qualityTarget(
        getAttachmentQuality(a.id) ?? defaultQuality(a.file),
        videoPrefs,
        maxUploadBytes
      ),
    [defaultQuality, videoPrefs, maxUploadBytes]
  );

  /** What has to happen to a file before it is uploaded, when something does */
  const prepareFor = useCallback(
    (a: ComposerAttachment): OutgoingFile['prepare'] => {
      const target = compressTargetOf(a);
      if (target && a.file.type.startsWith('video/')) {
        return async (signal, onProgress) => {
          try {
            return await compressVideo(a.file, { target, onProgress, signal });
          } catch (err) {
            // A cancel ends this send; any other failure sends the video as it was picked.
            if (signal.aborted) throw err;
            toast.error(t('composer.compressFailed'));
            return a.file;
          }
        };
      }
      if (!willProcessImage(a.file, imageOptions)) return undefined;
      return async () => {
        try {
          return await prepareImage(a.file, imageOptions);
        } catch {
          // Sending the photo as it is would defeat removing what is in it; a resize can be skipped.
          if (imageOptions.stripMetadata) throw new Error(t('composer.photoPrepareFailed'));
          return a.file;
        }
      };
    },
    [compressTargetOf, imageOptions, toast, t]
  );

  /** Moves the attachments, with the text sent along, out of the composer and into the chat. */
  const sendAttachments = useCallback(
    (text: TextMessage | null, restoreText: () => void): void => {
      if (attachments.length === 0) return;
      sendWithFiles(
        {
          key: draftKey,
          text,
          replyTo,
          files: attachments.map((a) => ({
            id: a.id,
            file: a.file,
            previewUrl: a.previewUrl,
            caption: a.caption.trim(),
            spoiler: a.spoiler,
            prepare: prepareFor(a),
          })),
        },
        planParts(attachments, text, replyTo, sendAsGallery),
        {
          getTimeline,
          myId,
          checkFile: (file) => {
            // The original was let through only because it was going to be re-encoded.
            if (file.size > maxUploadBytes) {
              throw new Error(
                t('attachment.fileTooLarge', { limit: formatFileSize(maxUploadBytes) })
              );
            }
          },
          restoreText,
        }
      );
      const sent = new Set(attachments.map((a) => a.id));
      sent.forEach((id) => setAttachmentQuality(id, undefined));
      setAttachments((prev) => prev.filter((a) => !sent.has(a.id)));
      if (replyTo) onClearReply();
    },
    [
      attachments,
      draftKey,
      replyTo,
      prepareFor,
      sendAsGallery,
      getTimeline,
      myId,
      maxUploadBytes,
      t,
      setAttachments,
      onClearReply,
    ]
  );

  /** Sent before the room was loaded, so before it was known whether to encrypt it */
  const [queuedSend, setQueuedSend] = useState<{ roomId: string; text: string } | null>(null);

  const sendMessage = useCallback(async () => {
    if (sendingRef.current) return;
    if (!encryptionKnown) {
      setQueuedSend({ roomId, text: toMarkdown(editorValue).markdown });
      return;
    }
    sendingRef.current = true;
    // Kept so a command that fails can put the draft back; ordinary sends leave the box alone
    // until the timeline has accepted them.
    const draftValue = editorValue;
    const sentDraftKey = draftKey;
    let editorCleared = false;
    const clearDraft = () => {
      if (editorCleared) return;
      editorCleared = true;
      clearEditor();
      sendTyping(false);
      if (typingTimerRef.current) {
        clearTimeout(typingTimerRef.current);
        typingTimerRef.current = null;
      }
    };
    // The user may have started typing a new message while this one was still in flight: leave
    // that text alone instead of wiping it when the send resolves. A composer that has since
    // moved to another room or thread is left alone too, but the draft kept for the one it was
    // sent from is forgotten so the sent text does not come back.
    const clearDraftIfUnchanged = (sentText: string) => {
      if (draftKeyRef.current !== sentDraftKey) {
        forgetSentDraft(drafts, sentDraftKey, sentText);
        return;
      }
      if (toMarkdown(editor.children).markdown.trim() !== sentText) return;
      clearDraft();
    };
    const restoreDraft = () => {
      if (draftKeyRef.current !== sentDraftKey) {
        if (!drafts.has(sentDraftKey)) drafts.set(sentDraftKey, draftValue);
        return;
      }
      restoreEditorValue(draftValue);
      editorCleared = false;
    };
    // For text whose files were cancelled, unless something new was typed since
    const restoreText = () => {
      const typed = drafts.get(sentDraftKey);
      if (!typed || toMarkdown(typed).markdown.trim() === '') restoreDraft();
    };
    try {
      if (attachments.some((a) => a.oversized)) {
        toast.error(t('attachment.removeOversized', { limit: formatFileSize(maxUploadBytes) }));
        return;
      }
      if (isEmpty) {
        // Start the uploads only once the timeline is there: if it is missing, nothing was cleared.
        await getTimeline();
        clearDraftIfUnchanged('');
        sendAttachments(null, restoreText);
        return;
      }
      autocomplete.close();

      const { markdown } = toMarkdown(editorValue);
      const text = markdown.trim();
      if (!text) {
        await getTimeline();
        clearDraftIfUnchanged('');
        sendAttachments(null, restoreText);
        return;
      }

      try {
        const parsed = parseCommand(text);
        if (parsed) {
          const cmd = getCommandDefinition(parsed.command, integrationCommands);
          if (cmd) {
            // Commands act on the draft as it is and may insert their own text: clear first.
            clearDraft();
            const ctx: CommandContext = {
              client,
              roomId,
              threadId,
              replyTo,
              getTimeline,
              members: members ?? [],
              rooms,
              myId,
              editorValue,
              navigate,
              t,
              toast,
              confirm: (title: string, message: string, danger?: boolean) =>
                confirmDialog({ title, message, danger, confirmLabel: title }),
              placeCall: commandActions?.placeCall,
              joinVoice: commandActions?.joinVoice,
              hangup: commandActions?.hangup,
              callActive: callUi.phase === 'joined',
              markdown: markdownEnabled,
              setComposerText,
              openApiConfirm: (req) =>
                integrationLauncher.openApi(req.integrationId, req.actionId, req.args, req.args),
              openIntegrationWidget: (id) => integrationLauncher.openWidget(id),
            };
            try {
              await cmd.fn(parsed.args, ctx);
            } catch (cmdErr) {
              restoreDraft();
              editorCleared = false;
              const cmdContext: ErrorContext =
                parsed.command === 'invite'
                  ? 'invite'
                  : parsed.command === 'kick'
                    ? 'kick'
                    : parsed.command === 'ban'
                      ? 'ban'
                      : 'generic';
              void showErrorFrom(cmdErr, {
                title:
                  cmdContext === 'invite' ? t('errors.inviteTitle') : t('errors.actionFailedTitle'),
                context: cmdContext,
              });
            }
            if (replyTo) onClearReply();
            return;
          }
          // Not a known command: fall through and send as literal text.
        }

        // A message that is just a GIPHY / KLIPY link goes out as the GIF itself (once the user
        // has agreed to contact the GIF services); if it can't be fetched it is sent as the link.
        const gifLink = attachments.length === 0 ? parseGifLink(text) : null;
        if (gifLink && hasGifConsent(gifLink.provider)) {
          try {
            const gif = await resolveGifLink(gifLink);
            if (gif) {
              await sendGif(gif, {
                client,
                timeline: await getTimeline(),
                isEncrypted,
                threadId,
                replyTo,
              });
              clearDraftIfUnchanged(text);
              if (replyTo) onClearReply();
              onSent?.();
              return;
            }
          } catch {
            // Couldn't fetch it: send the link as ordinary text below.
          }
        }

        const withEmoji = emoticonsToEmoji ? replaceEmoticonsInValue(editorValue) : editorValue;
        const built = buildTextContent(
          markdownEnabled ? applyInlineMarkdown(withEmoji) : withEmoji,
          {
            forceFormatted: !!replyTo,
            myId,
          }
        );
        const message = textMessageFrom('text', built);
        if (attachments.length > 0) {
          // As with the plain-files case, the timeline must exist before the draft is cleared.
          await getTimeline();
          clearDraftIfUnchanged(text);
          sendAttachments(message, restoreText);
          onSent?.();
          return;
        }
        const timeline = await getTimeline();
        await sendTextMessage(timeline, message, {
          replyTo,
          myId,
          linkPreview: linkPreviewChoiceFor(message.body),
        });
        resetLinkPreview();
        clearDraftIfUnchanged(text);
        if (replyTo) onClearReply();
        onSent?.();
      } catch (err) {
        if (editorCleared) restoreDraft();
        toast.error(t('timeline.sendFailed', { error: getErrorMessage(err, 'post') }));
      }
    } finally {
      sendingRef.current = false;
    }
  }, [
    emoticonsToEmoji,
    attachments,
    sendAttachments,
    maxUploadBytes,
    isEmpty,
    editorValue,
    markdownEnabled,
    autocomplete,
    clearEditor,
    sendTyping,
    client,
    roomId,
    threadId,
    getTimeline,
    members,
    rooms,
    myId,
    replyTo,
    onClearReply,
    onSent,
    linkPreviewChoiceFor,
    resetLinkPreview,
    t,
    toast,
    confirmDialog,
    showErrorFrom,
    commandActions,
    callUi,
    navigate,
    encryptionKnown,
    isEncrypted,
    integrationCommands,
    integrationLauncher,
    setComposerText,
    editor,
    restoreEditorValue,
    drafts,
    draftKey,
  ]);

  useEffect(() => {
    if (!queuedSend) return undefined;
    if (queuedSend.roomId !== roomId) {
      setQueuedSend(null);
      return undefined;
    }
    if (encryptionKnown) {
      setQueuedSend(null);
      // Edited since: it is a draft again
      if (toMarkdown(editorValue).markdown === queuedSend.text) void sendMessage();
      return undefined;
    }
    const timer = setTimeout(() => {
      setQueuedSend(null);
      toast.error(t('common.somethingWentWrong'));
    }, QUEUED_SEND_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [queuedSend, roomId, encryptionKnown, editorValue, sendMessage, toast, t]);

  const scheduleSend = useCallback(
    async (delayMs: number) => {
      if (!encryptionKnown) throw new Error(t('common.somethingWentWrong'));
      const text = toMarkdown(editorValue).markdown.trim();
      if (!text) throw new Error(t('composer.schedule.noDraft'));
      const parsed = parseCommand(text);
      if (parsed && getCommandDefinition(parsed.command, integrationCommands)) {
        throw new Error(t('composer.schedule.noCommands'));
      }
      const withEmoji = emoticonsToEmoji ? replaceEmoticonsInValue(editorValue) : editorValue;
      const built = buildTextContent(markdownEnabled ? applyInlineMarkdown(withEmoji) : withEmoji, {
        forceFormatted: !!replyTo,
        myId,
      });
      applyReplyMetadata(built.content, {
        replyTo,
        myId,
        mentionedUserIds: built.mentionedUserIds,
      });
      if (threadId) applyThreadRelation(built.content, threadId, replyTo);
      const scheduledDraftKey = draftKey;
      await scheduleMessage(client, roomId, built.content, delayMs);
      // The user may have typed a new draft meanwhile: only clear the text that was scheduled.
      if (draftKeyRef.current !== scheduledDraftKey) {
        forgetSentDraft(drafts, scheduledDraftKey, text);
        return;
      }
      if (toMarkdown(editor.children).markdown.trim() !== text) return;
      clearEditor();
      if (replyTo) onClearReply();
    },
    [
      editorValue,
      editor,
      emoticonsToEmoji,
      markdownEnabled,
      client,
      roomId,
      threadId,
      replyTo,
      myId,
      onClearReply,
      clearEditor,
      encryptionKnown,
      t,
      integrationCommands,
      drafts,
      draftKey,
    ]
  );

  const handleEditorKeyDown = useCallback(
    (e: KeyboardEvent<HTMLDivElement>) => {
      if (handleRichKeyDown(e)) return;
      if (e.key === 'Escape') {
        // A menu, picker or dialog above the composer takes this press (its window layer
        // closes it); only then does Escape reach the reply target. Cancelling keeps the
        // draft and shows the reply-cancelled notice until it is sent.
        const action = replyEscapeAction({
          key: e.key,
          isComposing: e.nativeEvent.isComposing,
          defaultPrevented: e.defaultPrevented,
          hasReply: !!replyTo,
          hasEscapeLayer: hasEscapeLayer(window),
        });
        if (action === 'cancel-reply') {
          e.preventDefault();
          cancelReply();
        }
        return;
      }
      const plain = !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey;
      if (e.key === 'ArrowUp' && plain && isEmpty && attachments.length === 0) {
        const last = findAdjacentEditableMessage(client, roomId, threadId, null, 'previous');
        if (!last) return;
        e.preventDefault();
        setEditMessage(editStateFor(last, roomId, threadId));
      }
    },
    [
      handleRichKeyDown,
      replyTo,
      cancelReply,
      isEmpty,
      attachments.length,
      client,
      roomId,
      threadId,
      setEditMessage,
    ]
  );

  const addFilesToPreview = useCallback(
    (files: File[]) => {
      if (files.length === 0) return;
      const items = files.map((file) => {
        // A video or photo the settings will shrink is not too large: it is sent smaller.
        const shrinks = isProcessableImage(file) && imageOptions.maxSide !== null;
        const oversized =
          file.size > maxUploadBytes && defaultQuality(file) === 'original' && !shrinks;
        const previewUrl =
          file.type.startsWith('image/') ||
          file.type.startsWith('video/') ||
          file.type.startsWith('audio/')
            ? URL.createObjectURL(file)
            : '';
        return {
          id: crypto.randomUUID(),
          file,
          previewUrl,
          oversized,
          caption: '',
          spoiler: false,
        };
      });
      setAttachments((prev) => [...prev, ...items]);
      for (const item of items) {
        // The original is uploaded in the background as soon as it is attached. A video that is
        // re-encoded on send has no use for that, and a photo that is to lose its metadata must
        // never be uploaded as it is.
        if (
          !item.oversized &&
          defaultQuality(item.file) === 'original' &&
          !willProcessImage(item.file, imageOptions)
        ) {
          void startAttachmentUpload(item.id, item.file, getTimeline);
        }
      }
      requestAnimationFrame(() => ReactEditor.focus(editor));
    },
    [maxUploadBytes, defaultQuality, imageOptions, setAttachments, editor, getTimeline]
  );

  const focusRequest = useAtomValue(composerFocusRequestAtom);
  useEffect(() => {
    if (focusRequest?.key !== draftKey) return;
    requestAnimationFrame(() => {
      try {
        Transforms.select(editor, Editor.end(editor, []));
        ReactEditor.focus(editor);
      } catch {
        // editor not mounted
      }
    });
  }, [focusRequest, draftKey, editor]);

  // Landing in a room or DM, or coming back to the window (restored, or tabbed back in), puts the
  // cursor in the message box. Skipped on touch devices, where it would raise the keyboard, and when
  // focus is already in a field or dialog on purpose; a room-list button or the page itself does not
  // count as that, so clicking through rooms keeps typing one click away.
  useEffect(() => {
    if (window.matchMedia('(pointer: coarse)').matches) return undefined;
    const focusIfIdle = () => {
      const active = document.activeElement;
      if (
        active?.closest(
          'input, textarea, select, [contenteditable="true"], [role="dialog"], [role="menu"]'
        )
      ) {
        return;
      }
      try {
        const node = ReactEditor.toDOMNode(editor, editor);
        if (!node.isConnected || node.getClientRects().length === 0) return;
        ReactEditor.focus(editor);
      } catch {
        // editor not mounted
      }
    };
    const frame = requestAnimationFrame(focusIfIdle);
    window.addEventListener('focus', focusIfIdle);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('focus', focusIfIdle);
    };
  }, [editor, draftKey]);

  const removeAttachment = useCallback(
    (id: string) => {
      cancelAttachmentUpload(id);
      setAttachmentQuality(id, undefined);
      setAttachments((prev) => {
        const item = prev.find((a) => a.id === id);
        if (item) revokeAttachment(item);
        return prev.filter((a) => a.id !== id);
      });
    },
    [setAttachments]
  );

  const setVideoQuality = useCallback<ComposerState['setVideoQuality']>(
    (id, quality) => {
      setAttachmentQuality(id, quality);
      const item = attachments.find((a) => a.id === id);
      // A video over the server limit can't be sent as it is, but can once it is re-encoded.
      const oversized = !!item && quality === 'original' && item.file.size > maxUploadBytes;
      setAttachments((prev) => prev.map((a) => (a.id === id ? { ...a, oversized } : a)));
      if (quality !== 'original') {
        cancelAttachmentUpload(id);
        return;
      }
      if (item && !oversized) void startAttachmentUpload(id, item.file, getTimeline);
    },
    [attachments, getTimeline, maxUploadBytes, setAttachments]
  );

  const updateAttachment = useCallback<ComposerState['updateAttachment']>(
    (id, { name, ...patch }) =>
      setAttachments((prev) =>
        prev.map((a) => {
          if (a.id !== id) return a;
          const trimmed = name?.trim();
          const file =
            trimmed && trimmed !== a.file.name
              ? new File([a.file], trimmed, {
                  type: a.file.type,
                  lastModified: a.file.lastModified,
                })
              : a.file;
          return { ...a, ...patch, file };
        })
      ),
    [setAttachments]
  );

  useEffect(() => {
    if (!droppedFile || droppedFile.length === 0) return;
    addFilesToPreview(droppedFile);
    onDroppedFileConsumed?.();
  }, [droppedFile, addFilesToPreview, onDroppedFileConsumed]);

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files) addFilesToPreview(Array.from(e.target.files));
    e.target.value = '';
  };

  const handlePaste = useCallback(
    (e: ClipboardEvent<HTMLDivElement>) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      const files: File[] = [];
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item.kind !== 'file') continue;
        const file = item.getAsFile();
        if (file) files.push(file);
      }
      if (files.length > 0) {
        e.preventDefault();
        addFilesToPreview(files);
        return;
      }
      const readNative = window.desktopAPI?.readClipboardFiles;
      if (!readNative) return;
      const data = e.clipboardData;
      const text = data.getData('text/plain');
      const lines = text.split(/\r?\n/).filter((line) => line.trim());
      // Only a real file drag/copy: typed text such as "/etc/hosts" must not read the clipboard
      const looksLikeFiles =
        /^file:\/\//m.test(data.getData('text/uri-list')) ||
        data.types.some((type) => type.startsWith('image/')) ||
        lines.length === 0;
      if (!looksLikeFiles) return;
      e.preventDefault();
      void readNative()
        .catch(() => [])
        .then((nativeFiles) => {
          if (nativeFiles.length > 0) addFilesToPreview(nativeFiles);
          else if (text) {
            const replay = new DataTransfer();
            replay.setData('text/plain', text);
            editor.insertData(replay);
          }
        });
    },
    [addFilesToPreview, editor]
  );

  return {
    editor,
    editorValue,
    fileInputRef,
    composerWrapRef,
    toolbar,
    autocomplete,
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
    draftText,
    cancelReply,
    replyCancelledNotice,
    dismissReplyCancelledNotice,
    integrationOwner,
    isEmpty,
    linkPreview,
    attachments,
    removeAttachment,
    updateAttachment,
    setVideoQuality,
  };
}
