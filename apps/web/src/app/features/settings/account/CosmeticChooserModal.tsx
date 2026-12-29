import { useRef } from 'react';
import type React from 'react';
import type { MudrixClient as MatrixClient } from '@mudrix/core';
import { useTranslation } from 'react-i18next';
import { UploadSimpleIcon } from '@phosphor-icons/react';
import { Modal } from '@/app/components/Modal';
import { Button } from '@/app/components/Button';
import { Input } from '@/app/components/Input';
import { Select } from '@/app/components/Select';
import { COSMETIC_FILE_ACCEPT, useCosmeticUploads } from '@/app/hooks/useCosmeticUploads';
import type { RoomPackSummary } from '@/app/hooks/useUserPacks';
import { FavoritePacksSelect } from '@/app/features/settings/emojis/SelectFavoritePacksModal';
import type { CosmeticKind } from '@/util/cosmeticPacks';
import * as css from './ProfileStyle.css';

/** Uploading in the chooser selects what was uploaded; deleting takes it off everywhere */
export function useCosmeticActions<T extends string | { url: string }>(
  client: MatrixClient | null,
  kind: CosmeticKind,
  current: T | string | null,
  onSelect: (value: string | null) => void,
  saved: { value: T | string | null | undefined; clear: () => Promise<unknown> }
) {
  const { uploading, upload, remove } = useCosmeticUploads(client, kind);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = '';
    const [url] = (await upload(files)).slice(-1);
    if (url) onSelect(url);
  };

  const handleDelete = async (url: string, name: string) => {
    const isAt = (value: T | string | null | undefined) =>
      (typeof value === 'object' ? value?.url : value) === url;
    if (!(await remove(url, name, isAt(saved.value) ? saved.clear : undefined))) return;
    if (isAt(current)) onSelect(null);
  };

  return { uploading, fileInputRef, handleUpload, handleDelete };
}

export function buildCosmeticCategories(
  packGroups: { category: string }[],
  myUploadsLabel: string,
  allLabel: string,
  builtinLabel: string
) {
  const packCategories = packGroups.map((p) => ({
    value: `pack:${p.category}`,
    label: p.category === 'My Uploads' ? myUploadsLabel : p.category,
  }));

  return [
    { value: 'all', label: allLabel },
    ...packCategories,
    { value: 'builtin', label: builtinLabel },
  ];
}

export interface CosmeticChooserModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  titleIcon: React.ReactNode;
  search: string;
  onSearchChange: (search: string) => void;
  searchPlaceholder: string;
  category: string;
  onCategoryChange: (category: string) => void;
  categories: { value: string; label: string }[];
  countLabel: string;
  fileInputRef: React.RefObject<HTMLInputElement | null>;
  onUploadFile: (e: React.ChangeEvent<HTMLInputElement>) => void;
  uploading: boolean;
  uploadButtonLabel: string;
  client: MatrixClient | null;
  favoritePacks: RoomPackSummary[];
  onSaveFavoritePacks: (packs: RoomPackSummary[]) => void;
  kind: CosmeticKind;
  hasOrphan?: boolean;
  gridClassName: string;
  children: React.ReactNode;
}

export function CosmeticChooserModal({
  open,
  onClose,
  title,
  titleIcon,
  search,
  onSearchChange,
  searchPlaceholder,
  category,
  onCategoryChange,
  categories,
  countLabel,
  fileInputRef,
  onUploadFile,
  uploading,
  uploadButtonLabel,
  client,
  favoritePacks,
  onSaveFavoritePacks,
  kind,
  hasOrphan,
  gridClassName,
  children,
}: CosmeticChooserModalProps) {
  const { t } = useTranslation();

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      titleIcon={titleIcon}
      size="lg"
      footer={
        <Button variant="primary" onClick={onClose}>
          {t('common.done')}
        </Button>
      }
    >
      <div className={css.modalFilterRow}>
        <div className={css.modalSearch}>
          <Input
            placeholder={searchPlaceholder}
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
          />
        </div>
        <div className={css.modalCategorySelect}>
          <Select value={category} onChange={onCategoryChange} options={categories} />
        </div>
        <span className={css.modalCount}>{countLabel}</span>
      </div>

      <div className={css.modalActionsRow}>
        <div className={css.modalButtons}>
          <input
            type="file"
            ref={fileInputRef}
            onChange={onUploadFile}
            accept={COSMETIC_FILE_ACCEPT}
            style={{ display: 'none' }}
          />
          <Button
            variant="secondary"
            size="sm"
            loading={uploading}
            onClick={() => fileInputRef.current?.click()}
          >
            <UploadSimpleIcon size={16} />
            {uploadButtonLabel}
          </Button>
          {client && (
            <FavoritePacksSelect
              client={client}
              current={favoritePacks}
              onSave={onSaveFavoritePacks}
              kind={kind}
            />
          )}
        </div>
      </div>
      {hasOrphan && <p className={css.note}>{t('profile.cosmetics.unsubscribedNote')}</p>}

      <div className={css.modalScrollArea}>
        <div className={gridClassName}>{children}</div>
      </div>
    </Modal>
  );
}
