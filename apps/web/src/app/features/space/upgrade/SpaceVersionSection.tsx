import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ArrowUpIcon, UserPlusIcon } from '@phosphor-icons/react';
import { useAllJoinedSpaces, useSpaceUpgradeInfo } from '@/app/data';
import { Button } from '@/app/components/Button';
import { Select } from '@/app/components/Select';
import * as css from '@/app/components/Settings/Settings.css';
import { SpaceUpgradeNotice } from './SpaceUpgradeNotice';
import { useSpaceUpgrade } from './useSpaceUpgrade';

/** The space's version, and upgrading it for those who may */
export function SpaceVersionSection({ spaceId }: { spaceId: string }) {
  const { t } = useTranslation();
  const { data: info } = useSpaceUpgradeInfo(spaceId);
  const space = useAllJoinedSpaces().find((s) => s.id === spaceId);
  const upgrade = useSpaceUpgrade(spaceId);
  const [chosen, setChosen] = useState<string | null>(null);

  if (!info) return null;
  const version =
    info.versions.find((v) => v.version === chosen) ?? info.versions.find((v) => v.recommended);

  return (
    <>
      <div className={css.divider} />

      <div className={css.section}>
        <h3 className={css.sectionTitle}>{t('space.upgrade.title')}</h3>

        {space?.upgrade && <SpaceUpgradeNotice spaceId={spaceId} inline />}

        <div className={css.settingRow}>
          <div className={css.settingInfo}>
            <span className={css.settingLabel}>
              {t('room.upgrade.currentVersion', { version: info.version })}
            </span>
            {version && !space?.upgrade && (
              <span className={css.settingNote}>{t('space.upgrade.note')}</span>
            )}
          </div>
        </div>

        {version && !space?.upgrade && (
          <>
            {info.versions.length > 1 && (
              <div className={css.settingRow}>
                <div className={css.settingInfo}>
                  <span className={css.settingLabel}>{t('space.upgrade.version')}</span>
                </div>
                <Select
                  aria-label={t('space.upgrade.version')}
                  value={version.version}
                  disabled={upgrade.busy}
                  options={info.versions.map((v) => ({
                    value: v.version,
                    label: v.recommended
                      ? t('space.upgrade.recommended', { version: v.version })
                      : v.version,
                  }))}
                  onChange={setChosen}
                />
              </div>
            )}
            <Button
              variant="secondary"
              loading={upgrade.busy}
              onClick={() => void upgrade.upgrade(space?.name ?? spaceId, info, version.version)}
            >
              <ArrowUpIcon size={14} />
              {t('space.upgrade.title')}
            </Button>
          </>
        )}

        {info.toInvite > 0 && (
          <div className={css.settingRow}>
            <div className={css.settingInfo}>
              <span className={css.settingNote}>
                {t('space.upgrade.invite', { number: info.toInvite })}
              </span>
            </div>
            <Button
              variant="secondary"
              loading={upgrade.busy}
              onClick={() => void upgrade.invite()}
            >
              <UserPlusIcon size={14} />
              {t('space.upgrade.inviteAction')}
            </Button>
          </div>
        )}
      </div>
    </>
  );
}
