import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import type { MudrixClient as MatrixClient } from '@mudrix/core';
import {
  BIO_KEYS,
  PRONOUN_KEYS,
  PROFILE_TZ_KEY,
  EMPTY_PROFILE_FIELDS,
  bioToValue,
  parseExtendedProfile,
  pronounsToValue,
  sanitizeBio,
  type ExtendedProfileFields,
} from '@/util/profileFields';
import {
  PROFILE_ACCENT_KEYS,
  PROFILE_AVATAR_DECORATION_KEYS,
  PROFILE_NAMEPLATE_KEYS,
  PROFILE_FRAME_KEYS,
  PROFILE_IS_MUDRIX_USER_KEYS,
  PROFILE_STATUS_KEYS,
  PROFILE_EFFECT_KEYS,
  UPSTREAM_STATUS_KEY,
  normalizeHex,
  parseAvatarDecoration,
  parseNameplate,
  parseProfileFrame,
  parseProfileEffect,
  statusToValue,
  isStatusExpired,
  type ProfileStatus,
  type AvatarDecorationId,
  type ProfileEffectId,
  type NameplateId,
  type ProfileFrameId,
} from '@/util/profileCosmetics';
import { SHARED_STATUS_KEY } from '@/util/namespace';
import {
  ACTIVITY_EMOJI,
  PROFILE_ACTIVITY_KEYS,
  activityToValue,
  isActivityExpired,
  type ProfileActivity,
} from '@/util/profileActivity';
import { useSyncReady } from '@/app/hooks/useSync';
import { promoteProfileFetch, queueProfileFetch } from '@/app/hooks/profileFetchQueue';

export const EXTENDED_PROFILE_KEY = 'extended-profile';

/** `urgent` skips the queue (the user is looking at this profile); `signal` gives up a wait. */
type ProfileFetchOptions = { urgent?: boolean; signal?: AbortSignal };

/** The whole profile of a user as one object (one request). */
async function fetchRawProfile(
  client: MatrixClient,
  userId: string,
  opts?: ProfileFetchOptions
): Promise<Record<string, unknown>> {
  const profile = await queueProfileFetch(userId, () => client.profileFields(userId), opts);
  return profile && typeof profile === 'object' && !Array.isArray(profile) ? profile : {};
}

/** The query function behind `useExtendedProfile`, for callers that batch several users. */
export async function fetchExtendedProfileFields(
  client: MatrixClient | null,
  userId: string | null,
  opts?: ProfileFetchOptions
): Promise<ExtendedProfileFields> {
  if (!client || !userId) return EMPTY_PROFILE_FIELDS;
  return parseExtendedProfile(await fetchRawProfile(client, userId, opts));
}

/**
 * A user's extended profile fields (bio, pronouns, timezone, activity, cosmetics). Fields that
 * are not set, or cannot be read, are empty. Pass `urgent` where the user is looking at one
 * profile (a popup, their own settings), so it does not wait behind list rows.
 */
export function useExtendedProfile(
  client: MatrixClient | null,
  userId: string | null,
  options?: { refetchInterval?: number; urgent?: boolean }
) {
  const urgent = options?.urgent ?? false;
  const qc = useQueryClient();
  // A list row may already have this user waiting in the queue: start that request now.
  useEffect(() => {
    if (urgent && userId) promoteProfileFetch(userId);
  }, [urgent, userId]);
  return useQuery<ExtendedProfileFields>({
    queryKey: [EXTENDED_PROFILE_KEY, userId],
    // Reading `signal` lets TanStack Query cancel the query once nothing shows this user any
    // more, which takes a request that is still waiting out of the queue.
    queryFn: async ({ signal }) => {
      const fields = await fetchExtendedProfileFields(client, userId, { signal, urgent });
      // A request that had already started is not stopped by that, and TanStack Query throws its
      // answer away. Keep it, or a row that left the screen during a slow request would start
      // from nothing every time it comes back.
      const key = [EXTENDED_PROFILE_KEY, userId];
      if (signal.aborted && qc.getQueryData(key) === undefined) qc.setQueryData(key, fields);
      return fields;
    },
    enabled: !!client && !!userId,
    staleTime: 60_000,
    // A list row does not ask twice: the fields are optional, and the row asks again the next
    // time it is shown. Where the user is looking at one profile, one more try is worth it.
    retry: urgent ? 1 : false,
    // Profile fields have no push; callers that keep a list open poll. TanStack Query pauses
    // interval refetches while the tab is hidden.
    refetchInterval: options?.refetchInterval ?? false,
  });
}

