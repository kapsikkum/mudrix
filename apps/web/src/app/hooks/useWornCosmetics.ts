import { useCallback, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { MudrixClient } from '@mudrix/core';
import {
  useExtendedProfile,
  useExtendedProfileMutations,
  useExtendedProfileSupport,
} from '@/app/hooks/useExtendedProfile';
import { useToast } from '@/app/hooks/useToast';
import { COSMETIC_KINDS, type CosmeticKind, type cosmeticValueOf } from '@/util/cosmeticPacks';
import { getErrorMessage } from '@/util/error';
import type { MudrixCosmetics } from '@/util/profileCosmetics';

type Worn = Pick<
  MudrixCosmetics,
  'avatarDecoration' | 'profileEffect' | 'nameplate' | 'profileFrame'
>;
export type CosmeticValue = ReturnType<typeof cosmeticValueOf>;

const FIELD = {
  decoration: 'avatarDecoration',
  effect: 'profileEffect',
  nameplate: 'nameplate',
  profile_frame: 'profileFrame',
} as const satisfies Record<CosmeticKind, keyof Worn>;

/**
 * What you wear, and changing it. A change shows at once and is saved behind it; when several
 * follow each other quickly, only the last of a kind is sent.
 */
export function useWornCosmetics(client: MudrixClient) {
  const { t } = useTranslation();
  const toast = useToast();
  const { supported, loading } = useExtendedProfileSupport(client);
  const { data: fields } = useExtendedProfile(client, client.userId(), { urgent: true });
  const { saveFields } = useExtendedProfileMutations(client);
  const [drafts, setDrafts] = useState<Partial<Worn>>({});
  const saving = useRef<Promise<unknown>>(Promise.resolve());
  const turns = useRef<Partial<Record<CosmeticKind, number>>>({});

  /** Resolves to whether it was saved; `null` takes off what is worn */
  const wear = useCallback(
    (kind: CosmeticKind, value: CosmeticValue | null): Promise<boolean> => {
      const turn = (turns.current[kind] ?? 0) + 1;
      turns.current[kind] = turn;
      const isLast = () => turns.current[kind] === turn;
      const update = { [FIELD[kind]]: value } as Partial<Worn>;
      setDrafts((prev) => ({ ...prev, ...update }));
      const save = async () => {
        if (!isLast()) return true;
        let saved = true;
        try {
          await saveFields(update);
        } catch (error) {
          saved = false;
          toast.error(t('common.saveFailed', { error: getErrorMessage(error) }));
        }
        if (isLast()) {
          setDrafts((prev) => {
            const next = { ...prev };
            delete next[FIELD[kind]];
            return next;
          });
        }
        return saved;
      };
      const next = saving.current.then(save);
      saving.current = next;
      return next;
    },
    [saveFields, toast, t]
  );

  const worn = { ...fields, ...drafts };
  const urls = Object.fromEntries(
    COSMETIC_KINDS.map((kind) => {
      const value = worn[FIELD[kind]] ?? null;
      return [kind, typeof value === 'object' && value !== null ? value.url : value];
    })
  ) as Record<CosmeticKind, string | null>;

  return { urls, drafts, wear, supported, loading };
}
