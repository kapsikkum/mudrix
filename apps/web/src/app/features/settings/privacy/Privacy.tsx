import { useRef, useState } from 'react';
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
import { useConfirm } from '@/app/hooks/useConfirm';
import { useFriendRequestsOpen, useFriendsState } from '@/app/features/inbox/useFriends';
import {
  FRIEND_REQUESTS_ACCOUNT_DATA_TYPE,
  friendRequestSwitchOpen,
  requestsDeclinedOnClose,
  valueForClient,
  type ClientSnapshot,
} from '@/app/features/inbox/friendRequests';
import { createActionGuard, type ActionGuard } from '@/app/features/inbox/actionGuard';
import { useAccountData } from '@/app/data';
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
        <InvitePrivacyToggles />
        <p className={css.settingNote}>{t('settings.privacy.friendRequestsPrivacyNote')}</p>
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

/**
 * "Block all invites" and the friend-requests switch, shown together because they interact:
 * the switch is the underlying choice, and either it or block-all being off closes requests
 * (the core's effective state). The friend toggle therefore shows the switch itself (read
 * from its account data), not the combined state — showing the combined state here made the
 * toggle snap back off, unexplained, whenever block-all was on. While block-all is on, the
 * description says requests are blocked by it, and the switch can still be set for when
 * block-all is lifted. Both toggles stay disabled until the friends list and the combined
 * state have loaded: the warning counts below are only honest once the list is known.
 */
function InvitePrivacyToggles() {
  const { t } = useTranslation();
  const toast = useToast();
  const confirmDialog = useConfirm();
  const client = getMatrixClientOrNull();
  const { supported, blocked, setBlocked } = useInviteBlocking(client);
  const effectiveOpen = useFriendRequestsOpen(client);
  const switchContent = useAccountData<{ open?: unknown }>(FRIEND_REQUESTS_ACCOUNT_DATA_TYPE);
  const switchOpen = friendRequestSwitchOpen(switchContent);
  const { friends, loaded: friendsLoaded } = useFriendsState(client);
  // Optimistic toggle positions and the busy marker, tagged with the client they belong to:
  // after an account switch they read as absent in that very render instead of lending the
  // previous account's half-finished write to this one.
  const [pendingSwitch, setPendingSwitch] = useState<ClientSnapshot<boolean> | null>(null);
  const [pendingBlock, setPendingBlock] = useState<ClientSnapshot<boolean> | null>(null);
  const [busyToggle, setBusyToggle] = useState<ClientSnapshot<string> | null>(null);
  // One guard for both toggles, claimed synchronously before any confirmation: while one
  // toggle is confirming or writing, the other cannot open its own confirm over it (the
  // confirm dialog replaces a waiting one) or race its account-data write and reconcile.
  const guardRef = useRef<ActionGuard | null>(null);
  if (guardRef.current === null) guardRef.current = createActionGuard();
  const clientRef = useRef(client);
  clientRef.current = client;

  if (!client) return null;

  const loading = !friendsLoaded || effectiveOpen === null;
  // Only the requests closing actually declines: crossed ones stay valid (see
  // `requestsDeclinedOnClose`), so they must not inflate the warning.
  const waiting = friendsLoaded ? requestsDeclinedOnClose(friends) : null;
  const busy = valueForClient(busyToggle, client) !== null;
  // What the friend toggle shows: the underlying switch. When block-all is off the combined
  // value equals it and is fresher (the core re-reads account data on write), so prefer it;
  // when block-all is on the combined value is always closed, so the account-data switch is
  // the only honest thing to show.
  const shownSwitchOpen = blocked ? switchOpen : (effectiveOpen ?? switchOpen);

  const confirmDecliningWaiting = async (titleKey: string, bodyKey: string): Promise<boolean> => {
    if (waiting === null || waiting === 0) return true;
    return confirmDialog({
      title: t(titleKey),
      message: t(bodyKey, { count: waiting }),
      confirmLabel: t('common.confirm'),
      danger: true,
    });
  };

  /**
   * Runs one toggle end to end under the shared guard: claimed before the confirmation, held
   * through the write, released only by this run. An account switch while the dialog is open
   * aborts before the write, and a write failing after a switch raises no toast for the
   * account now on screen (the write itself, already sent, still landed on the account it
   * started from; its snapshot is client-tagged, so it never shows for the new one).
   */
  const runToggle = async (options: {
    id: string;
    next: boolean;
    confirm: () => Promise<boolean>;
    setPending: (snapshot: ClientSnapshot<boolean> | null) => void;
    write: () => Promise<void>;
    failKey: string;
  }): Promise<void> => {
    if (!guardRef.current!.begin(options.id)) return;
    const runClient = client;
    setBusyToggle({ client: runClient, value: options.id });
    try {
      if (!(await options.confirm()) || clientRef.current !== runClient) return;
      options.setPending({ client: runClient, value: options.next });
      try {
        await options.write();
      } catch (err) {
        if (clientRef.current === runClient) {
          toast.error(t(options.failKey, { error: getErrorMessage(err) }));
        }
      }
    } finally {
      options.setPending(null);
      setBusyToggle(null);
      guardRef.current!.end(options.id);
    }
  };

  return (
    <>
      {supported && (
        <ToggleRow
          label={t('settings.privacy.blockInvites')}
          description={t('settings.privacy.blockInvitesNote')}
          checked={valueForClient(pendingBlock, client) ?? blocked}
          disabled={loading || busy}
          onChange={(next) =>
            runToggle({
              id: 'blockInvites',
              next,
              confirm: async () =>
                !next ||
                confirmDecliningWaiting(
                  'settings.privacy.blockInvitesConfirmTitle',
                  'settings.privacy.blockInvitesConfirmBody'
                ),
              setPending: setPendingBlock,
              write: () => setBlocked(next),
              failKey: 'settings.privacy.blockInvitesFailed',
            })
          }
        />
      )}
      <ToggleRow
        label={t('settings.privacy.friendRequests')}
        description={
          blocked
            ? t('settings.privacy.friendRequestsBlockedNote')
            : t('settings.privacy.friendRequestsNote')
        }
        checked={valueForClient(pendingSwitch, client) ?? shownSwitchOpen}
        disabled={loading || busy}
        onChange={(next) =>
          runToggle({
            id: 'friendRequests',
            next,
            confirm: async () =>
              next ||
              confirmDecliningWaiting(
                'settings.privacy.friendRequestsTurnOffTitle',
                'settings.privacy.friendRequestsTurnOffBody'
              ),
            setPending: setPendingSwitch,
            write: () => client.setFriendRequestsOpen(next),
            failKey: 'settings.privacy.friendRequestsFailed',
          })
        }
      />
    </>
  );
}