/** Whether the homeserver supports extended profile fields (bio, pronouns, timezone, banner). */
export function useExtendedProfileSupport(client: MatrixClient | null) {
  const { data, isLoading } = useQuery<boolean>({
    queryKey: ['extended-profile-support', client?.userId() ?? null],
    queryFn: () => (client ? client.supportsExtendedProfiles() : false),
    enabled: !!client,
    staleTime: 10 * 60_000,
  });
  // A failed check must not lock the editor: the save shows its own error
  return { supported: data ?? true, loading: isLoading };
}

const MAX_TIMEOUT_MS = 2 ** 31 - 1;

/** "Playing X" / "Listening to X by Y" in the viewer's language. */
export function activityText(t: TFunction, activity: ProfileActivity): string {
  if (activity.type === 'playing') return t('profile.activity.playing', { name: activity.name });
  return activity.details
    ? t('profile.activity.listeningBy', { title: activity.name, artist: activity.details })
    : t('profile.activity.listening', { title: activity.name });
}

/** Re-renders the caller at `expiresAt`: a profile fetch that returns identical data would not. */
function useRerenderAt(expiresAt: number): number {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!Number.isFinite(expiresAt)) return;
    const delay = expiresAt - Date.now();
    if (delay <= 0) return;
    const id = window.setTimeout(() => setTick((n) => n + 1), Math.min(delay, MAX_TIMEOUT_MS));
    return () => window.clearTimeout(id);
  }, [expiresAt, tick]);
  return tick;
}

/**
 * What the person is playing and listening to right now, shown next to their status rather than
 * instead of it. Each drops out when its expiry passes (the desktop app keeps renewing it).
 */
export function useLiveActivities(
  activities: ProfileActivity[] | null | undefined
): ProfileActivity[] {
  const now = Date.now();
  const nextExpiry = Math.min(
    ...(activities ?? []).filter((a) => !isActivityExpired(a, now)).map((a) => a.expiresAt),
    Infinity
  );
  const tick = useRerenderAt(nextExpiry);
  return useMemo(
    () => (activities ?? []).filter((a) => !isActivityExpired(a)),
    // `tick` makes an expired activity drop out even though the input is the same.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [activities, tick]
  );
}

/**
 * Combined status + activity line for compact surfaces (e.g. MemberList tooltip or ChatListItem).
 * Merges whatever status emoji/text exist with "Listening to X" / "Playing Y", delimited by ' · '.
 */
export function useStatusLine(
  status: ProfileStatus | null | undefined,
  activities: ProfileActivity[] | null | undefined
): ProfileStatus | null {
  const { t } = useTranslation();
  const live = useActiveStatus(status);
  const playing = useLiveActivities(activities);
  return useMemo(() => {
    const parts = [live?.text ?? '', ...playing.map((a) => activityText(t, a))].filter(Boolean);
    const emoji = live?.emoji || (playing[0] ? ACTIVITY_EMOJI[playing[0].type] : '');
    if (!live && parts.length === 0) return null;
    return {
      emoji,
      text: parts.join(' · '),
      mode: live?.mode ?? null,
      expiresAt: live?.expiresAt ?? playing[0]?.expiresAt ?? null,
    };
  }, [live, playing, t]);
}

/** The first emoji of what someone is doing, for places with room for little. */

export function useActiveStatus(status: ProfileStatus | null | undefined): ProfileStatus | null {
  useRerenderAt(status?.expiresAt ?? Infinity);
  return status && !isStatusExpired(status) ? status : null;
}

