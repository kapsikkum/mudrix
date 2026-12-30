import { atom, useAtomValue, useSetAtom } from 'jotai';
import { useCallback, useEffect, useState } from 'react';
import type { MudrixClient as MatrixClient } from '@mudrix/core';
import { ownCustomStatusAtom, statusMsgMapAtom, userIdAtom } from '@/app/store/atoms';
import type { CustomStatus } from '@/app/store/atoms';
import { useSyncReady } from '@/app/hooks/useSync';
import {
  fetchExtendedProfileFields,
  useExtendedProfileMutations,
} from '@/app/hooks/useExtendedProfile';
import {
  MAX_STATUS_TEXT_CHARS,
  PROFILE_STATUS_KEYS,
  statusWithLine,
  type ProfileStatus,
} from '@/util/profileCosmetics';

export const MAX_STATUS_LENGTH = MAX_STATUS_TEXT_CHARS;

export const customStatusDialogOpenAtom = atom(false);

export function isExpired(status: CustomStatus, now = Date.now()): boolean {
  return typeof status.expiresAt === 'number' && status.expiresAt <= now;
}

const profileSupport = new WeakMap<MatrixClient, Promise<boolean>>();
const statusWritable = new WeakMap<MatrixClient, Promise<boolean>>();

function supportsProfileFields(client: MatrixClient): Promise<boolean> {
  let support = profileSupport.get(client);
  if (!support) {
    support = client.supportsExtendedProfiles().catch(() => false);
    profileSupport.set(client, support);
  }
  return support;
}

function canWriteStatus(client: MatrixClient): Promise<boolean> {
  let writable = statusWritable.get(client);
  if (!writable) {
    writable = client.canSetProfileField(PROFILE_STATUS_KEYS[0]).catch(() => false);
    statusWritable.set(client, writable);
  }
  return writable;
}

/** The status as the one line this editor shows, or null when it has no emoji or text */
function statusLine(status: ProfileStatus | null): CustomStatus | null {
  const text = [status?.emoji, status?.text].filter(Boolean).join(' ');
  return status && text ? { text, expiresAt: status.expiresAt } : null;
}

export async function fetchCustomStatus(
  client: MatrixClient,
  userId: string
): Promise<CustomStatus | null | undefined> {
  if (!(await supportsProfileFields(client))) return undefined;
  try {
    return statusLine((await fetchExtendedProfileFields(client, userId)).status);
  } catch {
    return undefined;
  }
}

export function useSetCustomStatus(client: MatrixClient | null) {
  const setOwn = useSetAtom(ownCustomStatusAtom);
  const { saveFields } = useExtendedProfileMutations(client);
  return useCallback(
    (status: CustomStatus | null) => {
      const next = status && status.text.trim() ? { ...status, text: status.text.trim() } : null;
      setOwn(next);
      if (!client) return;
      // Written like the profile editor writes it, from the status as stored now, so the mode stays
      const write = (current: ProfileStatus | null) =>
        statusWithLine(current, next && { text: next.text, expiresAt: next.expiresAt ?? null });
      void canWriteStatus(client)
        .then((writable) => (writable ? saveFields({ status: write }) : undefined))
        // Not set / rejected: presence status_msg still carries the text
        .catch(() => {});
    },
    // saveFields is a fresh closure each render
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [client, setOwn]
  );
}

export function useCustomStatusSync(client: MatrixClient | null): void {
  const own = useAtomValue(ownCustomStatusAtom);
  const setOwn = useSetAtom(ownCustomStatusAtom);
  const syncReady = useSyncReady();

  useEffect(() => {
    const userId = client?.userId();
    if (!client || !userId || !syncReady) return;
    let cancelled = false;
    void (async () => {
      if (!(await canWriteStatus(client))) return;
      const remote = await fetchCustomStatus(client, userId);
      if (cancelled || remote === undefined) return;
      setOwn((prev) =>
        prev?.text === remote?.text && (prev?.expiresAt ?? null) === (remote?.expiresAt ?? null)
          ? prev
          : remote
      );
    })();
    return () => {
      cancelled = true;
    };
  }, [client, syncReady, setOwn]);

  const expiresAt = own?.expiresAt ?? null;
  useEffect(() => {
    if (expiresAt === null) return;
    const delay = Math.min(Math.max(expiresAt - Date.now(), 0), 2 ** 31 - 1);
    // Only hidden here: another device may have replaced the stored status by now, and every
    // reader skips an expired one
    const timer = setTimeout(
      () => setOwn((prev) => (prev?.expiresAt === expiresAt ? null : prev)),
      delay
    );
    return () => clearTimeout(timer);
  }, [expiresAt, setOwn]);
}

export function useUserStatusText(
  client: MatrixClient | null,
  userId: string | null | undefined,
  fetchProfile = false
): string | null {
  const ownId = useAtomValue(userIdAtom);
  const own = useAtomValue(ownCustomStatusAtom);
  const statusMap = useAtomValue(statusMsgMapAtom);
  const [profileStatus, setProfileStatus] = useState<CustomStatus | null | undefined>(undefined);
  const isOwn = !!userId && userId === ownId;

  useEffect(() => {
    setProfileStatus(undefined);
    if (!fetchProfile || !client || !userId || isOwn) return;
    let cancelled = false;
    void fetchCustomStatus(client, userId).then((status) => {
      if (!cancelled) setProfileStatus(status);
    });
    return () => {
      cancelled = true;
    };
  }, [client, userId, isOwn, fetchProfile]);

  if (!userId) return null;
  if (isOwn) return own && !isExpired(own) ? own.text : null;
  if (profileStatus) return profileStatus.text;
  return statusMap[userId] || null;
}
