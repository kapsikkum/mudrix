import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSetAtom } from 'jotai';
import { settingsPageAtom } from '@/app/store/atoms';
import { Button } from '@/app/components/Button';
import { Select } from '@/app/components/Select';
import { getErrorMessage } from '@/util/error';
import type { AppPermission, PermissionChoice, PermissionChoices } from '@/util/permissionGate';
import * as css from '../Settings.css';
import * as desktopCss from '../desktop/DesktopSettings.css';
import * as ownCss from './Permissions.css';

const CHOICES: PermissionChoice[] = ['ask', 'allow', 'block'];

/** Desktop app: what Mudrix may use of this computer, and what the system itself holds back. */
export function Permissions() {
  const { t } = useTranslation();
  const api = window.desktopAPI;
  const setSettingsPage = useSetAtom(settingsPageAtom);
  const [choices, setChoices] = useState<PermissionChoices | null>(null);
  const [blocks, setBlocks] = useState<Partial<Record<AppPermission, boolean>>>({});
  const [error, setError] = useState<string | null>(null);
  // macOS gives web views no location
  const permissions: AppPermission[] =
    api?.getPlatform?.() === 'darwin'
      ? ['microphone', 'camera']
      : ['microphone', 'camera', 'location'];

  const load = useCallback(() => {
    api?.getSettings?.().then(
      (settings) => setChoices(settings.permissions),
      (reason: unknown) =>
        setError(t('settings.desktop.loadFailed', { error: getErrorMessage(reason) }))
    );
    api?.systemPermissionBlocks?.().then(setBlocks, () => {});
  }, [api, t]);

  useEffect(() => {
    load();
    // Back from the system's settings, or from a question asked elsewhere in the app
    window.addEventListener('focus', load);
    return () => window.removeEventListener('focus', load);
  }, [load]);

  const choose = (permission: AppPermission, choice: PermissionChoice) => {
    setError(null);
    setChoices((current) => current && { ...current, [permission]: choice });
    api?.setSettings?.({ permissions: { [permission]: choice } }).catch((reason: unknown) => {
      setError(t('settings.desktop.saveFailed', { error: getErrorMessage(reason) }));
      load();
    });
  };

  return (
    <div>
      <h2 className={css.panelTitle}>{t('settings.permissions.title')}</h2>
      <div className={css.section}>
        <p className={css.settingNote}>{t('settings.permissions.note')}</p>
        {!choices ? (
          !error && <p className={css.settingNote}>{t('common.loading')}</p>
        ) : (
          <>
            {permissions.map((permission) => (
              <div key={permission} className={css.settingRow}>
                <div className={css.settingInfo}>
                  <span className={css.settingLabel}>
                    {t(`settings.permissions.${permission}`)}
                  </span>
                  <span className={css.settingNote}>
                    {t(`settings.permissions.${permission}Note`)}
                  </span>
                  {blocks[permission] && (
                    <span className={ownCss.blocked}>
                      {t('settings.permissions.systemBlocks')}
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => void api?.openSystemPermission?.(permission)}
                      >
                        {t('settings.permissions.openSystem')}
                      </Button>
                    </span>
                  )}
                </div>
                <Select
                  aria-label={t(`settings.permissions.${permission}`)}
                  value={choices[permission]}
                  options={CHOICES.map((value) => ({
                    value,
                    label: t(`settings.permissions.${value}`),
                  }))}
                  onChange={(choice) => choose(permission, choice)}
                />
              </div>
            ))}
            <div className={css.settingRow}>
              <div className={css.settingInfo}>
                <span className={css.settingLabel}>{t('settings.notifications.title')}</span>
                <span className={css.settingNote}>
                  {t('settings.permissions.notificationsNote')}
                </span>
              </div>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setSettingsPage('notifications')}
              >
                {t('settings.permissions.openPage')}
              </Button>
            </div>
          </>
        )}
        {error && <p className={desktopCss.errorText}>{error}</p>}
      </div>
    </div>
  );
}
