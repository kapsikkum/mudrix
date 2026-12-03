import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useClient } from '@/app/data';
import { Button } from '@/app/components/Button';
import { Input } from '@/app/components/Input';
import { useToast } from '@/app/hooks/useToast';
import { useProfile } from '@/app/hooks/useProfile';
import { useSpaceNicknameSetter, useSpaceNicknames } from '@/app/hooks/useSpaceNicknames';
import { getErrorMessage } from '@/util/error';
import { MAX_NICKNAME_LENGTH } from '@/util/spaceNicknames';
import * as css from '@/app/components/Settings/Settings.css';

/** Your name in a space and all of its rooms, apart from your account profile. */
export function NicknameSection({ spaceId }: { spaceId: string }) {
  const { t } = useTranslation();
  const client = useClient();
  const toast = useToast();
  const { profile } = useProfile();
  const nicknames = useSpaceNicknames();
  const setNickname = useSpaceNicknameSetter(client);
  const current = nicknames[spaceId] ?? '';
  const [value, setValue] = useState(current);
  const [saving, setSaving] = useState(false);

  useEffect(() => setValue(current), [current]);

  const save = async (name: string) => {
    setSaving(true);
    try {
      const failed = await setNickname(spaceId, name.trim() || null);
      if (failed > 0) toast.error(t('room.nickname.someFailed', { count: failed }));
      else toast.success(t('room.nickname.saved'));
    } catch (err) {
      toast.error(getErrorMessage(err));
    } finally {
      setSaving(false);
    }
  };

  const dirty = value.trim() !== current;

  return (
    <div className={css.section}>
      <Input
        label={t('room.nickname.title')}
        helperText={t('room.nickname.spaceNote')}
        placeholder={profile?.displayName}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && dirty && !saving) void save(value);
        }}
        maxLength={MAX_NICKNAME_LENGTH}
      />
      {(dirty || current) && (
        <div className={css.actions}>
          {dirty && (
            <Button variant="primary" loading={saving} onClick={() => void save(value)}>
              {t('common.save')}
            </Button>
          )}
          {current && (
            <Button variant="secondary" disabled={saving} onClick={() => void save('')}>
              {t('room.nickname.reset')}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
