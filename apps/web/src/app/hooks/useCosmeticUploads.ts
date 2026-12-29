import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { MudrixClient } from '@mudrix/core';
import { useConfirm } from '@/app/hooks/useConfirm';
import { usePrompt } from '@/app/hooks/usePrompt';
import { useToast } from '@/app/hooks/useToast';
import type { CosmeticKind } from '@/util/cosmeticPacks';
import { getErrorMessage } from '@/util/error';
import {
  COSMETIC_MAX_MB,
  PersonalPackUnreadable,
  addCosmetic,
  changePersonalPack,
  checkCosmeticFile,
  removeCosmetic,
  renameCosmetic,
} from '@/util/personalPack';

export const COSMETIC_FILE_ACCEPT = 'image/png,image/apng,image/gif,image/webp';

const UPLOADED_KEYS: Record<CosmeticKind, string> = {
  decoration: 'profile.cosmetics.uploadedDecoration',
  effect: 'profile.cosmetics.uploadedEffect',
  nameplate: 'profile.cosmetics.uploadedNameplate',
  profile_frame: 'profile.cosmetics.uploadedFrame',
};

/** Uploading, renaming and deleting your own cosmetics of one kind, each telling how it went */
export function useCosmeticUploads(client: MudrixClient | null, kind: CosmeticKind) {
  const { t } = useTranslation();
  const toast = useToast();
  const confirm = useConfirm();
  const prompt = usePrompt();
  const [uploading, setUploading] = useState(false);

  const showError = useCallback(
    (error: unknown) =>
      toast.error(
        error instanceof PersonalPackUnreadable
          ? t('settings.cosmetics.unreadable')
          : t('common.saveFailed', { error: getErrorMessage(error) })
      ),
    [toast, t]
  );

  /** Uploads the files as they are, so animations stay; returns the media URLs that made it */
  const upload = useCallback(
    async (files: File[]): Promise<string[]> => {
      if (!client || files.length === 0) return [];
      setUploading(true);
      const urls: string[] = [];
      let lastName = '';
      try {
        for (const file of files) {
          const bytes = new Uint8Array(await file.arrayBuffer());
          const checked = checkCosmeticFile(kind, bytes);
          if ('problem' in checked) {
            toast.error(
              checked.problem === 'tooLarge'
                ? t('profile.cosmetics.sizeLimit', { mb: COSMETIC_MAX_MB[kind] })
                : t('profile.cosmetics.unsupportedFormat')
            );
            continue;
          }
          const url = await client.uploadMedia(bytes, checked.mimetype);
          await changePersonalPack(client, (pack) =>
            addCosmetic(pack, kind, { url, fileName: file.name, mimetype: checked.mimetype })
          );
          urls.push(url);
          lastName = file.name.replace(/\.[^.]+$/, '');
        }
      } catch (error) {
        showError(error);
      } finally {
        setUploading(false);
      }
      if (urls.length === 1) toast.success(t(UPLOADED_KEYS[kind], { name: lastName }));
      else if (urls.length > 1) toast.success(t('settings.cosmetics.uploadsDone'));
      return urls;
    },
    [client, kind, toast, t, showError]
  );

  const rename = useCallback(
    async (url: string, name: string) => {
      if (!client) return;
      const next = (
        await prompt({ title: t('settings.cosmetics.renameTitle'), defaultValue: name })
      )?.trim();
      if (!next || next === name) return;
      try {
        await changePersonalPack(client, (pack) => renameCosmetic(pack, url, next));
      } catch (error) {
        showError(error);
      }
    },
    [client, prompt, t, showError]
  );

  /** Asks first; `beforeDelete` takes it off the profile, so a deleted one is never still worn */
  const remove = useCallback(
    async (url: string, name: string, beforeDelete?: () => Promise<unknown>): Promise<boolean> => {
      if (!client) return false;
      const sure = await confirm({
        title: t('settings.cosmetics.deleteTitle', { name }),
        message: t('settings.cosmetics.deleteBody'),
        confirmLabel: t('common.delete'),
        danger: true,
      });
      if (!sure) return false;
      try {
        await beforeDelete?.();
        await changePersonalPack(client, (pack) => removeCosmetic(pack, url));
        return true;
      } catch (error) {
        showError(error);
        return false;
      }
    },
    [client, confirm, t, showError]
  );

  return { uploading, upload, rename, remove, showError };
}