export function activityEmoji(activity: ProfileActivity): string {
  return ACTIVITY_EMOJI[activity.type];
}

/**
 * Write or delete one logical field under all of its key names (stable + unstable) so other
 * clients that only know one of them interoperate. Succeeds when at least one write lands.
 * Deleting a key that was never set may fail; that is not an error, but one that is still there is.
 */
async function writeField(
  client: MatrixClient,
  keys: readonly string[],
  value: unknown | null
): Promise<void> {
  const results = await Promise.allSettled(
    keys.map((key) =>
      value === null
        ? client.deleteProfileField(key)
        : client.setProfileField(key, value as Parameters<MatrixClient['setProfileField']>[1])
    )
  );
  const failures = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
  if (failures.length === 0) return;
  if (value !== null) {
    if (failures.length < results.length) return;
    throw failures[0].reason;
  }
  const userId = client.userId();
  const left = userId ? await client.profileFields(userId).catch(() => null) : null;
  if (!left || keys.some((key, i) => results[i].status === 'rejected' && key in left)) {
    throw failures[0].reason;
  }
}

export interface ExtendedProfileUpdate {
  /** Pass '' to clear. Undefined leaves the field alone. */
  bio?: string;
  pronouns?: string[];
  /** IANA zone. Pass null to clear. */
  timezone?: string | null;
  /**
   * Mudrix-only fields below (`io.github.kapsikkum.mudrix.*`). Pass null to clear. A function gets
   * the status as it is stored now, read for the write, and a failed read fails the save.
   */
  status?: ProfileStatus | null | ((current: ProfileStatus | null) => ProfileStatus | null);
  /** What the desktop app sees the user playing and listening to. */
  activities?: ProfileActivity[];
  accent?: string | null;
  avatarDecoration?: AvatarDecorationId | null;
  profileEffect?: ProfileEffectId | null;
  nameplate?: NameplateId | null;
  profileFrame?: ProfileFrameId | null;
}

