import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAtom } from 'jotai';
import { useTranslation } from 'react-i18next';
import {
  typingIndicatorsAtom,
  sendReadReceiptsAtom,
  linkPreviewsAtom,
  showPresenceAtom,
  streamerModeAtom,
  showHomeserverSoftwareAtom,
  type LinkPreviews,
  type StreamerMode,
} from '@/app/store/atoms';
import { ToggleRow } from '@/app/components/Toggle';
import { Select } from '@/app/components/Select';
import { IgnoredUsers } from './IgnoredUsers';
import { useInviteBlocking } from '@/app/hooks/useInviteBlocking';
import { useToast } from '@/app/hooks/useToast';
import { getErrorMessage } from '@/util/error';
import { getMatrixClientOrNull } from '@/client/initMatrix';
import * as css from '../Settings.css';

const STREAMER_OPTIONS: Record<StreamerMode, string> = {
  off: 'settings.privacy.streamer.off',
  auto: 'settings.privacy.streamer.auto',
  on: 'settings.privacy.streamer.on',
};

const LINK_PREVIEW_OPTIONS: Record<LinkPreviews, string> = {
  off: 'settings.privacy.linkPreviewsOff',
  unencrypted: 'settings.privacy.linkPreviewsUnencrypted',
  all: 'settings.privacy.linkPreviewsAll',
};

export function Privacy() {
  const { t } = useTranslation();
  const [typingIndicators, setTypingIndicators] = useAtom(typingIndicatorsAtom);
  const [sendReadReceipts, setSendReadReceipts] = useAtom(sendReadReceiptsAtom);
  const [linkPreviews, setLinkPreviews] = useAtom(linkPreviewsAtom);
  const [showPresence, setShowPresence] = useAtom(showPresenceAtom);
  const [streamerMode, setStreamerMode] = useAtom(streamerModeAtom);
  const [showHomeserverSoftware, setShowHomeserverSoftware] = useAtom(showHomeserverSoftwareAtom);

  return (
    <div>
      <h2 className={css.panelTitle}>{t('settings.privacy.title')}</h2>

      <div className={css.section}>
        <h3 className={css.sectionTitle}>{t('settings.privacy.chat')}</h3>

        <ToggleRow
          label={t('settings.privacy.typingIndicators')}
          description={t('settings.privacy.typingIndicatorsNote')}
          checked={typingIndicators}
          onChange={setTypingIndicators}
        />
        <ToggleRow
          label={t('settings.privacy.sendReadReceipts')}
          description={t('settings.privacy.sendReadReceiptsNote')}
          checked={sendReadReceipts}
          onChange={setSendReadReceipts}
        />
        <div className={css.settingRow}>
          <div className={css.settingInfo}>
            <span className={css.settingLabel}>{t('settings.privacy.linkPreviews')}</span>
            <span className={css.settingNote}>{t('settings.privacy.linkPreviewsNote')}</span>
          </div>
          <Select
            aria-label={t('settings.privacy.linkPreviews')}
            value={linkPreviews}
            options={Object.entries(LINK_PREVIEW_OPTIONS).map(([option, labelKey]) => ({
              value: option,
              label: t(labelKey),
            }))}
            onChange={(v) => setLinkPreviews(v as LinkPreviews)}
          />
        </div>
      </div>

      <div className={css.divider} />

      <div className={css.section}>
        <h3 className={css.sectionTitle}>{t('settings.privacy.other')}</h3>

        <ToggleRow
          label={t('settings.privacy.showPresence')}
          description={t('settings.privacy.showPresenceNote')}
          checked={showPresence}
          onChange={setShowPresence}
        />
        <ToggleRow
          label={t('settings.privacy.showHomeserverSoftware')}
          description={t('settings.privacy.showHomeserverSoftwareNote')}
          checked={showHomeserverSoftware}
          onChange={setShowHomeserverSoftware}
        />
        <SyncSettingsToggle />
        <BlockInvitesToggle />
      </div>

      <div className={css.divider} />

      <div className={css.section}>
        <h3 className={css.sectionTitle}>{t('settings.privacy.streamer.title')}</h3>
        <div className={css.settingRow}>
          <div className={css.settingInfo}>
            <span className={css.settingLabel}>{t('settings.privacy.streamer.mode')}</span>
            <span className={css.settingNote}>{t('settings.privacy.streamer.note')}</span>
          </div>
          <Select
            aria-label={t('settings.privacy.streamer.mode')}
            value={streamerMode}
            options={Object.entries(STREAMER_OPTIONS).map(([option, labelKey]) => ({
              value: option,
              label: t(labelKey),
            }))}
            onChange={(v) => setStreamerMode(v as StreamerMode)}
          />
        </div>
      </div>

      <div className={css.divider} />

      <div className={css.section}>
        <h3 className={css.sectionTitle}>{t('settings.privacy.ignoredUsers')}</h3>
        <IgnoredUsers />
      </div>
    </div>
  );
}

function SyncSettingsToggle() {
  const { t } = useTranslation();
  const toast = useToast();
  const queryClient = useQueryClient();
  const client = getMatrixClientOrNull();
  const queryKey = ['settings-sync-enabled', client?.userId()];
  const { data: enabled } = useQuery({
    queryKey,
    queryFn: () => client!.settingsSyncEnabled(),
    enabled: !!client,
    staleTime: 0,
  });

  if (!client || enabled === undefined) return null;

  return (
    <ToggleRow
      label={t('settings.privacy.syncSettings')}
      description={t('settings.privacy.syncSettingsNote')}
      checked={enabled}
      onChange={async (next) => {
        queryClient.setQueryData(queryKey, next);
        try {
          await client.setSettingsSyncEnabled(next);
        } catch (err) {
          queryClient.setQueryData(queryKey, !next);
          toast.error(t('common.saveFailed', { error: getErrorMessage(err) }));
        }
      }}
    />
  );
}

function BlockInvitesToggle() {
  const { t } = useTranslation();
  const toast = useToast();
  const { supported, blocked, setBlocked } = useInviteBlocking(getMatrixClientOrNull());
  const [pending, setPending] = useState<boolean | null>(null);

  if (!supported) return null;

  return (
    <ToggleRow
      label={t('settings.privacy.blockInvites')}
      description={t('settings.privacy.blockInvitesNote')}
      checked={pending ?? blocked}
      onChange={async (next) => {
        setPending(next);
        try {
          await setBlocked(next);
        } catch (err) {
          toast.error(t('settings.privacy.blockInvitesFailed', { error: getErrorMessage(err) }));
        } finally {
          setPending(null);
        }
      }}
    />
  );
}
