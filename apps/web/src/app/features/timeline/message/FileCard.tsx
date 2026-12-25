import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  DownloadSimpleIcon,
  EyeIcon,
  FileIcon,
  FileTextIcon,
  MusicNoteIcon,
} from '@phosphor-icons/react';
import type { MediaInfo, MudrixClient } from '@mudrix/core';
import { Tooltip } from '@/app/components/Tooltip';
import { useContextMenuTrigger } from '@/app/hooks/useContextMenuTrigger';
import { formatFileSize } from '@/util/format';
import { FilePreviewModal, getFilePreviewKind } from './FilePreviewModal';
import { ItemActionButtons, actionMenuItems, type ItemAction } from './ItemActions';
import { useSaveMedia } from './useSaveMedia';
import * as css from '../Timeline.css';

interface FileCardProps {
  client: MudrixClient;
  media: MediaInfo;
  /** The whole file as a blob URL, for the preview */
  load: () => Promise<string | null>;
  className?: string;
  /** Shown after the size */
  note?: ReactNode;
  /** More buttons; the card then also has them all in a context menu */
  extraActions?: ItemAction[];
}

/** A file with its preview and download buttons. Nothing is fetched before one of them is used. */
export function FileCard({
  client,
  media,
  load,
  className = css.fileCard,
  note,
  extraActions,
}: FileCardProps) {
  const { t } = useTranslation();
  const [previewOpen, setPreviewOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const saveMedia = useSaveMedia(client);
  const filename = media.filename || 'file';
  const mimetype = media.mimetype ?? undefined;
  const size = typeof media.size === 'number' && media.size >= 0 ? media.size : undefined;
  const kind = getFilePreviewKind(filename, mimetype);
  const TypeIcon = mimetype?.startsWith('audio/') ? MusicNoteIcon : kind ? FileTextIcon : FileIcon;

  const handleDownload = async () => {
    if (saving) return;
    setSaving(true);
    await saveMedia(media);
    setSaving(false);
  };

  const actions: ItemAction[] = [
    ...(kind
      ? [
          {
            label: t('timeline.filePreview.open'),
            Icon: EyeIcon,
            onClick: () => setPreviewOpen(true),
          },
        ]
      : []),
    {
      label: t('common.download'),
      Icon: DownloadSimpleIcon,
      busy: saving,
      onClick: () => void handleDownload(),
    },
    ...(extraActions ?? []),
  ];
  const menu = useContextMenuTrigger(() => actionMenuItems(actions));

  return (
    <div className={className} {...(extraActions && menu)}>
      <span className={css.fileIcon}>
        <TypeIcon size={20} />
      </span>
      <span className={css.fileInfo}>
        <Tooltip content={filename} multiline>
          <span className={css.fileName}>{filename}</span>
        </Tooltip>
        {(size !== undefined || note) && (
          <span className={css.fileSize}>
            {size !== undefined && formatFileSize(size)}
            {size !== undefined && note && ' · '}
            {note}
          </span>
        )}
      </span>
      <ItemActionButtons actions={actions} />
      {kind && previewOpen && (
        <FilePreviewModal
          load={load}
          filename={filename}
          kind={kind}
          mimetype={mimetype}
          onClose={() => setPreviewOpen(false)}
        />
      )}
    </div>
  );
}
