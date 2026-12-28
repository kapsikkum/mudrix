import { useCallback } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { MudrixClient as MatrixClient } from '@mudrix/core';
import { useAccountData } from '@/app/data';
import { matrixErrcode } from '@/app/features/auth/matrixError';

const STABLE_TYPE = 'm.invite_permission_config';
const UNSTABLE_TYPE = 'org.matrix.msc4380.invite_permission_config';

async function resolveEventType(client: MatrixClient): Promise<string | null> {
  const { unstableFeatures } = await client.serverFeatures();
  if (unstableFeatures.includes('org.matrix.msc4380.stable')) return STABLE_TYPE;
  if (unstableFeatures.includes('org.matrix.msc4380')) return UNSTABLE_TYPE;
  return null;
}

export function useInviteBlocking(client: MatrixClient | null) {
  // Scoped by account: the capability is the homeserver's, and the user id carries its
  // server, so another account's cached answer can never leak into this one's toggle.
  const userId = client?.userId() ?? null;
  const { data: eventType } = useQuery({
    queryKey: ['invite-blocking-support', userId],
    queryFn: () => resolveEventType(client!),
    enabled: !!client,
    staleTime: Infinity,
  });
  const content = useAccountData<{ default_action?: unknown }>(eventType ?? STABLE_TYPE);

  const setBlocked = useCallback(
    async (blocked: boolean) => {
      if (!client || !eventType) return;
      await client.setAccountData(eventType, blocked ? { default_action: 'block' } : {});
      // "Block all invites" also closes friend requests in the public profile field; keep that
      // copy in step now. Best effort: the block itself already landed, and the core's
      // friend-requests watcher reconciles the field again on its own.
      try {
        await client.reconcileFriendRequestsOpen();
      } catch {
        // The profile field is a copy; a failed rewrite must not report the block as failed.
      }
    },
    [client, eventType]
  );

  return {
    supported: !!eventType,
    blocked: !!eventType && content?.default_action === 'block',
    setBlocked,
  };
}

const INVITE_BLOCKED_CODES = ['M_INVITE_BLOCKED', 'ORG.MATRIX.MSC4155.INVITE_BLOCKED'];

export function isInviteBlockedError(error: unknown): boolean {
  const errcode = matrixErrcode(error);
  return !!errcode && INVITE_BLOCKED_CODES.includes(errcode);
}
