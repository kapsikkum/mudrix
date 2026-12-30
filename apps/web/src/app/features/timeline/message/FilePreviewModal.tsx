import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowsOutSimpleIcon,
  CodeIcon,
  DownloadSimpleIcon,
  SpinnerGapIcon,
} from '@phosphor-icons/react';
import type { MediaSource, MudrixClient } from '@mudrix/core';
import { Button } from '@/app/components/Button';
import { Tooltip } from '@/app/components/Tooltip';
import { Modal } from '@/app/components/Modal';
import { formatFileSize } from '@/util/format';
import { markdownToHtml } from '@/util/markdownToHtml';
import { useDownloads } from '@/app/features/downloads/useDownloads';
import * as css from '../Timeline.css';

export type FilePreviewKind = 'pdf' | 'text';

const TEXT_EXT = /\.(md|markdown|txt|log|json|csv)$/i;
const MAX_TEXT_BYTES = 2 * 1024 * 1024;
// Above the lightbox and the other dialogs, so a preview opened from either sits on top.
const PREVIEW_Z_INDEX = 8200;
/** The five bytes every PDF starts with: "%PDF-". */
const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d] as const;

function hasPdfMagic(bytes: Uint8Array): boolean {
  return PDF_MAGIC.every((byte, i) => bytes[i] === byte);
}

/** Its images are never loaded, so their descriptions stand in for them instead of broken icons. */
function imagesToAltText(html: string): string {
  const template = document.createElement('template');
  template.innerHTML = html;
  template.content.querySelectorAll('img').forEach((img) => img.replaceWith(img.alt));
  return template.innerHTML;
}

/** Whether a text file is Markdown, so its preview can show it rendered. */
export function isMarkdownFile(filename: string, mimetype?: string): boolean {
  const type = mimetype?.split(';')[0].trim().toLowerCase();
  return (
    type === 'text/markdown' || type === 'text/x-markdown' || /\.(md|markdown)$/i.test(filename)
  );
}

/** Which in-app preview, if any, suits an attachment. */
export function getFilePreviewKind(filename: string, mimetype?: string): FilePreviewKind | null {
  if (mimetype === 'application/pdf' || /\.pdf$/i.test(filename)) return 'pdf';
  if (TEXT_EXT.test(filename) || mimetype?.startsWith('text/')) return 'text';
  return null;
}

interface Props {
  /** The file as a blob URL, fetched when the preview opens (null when it is unavailable). */
  load: () => Promise<string | null>;
  filename: string;
  kind: FilePreviewKind;
  /** The attachment's declared type, used to spot Markdown sent without a .md name. */
  mimetype?: string;
  onClose: () => void;
}

type Preview =
  | { status: 'loading' }
  | { status: 'failed' }
  | { status: 'unsupported'; blob: Blob }
  | { status: 'pdf'; url: string }
  | { status: 'text'; text: string; markdown: boolean };

/**
 * Previews a PDF (browser viewer) or a text file without downloading it. Markdown is shown
 * rendered, with a button to switch to the raw text.
 */
