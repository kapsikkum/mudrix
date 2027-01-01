import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import { useSetAtom } from 'jotai';
import type { SpaceUpgrade, SpaceUpgradeInfo } from '@mudrix/core';
import { queryKeys, useClient } from '@/app/data';
import { spaceSettingsRoomIdAtom } from '@/app/store/atoms';
import { useConfirm } from '@/app/hooks/useConfirm';
import { useToast } from '@/app/hooks/useToast';
import { getErrorMessage } from '@/util/error';
import { errorCodeOf, upgradeWarning } from './upgradeText';

/** Everything people can do about a space's upgrade, each asking first where it can't be undone */
export function useSpaceUpgrade(spaceId: string) {
  const { t } = useTranslation();
  const client = useClient();
  const queryClient = useQueryClient();
  const confirmDialog = useConfirm();
  const toast = useToast();
  const setSpaceSettings = useSetAtom(spaceSettingsRoomIdAtom);
  const [busy, setBusy] = useState(false);

  const run = async (action: () => Promise<void>, onError: (error: unknown) => string) => {
    setBusy(true);
    try {
      await action();
    } catch (err) {
      toast.error(onError(err));
    } finally {
      setBusy(false);
      void queryClient.invalidateQueries({ queryKey: queryKeys.spaceUpgrade() });
    }
  };
  const commonError = (err: unknown) => t('common.error', { error: getErrorMessage(err) });
  const upgradeError = (err: unknown) => {
    const code = errorCodeOf(err);
    if (code === 'spaceUpgradeRunning') return t('space.upgrade.errorRunning');
    if (code === 'spaceAlreadyUpgraded') return t('space.upgrade.errorUpgraded');
    return t('space.upgrade.stopped', { error: getErrorMessage(err) });
  };

  const sendInvites = (newSpaceId: string) =>
    run(async () => {
      const failed = await client.inviteFromUpgradedSpace(newSpaceId);
      if (failed > 0) toast.warning(t('space.upgrade.inviteFailed', { number: failed }));
      else toast.success(t('space.upgrade.invited'));
    }, commonError);

  const report = async (result: SpaceUpgrade) => {
    const missing = [
      result.notMoved.length > 0 &&
        t('space.upgrade.notMoved', { names: result.notMoved.join(', ') }),
      result.outOfReach.length > 0 &&
        t('space.upgrade.outOfReach', { names: result.outOfReach.join(', ') }),
      !result.finished && t('space.upgrade.finishing'),
    ].filter((line) => line !== false);
    if (missing.length > 0) {
      await confirmDialog({
        title: t('space.upgrade.incomplete'),
        message: missing.join('\n\n'),
        alert: true,
      });
    } else {
      toast.success(t('space.upgrade.done'));
    }
    if (result.toInvite === 0) return;
    const invite = await confirmDialog({
      title: t('space.upgrade.inviteTitle'),
      message: t('space.upgrade.invite', { number: result.toInvite }),
      confirmLabel: t('space.upgrade.inviteAction'),
    });
    if (invite) await sendInvites(result.roomId);
  };

  const runUpgrade = (version: string | null) =>
    run(async () => {
      const result = await client.upgradeSpace(spaceId, version);
      // The settings that are open belong to the space that was just closed
      setSpaceSettings((open) => (open === spaceId ? null : open));
      void report(result);
    }, upgradeError);

  return {
    busy,
    upgrade: async (name: string, info: SpaceUpgradeInfo, version: string) => {
      const chosen = info.versions.find((v) => v.version === version);
      if (!chosen) return;
      const confirmed = await confirmDialog({
        title: t('space.upgrade.confirmTitle', { name, version }),
        message: upgradeWarning(t, info, chosen),
        confirmLabel: t('space.upgrade.title'),
        danger: true,
      });
      if (confirmed) await runUpgrade(version);
    },
    resume: () => runUpgrade(null),
    discard: async () => {
      const confirmed = await confirmDialog({
        title: t('space.upgrade.discard'),
        message: t('space.upgrade.discardConfirm'),
        confirmLabel: t('space.upgrade.discard'),
        cancelLabel: t('common.close'),
        danger: true,
      });
      if (confirmed) await run(() => client.discardSpaceUpgrade(spaceId), upgradeError);
    },
    leaveCopy: () => run(() => client.discardSpaceUpgrade(spaceId), commonError),
    join: () =>
      run(
        async () => {
          await client.joinUpgradedRoom(spaceId);
        },
        (err) => t('common.joinFailed', { error: getErrorMessage(err) })
      ),
    invite: () => sendInvites(spaceId),
  };
}
