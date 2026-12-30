import { useSyncExternalStore } from 'react';
import type { RoomTimeline, UploadedFile } from '@mudrix/core';
import { getErrorMessage } from '@/util/error';
import {
  cancelAttachmentUpload,
  forgetAttachmentUpload,
  getAttachmentUpload,
  startAttachmentUpload,
  subscribeAttachmentUpload,
  type PreparedAttachment,
} from './attachmentUploads';
import type { OutgoingPart } from './outgoingParts';
import {
  replyMentions,
  sendTextMessage,
  type ReplyTarget,
  type TextMessage,
} from './sendMessageContent';

export interface OutgoingFile {
  id: string;
  file: File;
  previewUrl: string;
  caption: string;
  spoiler: boolean;
  /**
   * Re-encodes a video or cleans a photo first; resolves to the file to upload. Missing for a file
   * that goes out as it is, which may be uploading already.
   */
  prepare?: (signal: AbortSignal, onProgress: (fraction: number) => void) => Promise<File>;
}

/** What was sent from a composer and is still uploading; shown in the chat until it is out. */
export interface OutgoingMessage {
  id: string;
  /** The room or thread it goes to (`composerDraftKey`) */
  key: string;
  createdAt: number;
  text: TextMessage | null;
  replyTo: ReplyTarget | null;
  /** The files that have not gone out yet */
  files: OutgoingFile[];
  phase: 'preparing' | 'uploading' | 'sending' | 'failed';
  /** Of everything in the message, 0 to 1; null while nothing is known */
  progress: number | null;
  error: string | null;
}

export interface OutboxContext {
  getTimeline: () => Promise<RoomTimeline>;
  myId: string;
  /** Throws when the prepared file can't be sent (it is too large) */
  checkFile: (file: File) => void;
  /** The text comes back to the composer when the message is cancelled */
  restoreText: () => void;
}

interface Job {
  message: OutgoingMessage;
  parts: OutgoingPart[];
  context: OutboxContext;
  controller: AbortController;
  /** What `prepare` made, so another try doesn't do it again */
  prepared: Map<string, File>;
}

const EMPTY: OutgoingMessage[] = [];
const jobs = new Map<string, Job>();
const lists = new Map<string, OutgoingMessage[]>();
const listeners = new Set<() => void>();

function publish(key: string): void {
  const list = [...jobs.values()].map((job) => job.message).filter((m) => m.key === key);
  if (list.length > 0) lists.set(key, list);
  else lists.delete(key);
  listeners.forEach((listener) => listener());
}

function update(job: Job, patch: Partial<OutgoingMessage>): void {
  if (jobs.get(job.message.id) !== job) return;
  job.message = { ...job.message, ...patch };
  publish(job.message.key);
}