export function useExtendedProfileMutations(client: MatrixClient | null) {
  const qc = useQueryClient();
  const userId = client?.userId() ?? null;
  const invalidate = () => qc.invalidateQueries({ queryKey: [EXTENDED_PROFILE_KEY, userId] });

  const { mutateAsync: saveFields, isPending: busy } = useMutation({
    mutationFn: async (update: ExtendedProfileUpdate) => {
      if (!client) throw new Error('No client');
      const jobs: Promise<void>[] = [];
      if (update.bio !== undefined) {
        const bio = sanitizeBio(update.bio);
        jobs.push(writeField(client, BIO_KEYS, bio ? bioToValue(bio) : null));
      }
      if (update.pronouns !== undefined) {
        jobs.push(
          writeField(
            client,
            PRONOUN_KEYS,
            update.pronouns.length ? pronounsToValue(update.pronouns) : null
          )
        );
      }
      if (update.timezone !== undefined) {
        jobs.push(writeField(client, [PROFILE_TZ_KEY], update.timezone || null));
      }
      if (update.status !== undefined) {
        let before = qc.getQueryData<ExtendedProfileFields>([EXTENDED_PROFILE_KEY, userId])?.status;
        let next: ProfileStatus | null;
        if (typeof update.status === 'function') {
          before = (await fetchExtendedProfileFields(client, userId, { urgent: true })).status;
          next = update.status(before);
        } else {
          next = update.status;
        }
        jobs.push(writeField(client, PROFILE_STATUS_KEYS, statusToValue(next)));
        // Clearing the status that shows also clears the copies other clients wrote, which would
        // come back otherwise. Setting one leaves them alone: the Mudrix field wins over them.
        const hasText = (status?: ProfileStatus | null) => !!status?.emoji || !!status?.text;
        if (hasText(before) && !hasText(next)) {
          for (const key of [SHARED_STATUS_KEY, UPSTREAM_STATUS_KEY]) {
            jobs.push(client.deleteProfileField(key).catch(() => {}));
          }
        }
      }
      if (update.activities !== undefined) {
        jobs.push(writeField(client, PROFILE_ACTIVITY_KEYS, activityToValue(update.activities)));
      }
      if (update.accent !== undefined) {
        jobs.push(writeField(client, PROFILE_ACCENT_KEYS, normalizeHex(update.accent)));
      }
      if (update.avatarDecoration !== undefined) {
        jobs.push(
          writeField(
            client,
            PROFILE_AVATAR_DECORATION_KEYS,
            parseAvatarDecoration(update.avatarDecoration)
          )
        );
      }
      if (update.profileEffect !== undefined) {
        jobs.push(
          writeField(client, PROFILE_EFFECT_KEYS, parseProfileEffect(update.profileEffect))
        );
      }
      if (update.nameplate !== undefined) {
        jobs.push(writeField(client, PROFILE_NAMEPLATE_KEYS, parseNameplate(update.nameplate)));
      }
      if (update.profileFrame !== undefined) {
        jobs.push(writeField(client, PROFILE_FRAME_KEYS, parseProfileFrame(update.profileFrame)));
      }
      const settled = await Promise.allSettled(jobs);
      const failed = settled.find((r): r is PromiseRejectedResult => r.status === 'rejected');
      if (failed) throw failed.reason;
      const worn: Partial<ExtendedProfileFields> = {};
      if (update.avatarDecoration !== undefined) {
        worn.avatarDecoration = parseAvatarDecoration(update.avatarDecoration);
      }
      if (update.profileEffect !== undefined) {
        worn.profileEffect = parseProfileEffect(update.profileEffect);
      }
      if (update.nameplate !== undefined) worn.nameplate = parseNameplate(update.nameplate);
      if (update.profileFrame !== undefined) {
        worn.profileFrame = parseProfileFrame(update.profileFrame);
      }
      qc.setQueryData<ExtendedProfileFields>(
        [EXTENDED_PROFILE_KEY, userId],
        (fields) => fields && { ...fields, ...worn }
      );
    },
    onSettled: invalidate,
  });

  const { mutateAsync: saveBannerFile, isPending: savingBanner } = useMutation({
    mutationFn: async (file: File) => {
      if (!client) throw new Error('No client');
      await client.setBanner(new Uint8Array(await file.arrayBuffer()), file.type || null);
    },
    onSettled: invalidate,
  });

  const { mutateAsync: removeBannerField, isPending: removingBanner } = useMutation({
    mutationFn: async () => {
      if (!client) throw new Error('No client');
      await client.setBanner(null);
    },
    onSettled: invalidate,
  });

  return {
    saveFields,
    saveBannerFile,
    removeBannerField,
    busy: busy || savingBanner || removingBanner,
  };
}

/**
 * Sets `is_user = true` on the signed-in account's own extended profile, once per account, so
 * other Mudrix clients can show a real "Mudrix user" badge for them. Never user-editable and never
 * cleared: it is a standing fact ("this account has used Mudrix"), not a preference.
 */
export function useEnsureMudrixUserFlag(client: MatrixClient | null): void {
  const syncReady = useSyncReady();
  const attemptedRef = useRef<string | null>(null);

  useEffect(() => {
    if (!client || !syncReady) return;
    const userId = client.userId();
    if (!userId || attemptedRef.current === userId) return;

    // v2: the flag moved to the new key name, so accounts that set the old one set it again.
    const storageKey = `mudrix.userFlagSet2.${userId}`;
    try {
      if (localStorage.getItem(storageKey) === '1') return;
    } catch {
      // storage unavailable: the check below still avoids a second write
    }
    attemptedRef.current = userId;

    let cancelled = false;
    void (async () => {
      let current: unknown = null;
      try {
        current = await client.profileField(userId, PROFILE_IS_MUDRIX_USER_KEYS[0]);
      } catch {
        current = null;
      }
      try {
        if (current !== true) {
          if (cancelled) return;
          await writeField(client, PROFILE_IS_MUDRIX_USER_KEYS, true);
        }
        localStorage.setItem(storageKey, '1');
      } catch {
        // Not critical: retried on next launch.
        attemptedRef.current = null;
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [client, syncReady]);
}