export function FilePreviewModal({ load: loadSrc, filename, kind, mimetype, onClose }: Props) {
  const { t } = useTranslation();
  const { saveFile } = useDownloads();
  const [preview, setPreview] = useState<Preview>({ status: 'loading' });
  const [showRaw, setShowRaw] = useState(false);
  const markdown = kind === 'text' && isMarkdownFile(filename, mimetype);
  // The preview loads once per opening, not again when the caller passes a new function.
  const loadSrcRef = useRef(loadSrc);
  loadSrcRef.current = loadSrc;

  // The blob's MIME type comes from the uploader (server Content-Type), so a "PDF" served as
  // text/html would run script in the app origin. Check the actual bytes, then re-wrap them as
  // application/pdf and never hand the original blob URL to the iframe. A file that is not a
  // PDF at all is not previewed; its bytes are offered for download instead.
  useEffect(() => {
    let cancelled = false;
    let objectUrl: string | undefined;
    const load = async (): Promise<Preview> => {
      const src = await loadSrcRef.current();
      if (!src) return { status: 'failed' };
      const blob = await (await fetch(src)).blob();
      if (cancelled) return { status: 'loading' };
      if (kind === 'text') {
        const text = await blob.slice(0, MAX_TEXT_BYTES).text();
        return { status: 'text', text, markdown };
      }
      const head = new Uint8Array(await blob.slice(0, PDF_MAGIC.length).arrayBuffer());
      if (!hasPdfMagic(head)) return { status: 'unsupported', blob };
      if (cancelled) return { status: 'loading' };
      objectUrl = URL.createObjectURL(new Blob([blob], { type: 'application/pdf' }));
      return { status: 'pdf', url: objectUrl };
    };
    setPreview({ status: 'loading' });
    load().then(
      (next) => {
        if (!cancelled) setPreview(next);
      },
      () => {
        if (!cancelled) setPreview({ status: 'failed' });
      }
    );
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [kind, markdown]);

  // Rendered with the timeline's sanitiser and no allowed image origins, so the file's raw HTML
  // is cut down to the safe message subset and remote images are never fetched.
  const markdownHtml = useMemo(
    () =>
      preview.status === 'text' && preview.markdown
        ? imagesToAltText(markdownToHtml(preview.text, undefined, false))
        : '',
    [preview]
  );

  const footer =
    preview.status === 'text' && preview.markdown ? (
      <Button variant="secondary" size="md" onClick={() => setShowRaw((raw) => !raw)}>
        {showRaw ? t('timeline.filePreview.showFormatted') : t('timeline.filePreview.showRaw')}
      </Button>
    ) : undefined;

  return (
    <Modal
      open
      onClose={onClose}
      title={filename}
      size="lg"
      zIndex={PREVIEW_Z_INDEX}
      footer={footer}
    >
      {preview.status === 'pdf' ? (
        // No sandbox attribute: browsers refuse to start their PDF viewer in a sandboxed frame. The
        // type set above keeps the browser from ever reading the file as a page.
        <iframe src={preview.url} title={filename} className={css.filePreviewFrame} />
      ) : preview.status === 'text' && preview.markdown && !showRaw ? (
        <div
          className={css.filePreviewMarkdown}
          dangerouslySetInnerHTML={{ __html: markdownHtml }}
        />
      ) : preview.status === 'text' ? (
        <pre className={css.filePreviewText}>{preview.text}</pre>
      ) : preview.status === 'loading' ? (
        <div className={css.filePreviewNotice} role="status" aria-label={t('common.loading')}>
          <SpinnerGapIcon size={20} className="icon-spin" />
        </div>
      ) : (
        <div className={css.filePreviewNotice}>
          {t('timeline.filePreview.failed')}
          {preview.status === 'unsupported' && (
            <Button variant="secondary" onClick={() => void saveFile(preview.blob, filename)}>
              <DownloadSimpleIcon size={16} />
              {t('common.download')}
            </Button>
          )}
        </div>
      )}
    </Modal>
  );
}

/** Larger text files are shown as a plain file card instead of an inline preview. */
export const TEXT_CARD_MAX_BYTES = 5 * 1024 * 1024;
/** The card only shows the start of the file; the rest is one click away in the expanded view. */
const CARD_PREVIEW_BYTES = 64 * 1024;
/** Copy takes at most this much of a larger file. */
const MAX_CARD_CHARS = 200_000;

function decodeHead(bytes: Uint8Array): string {
  // stream: true drops a multi-byte character cut off by the byte limit instead of showing U+FFFD.
  return new TextDecoder('utf-8').decode(bytes, { stream: true });
}

/** Whether a file is shown as a text card (a small text file) rather than as a plain file row. */
export function isTextCardFile(filename: string, mimetype?: string, size?: number): boolean {
  return (
    getFilePreviewKind(filename, mimetype) === 'text' &&
    (size === undefined || size <= TEXT_CARD_MAX_BYTES)
  );
}

/**
 * Discord-style text file card: scrollable text, then a footer with name, size and actions.
 * Only the first 64 KB is read for the card, with a ranged request for an unencrypted file (an
 * encrypted one can only be decrypted whole, so it comes through `loadFull` and its cache).
 * The whole file is fetched the first time copy, expand or download is used.
 */
export function TextFileCard({
  client,
  source,
  filename,
  size,
  loadFull,
}: {
  client: MudrixClient;
  source: MediaSource;
  filename: string;
  size?: number;
  /** The whole file as a blob URL, cached by the caller; without it the core downloads it. */
  loadFull?: () => Promise<string | null>;
}) {
  const { t } = useTranslation();
  const { saveFile } = useDownloads();
  const [text, setText] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [copied, setCopied] = useState(false);
  const [fullSrc, setFullSrc] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const encrypted = 'file' in source;
  const sourceKey = 'url' in source ? source.url : String((source.file as { url?: unknown })?.url);

  const getFull = useCallback(async (): Promise<string | null> => {
    if (fullSrc) return fullSrc;
    let url: string | null;
    if (loadFull) {
      url = await loadFull();
    } else {
      const bytes = await client.media(source);
      url = URL.createObjectURL(
        new Blob([bytes as BlobPart], { type: 'application/octet-stream' })
      );
    }
    if (url) setFullSrc(url);
    return url;
    // The source is identified by its key: the object itself changes on every timeline update.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, fullSrc, loadFull, sourceKey]);

  useEffect(() => {
    let cancelled = false;
    const readHead = async (): Promise<Uint8Array> => {
      if (!encrypted) return client.mediaHead(source, CARD_PREVIEW_BYTES);
      const url = await getFull();
      if (!url) return new Uint8Array();
      const blob = await (await fetch(url)).blob();
      return new Uint8Array(await blob.slice(0, CARD_PREVIEW_BYTES).arrayBuffer());
    };
    readHead()
      .then((bytes) => {
        if (!cancelled) setText(decodeHead(bytes));
      })
      .catch(() => {
        if (!cancelled) setText('');
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, encrypted, sourceKey]);

  const withFull = async (action: (url: string) => void | Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try {
      const url = await getFull();
      if (url) await action(url);
    } catch {
      // the card keeps showing what it has
    } finally {
      setBusy(false);
    }
  };

  // The card only holds the start of the file, so copy takes the full text (capped).
  const handleCopy = () =>
    withFull(async (url) => {
      const value = await (await fetch(url)).text();
      await navigator.clipboard.writeText(value.slice(0, MAX_CARD_CHARS));
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });

  const handleDownload = () =>
    withFull(async (url) => {
      await saveFile(() => fetch(url).then((res) => res.blob()), filename);
    });

  return (
    <div className={css.textFileCard}>
      {text ? <pre className={css.textFileBody}>{text}</pre> : null}
      <div className={css.textFileFooter}>
        <span className={css.textFileInfo}>
          <span className={css.textFileName}>{filename}</span>
          {size !== undefined && <span className={css.textFileSize}>{formatFileSize(size)}</span>}
        </span>
        <span className={css.textFileActions}>
          <Tooltip content={copied ? t('common.copied') : t('common.copy')}>
            <button
              type="button"
              className={css.textFileAction}
              onClick={handleCopy}
              disabled={busy}
              aria-label={t('common.copy')}
            >
              <CodeIcon size={18} />
            </button>
          </Tooltip>
          <Tooltip content={t('common.expand')}>
            <button
              type="button"
              className={css.textFileAction}
              onClick={() => withFull(() => setExpanded(true))}
              disabled={busy}
              aria-label={t('common.expand')}
            >
              <ArrowsOutSimpleIcon size={18} />
            </button>
          </Tooltip>
          <Tooltip content={t('common.download')}>
            <button
              type="button"
              className={css.textFileAction}
              onClick={handleDownload}
              disabled={busy}
              aria-label={t('common.download')}
            >
              <DownloadSimpleIcon size={18} />
            </button>
          </Tooltip>
        </span>
      </div>
      {expanded && fullSrc && (
        <FilePreviewModal
          load={getFull}
          filename={filename}
          kind="text"
          onClose={() => setExpanded(false)}
        />
      )}
    </div>
  );
}