function release(file: OutgoingFile): void {
  if (file.previewUrl) URL.revokeObjectURL(file.previewUrl);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getOutbox(key: string): OutgoingMessage[] {
  return lists.get(key) ?? EMPTY;
}

/** The messages of a room or thread that are still uploading, oldest first */
export function useOutbox(key: string): OutgoingMessage[] {
  return useSyncExternalStore(subscribe, () => getOutbox(key));
}

/** Whether leaving the page now would lose something that was sent */
export function useOutboxBusy(): boolean {
  return useSyncExternalStore(subscribe, () => jobs.size > 0);
}

/** One video at a time: encoding takes everything the device has */
let encoding: Promise<unknown> = Promise.resolve();

async function uploadFile(
  job: Job,
  item: OutgoingFile,
  report: (stage: 'preparing' | 'uploading', fraction: number) => void
): Promise<{ file: File; upload: PreparedAttachment }> {
  const { signal } = job.controller;
  let file = job.prepared.get(item.id) ?? item.file;
  if (item.prepare && !job.prepared.has(item.id)) {
    const { prepare } = item;
    // The original may be uploading already; it is not what gets sent.
    cancelAttachmentUpload(item.id);
    report('preparing', 0);
    const turn = encoding.then(() => {
      signal.throwIfAborted();
      // An earlier try may have made it by now
      return (
        job.prepared.get(item.id) ?? prepare(signal, (fraction) => report('preparing', fraction))
      );
    });
    encoding = turn.catch(() => {});
    file = await turn;
    job.prepared.set(item.id, file);
  }
  signal.throwIfAborted();
  job.context.checkFile(file);
  const result = startAttachmentUpload(item.id, file, job.context.getTimeline);
  const sync = () => report('uploading', getAttachmentUpload(item.id)?.progress ?? 0);
  sync();
  const unsubscribe = subscribeAttachmentUpload(item.id, sync);
  try {
    return { file, upload: await result };
  } finally {
    unsubscribe();
  }
}

function uploadedFile(
  item: OutgoingFile,
  { file, upload }: { file: File; upload: PreparedAttachment },
  part: Extract<OutgoingPart, { type: 'file' }> | null,
  myId: string
): UploadedFile {
  const isImage = file.type.startsWith('image/') && file.type !== 'image/svg+xml';
  const isVideo = file.type.startsWith('video/');
  const isMedia = isImage || isVideo;
  const replyTo = part?.replyTo ?? null;
  return {
    source: upload.source,
    size: upload.size,
    filename: file.name,
    mimetype: file.type || 'application/octet-stream',
    caption: part?.caption || null,
    captionHtml: part?.text?.html ?? null,
    mentions:
      part?.text || replyTo?.eventId
        ? replyMentions(
            { replyTo, myId, mentionedUserIds: part?.text?.mentionedUserIds ?? [] },
            part?.text?.roomMentioned ?? false
          )
        : null,
    width: isMedia ? (upload.width ?? null) : null,
    height: isMedia ? (upload.height ?? null) : null,
    durationMs: isVideo ? (upload.durationMs ?? null) : null,
    thumbnail: isMedia ? upload.thumbnail : null,
    blurhash: isMedia ? (upload.blurhash ?? null) : null,
    isAnimated: isImage ? (upload.isAnimated ?? false) : false,
    spoiler: item.spoiler && isMedia,
    replyTo: replyTo?.eventId ?? null,
    extraContent: part?.extraContent ?? null,
  };
}

async function sendPart(
  job: Job,
  part: OutgoingPart,
  uploads: Map<string, { file: File; upload: PreparedAttachment }>
): Promise<void> {
  const { getTimeline, myId } = job.context;
  const timeline = await getTimeline();
  const uploaded = (id: string, filePart: Extract<OutgoingPart, { type: 'file' }> | null) => {
    const item = job.message.files.find((f) => f.id === id);
    const upload = uploads.get(id);
    if (!item || !upload) throw new Error('A file of this message is missing');
    return uploadedFile(item, upload, filePart, myId);
  };
  if (part.type === 'text') {
    await sendTextMessage(timeline, part.text, { replyTo: part.replyTo, myId });
  } else if (part.type === 'file') {
    await timeline.sendUploaded(uploaded(part.fileId, part));
  } else {
    const { text, replyTo } = part;
    await timeline.sendGallery({
      items: part.fileIds.map((id) => uploaded(id, null)),
      caption: text?.body ?? null,
      captionHtml: text?.html ?? null,
      mentions:
        text || replyTo?.eventId
          ? replyMentions(
              { replyTo, myId, mentionedUserIds: text?.mentionedUserIds },
              text?.roomMentioned ?? false
            )
          : null,
      replyTo: replyTo?.eventId ?? null,
    });
  }
}

function partFiles(part: OutgoingPart): string[] {
  if (part.type === 'text') return [];
  return part.type === 'file' ? [part.fileId] : part.fileIds;
}

async function run(job: Job): Promise<void> {
  const { signal } = job.controller;
  const files = job.message.files;
  const total = files.reduce((sum, { file }) => sum + file.size, 0);
  const stages = new Map<string, { stage: 'preparing' | 'uploading'; fraction: number }>();
  // The other files go on after one has failed, but no longer say anything about the message
  let ended = false;
  const report = () => {
    if (ended) return;
    const uploading = [...stages.values()].some((s) => s.stage === 'uploading');
    // While a video is encoded that is what there is to wait for
    const preparing = files.find((f) => stages.get(f.id)?.stage === 'preparing');
    const loaded = files.reduce((sum, f) => {
      const state = stages.get(f.id);
      return sum + (state?.stage === 'uploading' ? state.fraction * f.file.size : 0);
    }, 0);
    if (preparing) {
      update(job, { phase: 'preparing', progress: stages.get(preparing.id)?.fraction ?? null });
    } else if (uploading) {
      update(job, { phase: 'uploading', progress: total > 0 ? loaded / total : null });
    }
  };
  try {
    const uploads = new Map(
      await Promise.all(
        files.map(async (item) => {
          const upload = await uploadFile(job, item, (stage, fraction) => {
            stages.set(item.id, { stage, fraction });
            report();
          });
          return [item.id, upload] as const;
        })
      )
    );
    update(job, { phase: 'sending', progress: 1 });
    while (job.parts.length > 0) {
      signal.throwIfAborted();
      const part = job.parts[0];
      await sendPart(job, part, uploads);
      // Out for good: another try after a later failure must not send it twice
      job.parts.shift();
      const sent = new Set(partFiles(part));
      job.message.files.filter((f) => sent.has(f.id)).forEach(release);
      sent.forEach(forgetAttachmentUpload);
      update(job, {
        files: job.message.files.filter((f) => !sent.has(f.id)),
        text: part.text ? null : job.message.text,
      });
    }
    jobs.delete(job.message.id);
    publish(job.message.key);
  } catch (error) {
    ended = true;
    if (signal.aborted) return;
    update(job, { phase: 'failed', progress: null, error: getErrorMessage(error) });
  }
}

/** Shows the message in the chat now and sends it once its files are uploaded. */
export function sendWithFiles(
  message: Pick<OutgoingMessage, 'key' | 'text' | 'replyTo' | 'files'>,
  parts: OutgoingPart[],
  context: OutboxContext
): void {
  const job: Job = {
    message: {
      ...message,
      id: crypto.randomUUID(),
      createdAt: Date.now(),
      phase: 'uploading',
      progress: null,
      error: null,
    },
    parts: [...parts],
    context,
    controller: new AbortController(),
    prepared: new Map(),
  };
  jobs.set(job.message.id, job);
  publish(job.message.key);
  void run(job);
}

export function retryOutgoing(id: string): void {
  const job = jobs.get(id);
  if (job?.message.phase !== 'failed') return;
  update(job, { phase: 'uploading', progress: null, error: null });
  void run(job);
}

function drop(job: Job): void {
  job.controller.abort(new DOMException('Upload cancelled', 'AbortError'));
  jobs.delete(job.message.id);
  for (const file of job.message.files) {
    cancelAttachmentUpload(file.id);
    release(file);
  }
  publish(job.message.key);
}

/** Drops the message; what is already out stays out. Its text goes back to the composer. */
export function cancelOutgoing(id: string): void {
  const job = jobs.get(id);
  // Being sent: there is nothing left to stop
  if (!job || job.message.phase === 'sending') return;
  drop(job);
  if (job.message.text) job.context.restoreText();
}

/** The account was switched or signed out: its uploads can't finish and aren't the next one's. */
export function clearOutbox(): void {
  [...jobs.values()].forEach(drop);
}
