import { useState, useEffect, useCallback, useRef, useId } from 'react';
import { PROFILE_SHEET_QUERY } from '@/const/breakpoints';
import { FocusTrap } from 'focus-trap-react';
import { useEscape } from '@/app/hooks/useEscape';
import { useMediaQuery } from '@/app/hooks/useMediaQuery';
import { useSwipeDownDismiss } from '@/app/hooks/useSwipeDownDismiss';
import { useMutualRooms, type MutualRoom } from '@/app/hooks/useMutualRooms';
import { useAtom, useAtomValue, useSetAtom } from 'jotai';
import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import type { FriendRequestsOpen } from '@mudrix/core';
import {
  ChatCircleIcon,
  HardDrivesIcon,
  CheckIcon,
  XIcon,
  EraserIcon,
  ProhibitInsetIcon,
  FlagIcon,
  GearIcon,
  LinkSimpleIcon,
  DotsThreeVerticalIcon,
  ClockIcon,
  PhoneIcon,
  PencilSimpleIcon,
  ArrowsOutSimpleIcon,
  UserPlusIcon,
} from '@phosphor-icons/react';
import type { Placement } from '@floating-ui/dom';
import { Popover } from '@/app/components/Popover';
import { Tooltip } from '@/app/components/Tooltip';
import { Select } from '@/app/components/Select';
import { userProfileAtom, type UserProfileState } from '@/app/store/atoms/userProfile';
import {
  currentRoomIdAtom as roomAtom,
  sidebarViewAtom,
  promptModalAtom,
  presenceVisibleAtom,
  presenceMapAtom,
  ownPresenceAtom,
  settingsOpenAtom,
  settingsPageAtom,
  callActionsAtom,
  reportMessageAtom,
} from '@/app/store/atoms';
import type { PresenceState } from '@/app/store/atoms';
import { getMatrixClient, getMatrixClientOrNull } from '@/client/initMatrix';
import { useCanSendState } from '@/app/hooks/useCanSendState';
import { useUserProfile } from '@/app/hooks/useUserProfile';
import { AccountSwitcher } from '@/app/features/settings/AccountSwitcher';
import { useSyncReady } from '@/app/hooks/useSync';
import { useConfirm } from '@/app/hooks/useConfirm';
import { useCropImage } from '@/app/hooks/useCropImage';
import { useUserBanner, useUserBannerBlob } from '@/app/hooks/useUserBanner';
import { useProfile } from '@/app/hooks/useProfile';
import { useBannerGradient } from '@/app/hooks/useBannerGradient';
import { useImageEdgeColor } from '@/app/hooks/useImageEdgeColor';
import {
  useActiveStatus,
  useExtendedProfile,
  useLiveActivities,
} from '@/app/hooks/useExtendedProfile';
import { accentGradient, effectiveDotPresence } from '@/util/profileCosmetics';
import { formatPronouns } from '@/util/profileFields';
import { useToast } from '@/app/hooks/useToast';
import { useIgnoredUsers, useUnignoreUser } from '@/app/hooks/useIgnoredUsers';
import { startDm } from '@/app/hooks/useDms';
import { friendForUser, useFriendsState } from '@/app/features/inbox/useFriends';
import { useFriendActions } from '@/app/features/inbox/useFriendActions';
import { fetchMediaBlobUrl, useAvatarBlobUrl } from '@/app/components/Avatar';
import { getErrorMessage } from '@/util/error';
import { MediaLightbox } from '@/app/components/MediaLightbox/MediaLightbox';
import { Avatar } from '@/app/components/Avatar';
import { Button, CopyButton, IconButton } from '@/app/components/Button';
import { SoundboardMuteButton } from '@/app/features/soundboard/SoundboardPersonUi';
import { anchorFromElement, isMenuOpenKey, useContextMenu } from '@/app/hooks/useContextMenu';
import { contextMenuAtom } from '@/app/features/contextMenu/contextMenuAtom';
import type { ContextMenuItem } from '@/app/features/contextMenu/contextMenuAtom';
import { vars } from '@/theme/vars.css';
import * as css from './UserProfilePopup.css';
import * as cardCss from './ProfileCard.css';
import {
  DecoratedAvatar,
  ProfileBadges,
  StatusPill,
  useHomeserverSoftware,
} from './ProfileCosmetics';
import {
  ExpandableBio,
  LocalTime,
  MemberSinceRow,
  VerificationRow,
  StatusMessageRow,
  LastActiveRow,
  DeviceSummaryRow,
  NotesSection,
  ActivityPanel,
} from './ProfileExtras';
import { ProfileEffect } from './ProfileEffect';
import { ActivityCards } from './ActivityCards';
import { ProfileFrame } from './ProfileFrame';

import { makeUserPermalink } from '@/util/matrix';
import {
  powerLevelOf,
  queryKeys,
  useMember,
  useMembersIn,
  useRoleHoldersOutside,
  useRoomDetails,
  useRoomRoleTags,
  useRoomSettings,
} from '@/app/data';
import {
  getRoleKey,
  getRoleLabel,
  getRoleOf,
  getRoomCreators,
  hasRoleTags,
  roleLevelChoices,
} from '@/app/features/room/memberRoles';
import { RoleIcon } from '@/app/features/room/RoleBits';
import { SignOutIcon } from '@/app/components/icons/directional';

export function UserProfilePopup() {
  const { t } = useTranslation();
  const [profileState, setProfileState] = useAtom(userProfileAtom);
  const [, setCurrentRoom] = useAtom(roomAtom);
  const setSidebarView = useSetAtom(sidebarViewAtom);
  const setPrompt = useSetAtom(promptModalAtom);
  const toast = useToast();
  const navigate = useNavigate();
  const client = getMatrixClientOrNull();

  const profile = useUserProfile(profileState?.userId ?? null, profileState?.roomId);
  const myId = client?.userId();
  const queryClient = useQueryClient();
  const { data: roomSettings } = useRoomSettings(profileState?.roomId);
  const { data: roleTags } = useRoomRoleTags(profileState?.roomId);
  const { data: knocking } = useMembersIn(profileState?.roomId, 'knock');
  const member = useMember(profileState?.roomId, profileState?.userId);
  const { data: nonMembers } = useRoleHoldersOutside(profileState?.roomId);
  const roomDetails = useRoomDetails(profileState?.roomId);
  const isOwn = profileState?.userId === myId;

  const { profile: ownProfile, saveProfile, removeAvatar } = useProfile();
  const ownAvatarMxc =
    isOwn && ownProfile?.avatarUrl ? ownProfile.avatarUrl : (profile?.avatarMxc ?? null);
  const avatarFileRef = useRef<HTMLInputElement>(null);

  const { banner, saveBanner, removeBanner } = useUserBanner(client, profileState?.userId ?? null);
  const { data: bannerSrc } = useUserBannerBlob(client, banner?.mxc);
  const bannerColor = useImageEdgeColor(bannerSrc);
  const { data: extFields } = useExtendedProfile(client, profileState?.userId ?? null, {
    urgent: true,
  });
  const liveActivities = useLiveActivities(extFields?.activities);
  const activeStatus = useActiveStatus(extFields?.status);
  const software = useHomeserverSoftware(client, profileState?.userId ?? '');
  const badgeCount = (extFields?.isMudrixUser ? 1 : 0) + (software ? 1 : 0);
  const { data: avatarBlob } = useAvatarBlobUrl(profile?.avatarMxc, client);
  const bannerGradient = useBannerGradient(
    client,
    profile?.avatarMxc,
    profile?.displayName ?? '',
    profileState?.userId
  );
  const fileRef = useRef<HTMLInputElement>(null);
  const [bannerLightboxOpen, setBannerLightboxOpen] = useState(false);
  const isPhone = useMediaQuery(PROFILE_SHEET_QUERY);
  const setSettingsOpen = useSetAtom(settingsOpenAtom);
  const setSettingsPage = useSetAtom(settingsPageAtom);
  const [fullTab, setFullTab] = useState<'info' | 'activity' | 'mutual'>('info');
  const [bioOpen, setBioOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const sheetRef = useRef<HTMLDivElement>(null);
  // The trigger that opened the small card: its presses must not dismiss the card on
  // mousedown (that would beat a re-click toggle on click), and focus returns to it on
  // close. Kept in a stable ref the Popover outside-press handler reads live.
  const outsidePressIgnoreRef = useRef<HTMLElement | null>(null);
  outsidePressIgnoreRef.current = profileState?.triggerElement ?? null;
  const prevProfileStateRef = useRef<UserProfileState | null>(null);
  const modalRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const pressedOnMargin = useRef(false);
  const fullModalTitleId = useId();
  const popoverTitleId = useId();
  const popoverRef = useRef<HTMLDivElement>(null);
  const { rooms: mutualRooms, spaces: mutualSpaces } = useMutualRooms(
    client,
    profileState?.userId ?? null
  );

  const callActions = useAtomValue(callActionsAtom);
  const canSendInRoom = useCanSendState(profileState?.roomId);
  const canCall =
    !isOwn &&
    !!profileState?.roomId &&
    !!callActions &&
    canSendInRoom('org.matrix.msc3401.call.member');

  const showPresence = useAtomValue(presenceVisibleAtom);
  const presenceMap = useAtomValue(presenceMapAtom);
  const ownPresence = useAtomValue(ownPresenceAtom);
  const syncReady = useSyncReady();
  const confirmDialog = useConfirm();
  const cropImage = useCropImage();
  const { friends, loaded: friendsLoaded } = useFriendsState(client);
  const {
    busyAction: friendBusyAction,
    begin: beginFriendAction,
    end: endFriendAction,
    run: runFriendActionShared,
  } = useFriendActions(client);
  const [friendRequestsOpenFor, setFriendRequestsOpenFor] = useState<FriendRequestsOpen | null>(
    null
  );

  // Whether this person takes friend requests, from their public profile field. Missing or
  // unreadable stays "unknown" (never a no); the core reads it again when the request is sent.
  useEffect(() => {
    setFriendRequestsOpenFor(null);
    if (!client || isOwn || !profileState?.userId) return;
    let cancelled = false;
    client
      .friendRequestsOpenFor(profileState.userId)
      .then((value) => {
        if (!cancelled) setFriendRequestsOpenFor(value);
      })
      .catch(() => {
        if (!cancelled) setFriendRequestsOpenFor('unknown');
      });
    return () => {
      cancelled = true;
    };
  }, [client, isOwn, profileState?.userId]);

  const presence: PresenceState | undefined = (() => {
    if (!showPresence || !syncReady) return undefined;
    if (isOwn) return ownPresence;
    const uid = profileState?.userId;
    if (!uid) return undefined;
    return presenceMap[uid];
  })();

  const [avatarLightboxOpen, setAvatarLightboxOpen] = useState(false);
  const [avatarSrc, setAvatarSrc] = useState<string | null>(null);
  const [startingDm, setStartingDm] = useState(false);
  const [startingCall, setStartingCall] = useState(false);
  const [removingMessages, setRemovingMessages] = useState(false);
  const modMenuBtnRef = useRef<HTMLButtonElement>(null);
  const { openContextMenuAt } = useContextMenu();
  const contextMenu = useAtomValue(contextMenuAtom);
  const modMenuOpen = contextMenu?.opener === modMenuBtnRef.current;
  const [localPowerLevel, setLocalPowerLevel] = useState(profile?.powerLevel ?? 0);

  // Sync local power level when profile changes (e.g. different user)
  useEffect(() => {
    if (profile) setLocalPowerLevel(profile.powerLevel ?? 0);
  }, [profile]);

  useEffect(() => {
    setFullTab('info');
    setExpanded(false);
    setBioOpen(false);
    setBannerLightboxOpen(false);
    setAvatarLightboxOpen(false);
  }, [profileState]);

  // Small card only: the full modal's FocusTrap owns focus. `expanded`/`isPhone` here are
  // this render's values, so a close from the full modal still reads as expanded on the
  // render where the state clears (the reset above applies on the next one).
  useEffect(() => {
    const prev = prevProfileStateRef.current;
    prevProfileStateRef.current = profileState;
    if (!prev || profileState || isPhone || expanded) return;
    const trigger = prev.triggerElement;
    if (!trigger?.isConnected || typeof trigger.focus !== 'function') return;
    const raf = requestAnimationFrame(() => {
      try {
        if (!trigger.isConnected) return;
        const active = document.activeElement;
        const focusLost = !active || active === document.body;
        if (focusLost && document.hasFocus()) trigger.focus({ preventScroll: true });
      } catch {
        // The trigger went away between close and frame; nothing to return focus to.
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [profileState, expanded, isPhone]);

  const handleClose = useCallback(() => {
    setProfileState(null);
  }, [setProfileState]);

  // Phones show the full profile as a bottom sheet that can be dragged down to dismiss.
  useSwipeDownDismiss({
    enabled: isPhone,
    sheetRef,
    scrollRef,
    onClose: handleClose,
  });

  const [approving, setApproving] = useState(false);
  const [rejecting, setRejecting] = useState(false);

  const handleApprove = useCallback(async () => {
    if (!client || !profileState) return;
    setApproving(true);
    try {
      const mx = getMatrixClient();
      await mx.acceptKnock(profileState.roomId!, profileState.userId!);
      void queryClient.invalidateQueries({
        queryKey: queryKeys.membersIn(profileState.roomId!, 'knock'),
      });
      handleClose();
    } catch (err) {
      toast.error(t('room.members.approveFailed', { error: getErrorMessage(err) }));
    } finally {
      setApproving(false);
    }
  }, [client, profileState, handleClose, toast, t, queryClient]);

  const handleReject = useCallback(async () => {
    if (!client || !profileState) return;
    setRejecting(true);
    try {
      const mx = getMatrixClient();
      await mx.rejectKnock(profileState.roomId!, profileState.userId!);
      void queryClient.invalidateQueries({
        queryKey: queryKeys.membersIn(profileState.roomId!, 'knock'),
      });
      handleClose();
    } catch (err) {
      toast.error(t('room.members.rejectFailed', { error: getErrorMessage(err) }));
    } finally {
      setRejecting(false);
    }
  }, [client, profileState, handleClose, toast, t, queryClient]);

  const handleInvite = useCallback(async () => {
    if (!client || !profileState?.roomId || !profileState.userId) return;
    handleClose();
    try {
      await client.invite(profileState.roomId, profileState.userId);
    } catch (err) {
      toast.error(t('common.error', { error: getErrorMessage(err) }));
    }
  }, [client, profileState, handleClose, toast, t]);

  const handleKick = useCallback(async () => {
    if (!client || !profileState || !profile) return;
    handleClose();
    const reason = await new Promise<string | null>((resolve) => {
      setPrompt({
        open: true,
        title: t('room.members.kickConfirm', { name: profile.displayName }),
        message: t('common.reasonOptional'),
        defaultValue: '',
        resolve,
      });
    });
    if (reason === null) return;
    try {
      await client.kick(profileState.roomId!, profile.userId, reason || undefined);
    } catch (err) {
      toast.error(t('room.members.kickFailed', { error: getErrorMessage(err) }));
    }
  }, [client, profileState, profile, toast, t, handleClose, setPrompt]);

  const handleBan = useCallback(async () => {
    if (!client || !profileState || !profile) return;
    handleClose();
    const reason = await new Promise<string | null>((resolve) => {
      setPrompt({
        open: true,
        title: t('room.members.banConfirm', { name: profile.displayName }),
        message: t('common.reasonOptional'),
        defaultValue: '',
        resolve,
      });
    });
    if (reason === null) return;
    try {
      await client.ban(profileState.roomId!, profile.userId, reason || undefined);
    } catch (err) {
      toast.error(t('room.members.banFailed', { error: getErrorMessage(err) }));
    }
  }, [client, profileState, profile, toast, t, handleClose, setPrompt]);

  const handleRemoveMessages = useCallback(async () => {
    if (!client || !profileState || !profile) return;
    const roomId = profileState.roomId;
    if (!roomId) return;
    const targetUserId = profile.userId;
    const eventIds = await client.recentUserMessages(roomId, targetUserId).catch(() => []);

    const totalCount = eventIds.length;

    if (totalCount === 0) {
      toast.info(t('profile.noMessagesToRemove'));
      return;
    }

    const ok = await confirmDialog({
      title: t('profile.removeMessagesConfirmTitle', { name: profile.displayName }),
      message: t('profile.removeMessagesConfirmBody', {
        count: totalCount,
        name: profile.displayName,
      }),
      danger: true,
      confirmLabel: t('profile.removeMessagesConfirmButton', { count: totalCount }),
    });

    if (!ok) return;

    setRemovingMessages(true);
    try {
      await client.redactEvents(roomId, eventIds, null);
    } catch (err) {
      toast.error(t('profile.removeMessagesFailed', { error: getErrorMessage(err) }));
    } finally {
      setRemovingMessages(false);
    }
  }, [client, profileState, profile, toast, t, confirmDialog]);

  const ignoredUsers = useIgnoredUsers();
  const isIgnored = !!profile && ignoredUsers.includes(profile.userId);
  const unignoreUser = useUnignoreUser();

  const handleIgnore = useCallback(async () => {
    if (!client || !profileState || !profile) return;
    const targetUserId = profile.userId;

    if (isIgnored) {
      await unignoreUser(targetUserId, profile.displayName);
      return;
    }

    const ok = await confirmDialog({
      title: t('profile.ignoreUserConfirmTitle', { name: profile.displayName }),
      message: t('profile.ignoreUserConfirmBody', { name: profile.displayName }),
      confirmLabel: t('profile.ignoreUser'),
      danger: true,
    });
    if (!ok) return;
    try {
      // Ignoring also declines their pending invites
      await client.ignoreUser(targetUserId);
      handleClose();
    } catch (err) {
      toast.error(t('profile.ignoreFailed', { error: getErrorMessage(err) }));
    }
  }, [
    client,
    profileState,
    profile,
    toast,
    t,
    confirmDialog,
    isIgnored,
    unignoreUser,
    handleClose,
  ]);

  const setReport = useSetAtom(reportMessageAtom);
  const handleReport = useCallback(async () => {
    if (!client || !profile) return;
    const userId = profile.userId;
    // The global report dialog sits below the profile layer.
    handleClose();
    const reason = await new Promise<string | null>((resolve) => {
      setReport({ open: true, kind: 'user', roomId: '', eventId: '', senderId: userId, resolve });
    });
    if (reason === null) return;
    try {
      await client.reportUser(userId, reason);
      toast.success(t('settings.account.reportUserSuccess'));
    } catch (err) {
      toast.error(t('settings.account.reportUserFailed', { error: getErrorMessage(err) }));
    }
  }, [client, profile, handleClose, setReport, toast, t]);

  const showFull = isPhone || expanded;
  // The anchored Popover handles its own Escape.
  useEscape(!!profileState && showFull, handleClose);

  const openAccountSettings = useCallback(() => {
    handleClose();
    setSettingsPage('account');
    setSettingsOpen(true);
  }, [handleClose, setSettingsPage, setSettingsOpen]);

  const handleAvatarClick = useCallback(async () => {
    if (!client) return;
    // The gear over your own avatar says "edit": it opens the account settings, not the viewer.
    if (isOwn) {
      openAccountSettings();
      return;
    }
    if (!ownAvatarMxc) return;
    setAvatarSrc(avatarBlob ?? null);
    setAvatarLightboxOpen(true);
    const full = await fetchMediaBlobUrl(ownAvatarMxc, client);
    if (full) setAvatarSrc(full);
  }, [client, isOwn, ownAvatarMxc, avatarBlob, openAccountSettings]);

  const handleAvatarFileChange = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const picked = e.target.files?.[0];
      e.target.value = '';
      if (!picked || !client) return;
      const file = await cropImage(picked, 'circle');
      if (!file) return;
      try {
        await saveProfile({ avatarFile: file });
      } catch (err) {
        toast.error(t('common.saveFailed', { error: getErrorMessage(err) }));
      }
    },
    [client, cropImage, saveProfile, toast, t]
  );

  const handleRemoveOwnAvatar = useCallback(async () => {
    const ok = await confirmDialog({
      title: t('common.removeAvatar'),
      confirmLabel: t('common.remove'),
      message: t('common.removeAvatarConfirm'),
      danger: true,
    });
    if (!ok) return;
    try {
      await removeAvatar();
    } catch (err) {
      toast.error(t('common.removeAvatarFailed', { error: getErrorMessage(err) }));
    }
  }, [confirmDialog, removeAvatar, toast, t]);

  const handleBannerEdit = useCallback(() => {
    if (!client || !profileState) return;
    fileRef.current?.click();
  }, [client, profileState]);

  const handleBannerClick = useCallback(() => {
    if (!client) return;
    if (banner?.canModify) {
      if (banner.mxc) {
        setBannerLightboxOpen(true);
      } else {
        handleBannerEdit();
      }
      return;
    }
    if (!banner?.mxc) return;
    setBannerLightboxOpen(true);
  }, [banner, client, handleBannerEdit]);

  const handleBannerFileChange = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      if (!file || !profileState) return;
      try {
        await saveBanner({ userId: profileState.userId, file });
      } catch (err) {
        toast.error(t('profile.bannerSaveFailed', { error: getErrorMessage(err) }));
      } finally {
        e.target.value = '';
      }
    },
    [profileState, saveBanner, toast, t]
  );

  const handleBannerRemove = useCallback(async () => {
    if (!profileState) return;
    const ok = await confirmDialog({
      title: t('profile.removeBanner'),
      confirmLabel: t('common.remove'),
      message: t('profile.removeBannerConfirm'),
      danger: true,
    });
    if (!ok) return;
    try {
      await removeBanner({ userId: profileState.userId });
      setBannerLightboxOpen(false);
    } catch (err) {
      toast.error(t('profile.bannerRemoveFailed', { error: getErrorMessage(err) }));
    }
  }, [profileState, confirmDialog, removeBanner, toast, t]);

  const handleStartDm = useCallback(async () => {
    if (!client || !profile) return;
    setStartingDm(true);
    try {
      const roomId = await startDm(profile.userId);
      setCurrentRoom(roomId);
      navigate(`/dm/${encodeURIComponent(roomId)}`);
      setSidebarView('dms');
      handleClose();
    } catch (err) {
      toast.error(t('room.dm.startFailed', { error: getErrorMessage(err) }));
    } finally {
      setStartingDm(false);
    }
  }, [client, profile, setCurrentRoom, setSidebarView, navigate, handleClose, toast, t]);

  // The shared runner owns the synchronous busy claim (a request to someone we ignore
  // fails in the core with its unblock message, and the shared runner toasts it).
  const runFriendAction = useCallback(
    async (busy: string, run: (userId: string) => Promise<unknown>) => {
      const userId = profileState?.userId;
      if (!client || !userId) return;
      await runFriendActionShared(userId, busy, (target) => run(target));
    },
    [client, profileState?.userId, runFriendActionShared]
  );

  const handleAddFriend = useCallback(async () => {
    const userId = profileState?.userId;
    // Until the friends list has loaded, `friendEntry` below is unknown rather than absent:
    // offering Add Friend then could silently accept this person's own incoming request
    // (the core treats a send to someone who already asked as their yes).
    if (!client || !userId || friendBusyAction || friendRequestsOpenFor === null || !friendsLoaded)
      return;
    if (friendRequestsOpenFor === 'unknown') {
      const name = profile?.displayName ?? userId;
      const ok = await confirmDialog({
        title: t('friends.unknownTitle', { name }),
        message: extFields?.isMudrixUser
          ? t('friends.unknownMudrix', { name })
          : t('friends.unknownGeneric'),
        confirmLabel: t('friends.addFriend'),
      });
      if (!ok) return;
    }
    await runFriendAction('send', (target) =>
      client.sendFriendRequest(target, friendRequestsOpenFor === 'unknown')
    );
  }, [
    client,
    profileState?.userId,
    profile?.displayName,
    extFields?.isMudrixUser,
    friendBusyAction,
    friendRequestsOpenFor,
    friendsLoaded,
    confirmDialog,
    runFriendAction,
    t,
  ]);

  const handleAcceptFriend = useCallback(
    () => runFriendAction('accept', (target) => client!.acceptFriendRequest(target)),
    [client, runFriendAction]
  );

  const handleDeclineFriend = useCallback(
    () => runFriendAction('decline', (target) => client!.declineFriendRequest(target)),
    [client, runFriendAction]
  );

  const handleCancelFriendRequest = useCallback(
    () => runFriendAction('cancel', (target) => client!.cancelFriendRequest(target)),
    [client, runFriendAction]
  );

  const handleRemoveFriend = useCallback(async () => {
    const userId = profileState?.userId;
    if (!client || !userId) return;
    if (!beginFriendAction(userId, 'remove')) return;
    try {
      const name = profile?.displayName ?? userId;
      const ok = await confirmDialog({
        title: t('friends.removeTitle', { name }),
        message: t('friends.removeBody'),
        confirmLabel: t('friends.removeFriend'),
        danger: true,
      });
      if (!ok) return;
      await client.removeFriend(userId);
    } catch (err) {
      toast.error(t('friends.actionFailed', { error: getErrorMessage(err) }));
    } finally {
      endFriendAction(userId);
    }
  }, [
    client,
    profileState?.userId,
    profile?.displayName,
    confirmDialog,
    beginFriendAction,
    endFriendAction,
    toast,
    t,
  ]);

  const handleStartCall = useCallback(async () => {
    const roomId = profileState?.roomId;
    if (!callActions || !roomId) return;
    setStartingCall(true);
    try {
      await callActions.start(roomId, { voiceOnly: true, presentation: 'room', ring: true });
      handleClose();
    } catch (err) {
      toast.error(t('call.startFailed', { error: getErrorMessage(err) }));
    } finally {
      setStartingCall(false);
    }
  }, [callActions, profileState, handleClose, toast, t]);

  if (!profileState || !profile) return null;

  const isKnock =
    !!profileState.roomId && !!knocking?.some((m) => m.userId === profileState.userId);
  const myPowerLevel = powerLevelOf(roomSettings?.powerLevels, myId ?? '', roomSettings?.creators);
  const canModerate = myPowerLevel >= 50;
  const plContent = roomSettings?.powerLevels ?? {};
  const kickThreshold = plContent.kick ?? 50;
  const banThreshold = plContent.ban ?? 50;
  const targetPowerLevel = profile?.powerLevel ?? 0;
  const canInvite =
    !!roomDetails?.permissions.invite && !!nonMembers?.some((m) => m.userId === profile.userId);
  const canKick =
    !isOwn && !!member && myPowerLevel >= kickThreshold && myPowerLevel > targetPowerLevel;
  const canBan =
    !isOwn && !isKnock && myPowerLevel >= banThreshold && myPowerLevel > targetPowerLevel;
  const redactThreshold = plContent.redact ?? 50;
  const canRedactAny =
    !isOwn && !isKnock && myPowerLevel >= redactThreshold && myPowerLevel > targetPowerLevel;

  const bannerClickable = isOwn || !!banner?.mxc;
  const dotPresence =
    showPresence && syncReady ? effectiveDotPresence(presence, activeStatus?.mode) : undefined;

  const accent = extFields?.accent ?? null;
  // The wash that runs down the card takes the prominent colour from the bottom of the banner, where
  // the banner fades into it; without a banner (or a colourful bottom edge) it is the accent.
  const washColor = bannerColor ?? accent;

  const hasModActions = canInvite || canRedactAny || canKick || canBan;

  const openModMenu = () => {
    const items: ContextMenuItem[] = [];
    if (canInvite) {
      items.push({
        label: t('common.invite'),
        icon: <UserPlusIcon size={16} />,
        onClick: handleInvite,
      });
    }
    if (canRedactAny) {
      items.push({
        label: t('profile.removeMessages'),
        icon: <EraserIcon size={14} />,
        danger: true,
        disabled: removingMessages,
        onClick: handleRemoveMessages,
      });
    }
    if (canKick) {
      items.push({
        label: t('room.members.kick'),
        icon: <SignOutIcon size={14} />,
        danger: true,
        onClick: handleKick,
      });
    }
    if (canBan) {
      items.push({
        label: t('room.members.ban'),
        icon: <ProhibitInsetIcon size={14} />,
        danger: true,
        onClick: handleBan,
      });
    }
    openContextMenuAt(items, anchorFromElement(modMenuBtnRef.current), modMenuBtnRef.current);
  };

  const roleKey = getRoleKey(
    { userId: profileState.userId, powerLevel: localPowerLevel },
    getRoomCreators(roomSettings)
  );
  const roleLabel = getRoleLabel(roleKey, t, roleTags);
  const roleClass =
    roleKey === 'founder'
      ? css.roleFounder
      : localPowerLevel >= 100
        ? css.roleAdmin
        : localPowerLevel >= 50
          ? css.roleModerator
          : css.roleMember;
  const roleDotClass =
    roleKey === 'founder'
      ? css.roleFounderDot
      : localPowerLevel >= 100
        ? css.roleAdminDot
        : localPowerLevel >= 50
          ? css.roleModeratorDot
          : css.roleMemberDot;

  // A room's role tags give the role its colour and icon
  const tagRole = hasRoleTags(roleTags) ? getRoleOf(roleKey, roleTags) : undefined;
  const roleDot = (
    <span
      className={roleDotClass}
      style={tagRole?.color ? { backgroundColor: tagRole.color } : undefined}
    />
  );
  const roleMark = tagRole?.icon ? <RoleIcon icon={tagRole.icon} label={roleLabel} /> : roleDot;

  const levelChoices = roleLevelChoices(t, roleTags).map((choice) => {
    const tag = hasRoleTags(roleTags)
      ? roleTags.tags.find((candidate) => candidate.level === choice.level)
      : undefined;
    return {
      value: choice.value,
      label: choice.label,
      color: tag?.color ?? undefined,
      icon: tag?.icon ? <RoleIcon icon={tag.icon} label={choice.label} /> : undefined,
    };
  });
  const rolePowerOptions = levelChoices.some((o) => o.value === String(localPowerLevel))
    ? levelChoices
    : [...levelChoices, { value: String(localPowerLevel), label: roleLabel }];

  const avatarActions = (
    <div className={css.avatarActions}>
      <CopyButton
        text={makeUserPermalink(profile.userId)}
        size="xs"
        copyLabel={t('common.copyLink')}
        icon={<LinkSimpleIcon size={12} />}
      />

      {!isOwn && <SoundboardMuteButton userId={profile.userId} />}
      {!isOwn && (
        <Tooltip content={isIgnored ? t('profile.unignoreUser') : t('profile.ignoreUser')}>
          <IconButton
            size="xs"
            danger={!isIgnored}
            onClick={handleIgnore}
            aria-label={isIgnored ? t('profile.unignoreUser') : t('profile.ignoreUser')}
          >
            <ProhibitInsetIcon size={14} />
          </IconButton>
        </Tooltip>
      )}
      {!isOwn && (
        <Tooltip content={t('settings.account.reportUser')}>
          <IconButton
            size="xs"
            danger
            onClick={handleReport}
            aria-label={t('settings.account.reportUser')}
          >
            <FlagIcon size={14} />
          </IconButton>
        </Tooltip>
      )}
    </div>
  );

  const cover = (
    <>
      {banner?.mxc && bannerSrc ? (
        <img src={bannerSrc} alt="" className={css.cover} />
      ) : banner?.mxc ? (
        <div className={css.coverNeutral} />
      ) : (
        <div
          className={css.coverFallback}
          style={{ background: accent ? accentGradient(accent) : bannerGradient }}
        />
      )}
      {accent && <div className={cardCss.coverTint} />}
    </>
  );

  const nameSection = (titleId?: string) => (
    <div
      className={css.nameSection}
      style={
        {
          '--badge-room': badgeCount ? `${badgeCount * 30 + 6}px` : '0px',
        } as React.CSSProperties
      }
    >
      <span id={titleId} className={css.displayName}>
        <bdi>{profile.displayName}</bdi>
      </span>

      <div className={css.userIdRow}>
        <span className={css.userId}>{profile.userId.split(':')[0]}</span>
        <CopyButton text={profile.userId} size="xs" />
      </div>
      {extFields && extFields.pronouns.length > 0 && (
        <span className={css.pronouns}>{formatPronouns(extFields.pronouns)}</span>
      )}
      {activeStatus && <StatusPill status={activeStatus} />}
      <ProfileBadges showMudrix={!!extFields?.isMudrixUser} software={software} floating />
    </div>
  );

  const friendEntry = friendForUser(friends, profileState?.userId);
  const friendBusy = friendBusyAction !== null;
  const messageButton = (variant: 'primary' | 'secondary') => (
    <Button
      variant={variant}
      className={css.primaryBtn}
      loading={startingDm}
      spinnerWhileLoading
      onClick={handleStartDm}
    >
      <ChatCircleIcon size={16} />
      {t('profile.message')}
    </Button>
  );

  const primaryActions = isOwn ? (
    <div className={css.primaryRow}>
      <Button variant="secondary" className={css.primaryBtn} onClick={openAccountSettings}>
        <PencilSimpleIcon size={16} />
        {t('presence.editProfile')}
      </Button>
    </div>
  ) : (
    <>
      <div className={css.primaryRow}>
        {friendEntry?.status === 'friend' && (
          <>
            {messageButton('primary')}
            {canCall && (
              <IconButton
                size="md"
                tooltip={t('call.startCall')}
                aria-label={t('call.startCall')}
                disabled={startingCall}
                onClick={handleStartCall}
              >
                <PhoneIcon size={18} />
              </IconButton>
            )}
          </>
        )}
        {friendEntry?.status === 'incoming' && (
          <>
            <Button
              variant="secondary"
              className={css.primaryBtn}
              loading={friendBusyAction === 'decline'}
              spinnerWhileLoading
              disabled={friendBusy}
              onClick={handleDeclineFriend}
            >
              <XIcon size={16} />
              {t('common.decline')}
            </Button>
            <Button
              variant="primary"
              className={css.primaryBtn}
              loading={friendBusyAction === 'accept'}
              spinnerWhileLoading
              disabled={friendBusy}
              onClick={handleAcceptFriend}
            >
              <CheckIcon size={16} />
              {t('common.accept')}
            </Button>
          </>
        )}
        {friendEntry?.status === 'outgoing' && (
          <>
            <Button variant="secondary" className={css.primaryBtn} disabled>
              {t('friends.requestSent')}
            </Button>
            <Button
              variant="secondary"
              className={css.primaryBtn}
              loading={friendBusyAction === 'cancel'}
              spinnerWhileLoading
              disabled={friendBusy}
              onClick={handleCancelFriendRequest}
            >
              <XIcon size={16} />
              {t('friends.cancelRequest')}
            </Button>
          </>
        )}
        {friendsLoaded &&
          !friendEntry &&
          (friendRequestsOpenFor === 'yes' || friendRequestsOpenFor === 'unknown') && (
            <>
              <Button
                variant="primary"
                className={css.primaryBtn}
                loading={friendBusyAction === 'send'}
                spinnerWhileLoading
                disabled={friendBusy}
                onClick={handleAddFriend}
              >
                <UserPlusIcon size={16} />
                {t('friends.addFriend')}
              </Button>
              {profileState.roomId && messageButton('secondary')}
            </>
          )}
        {!friendEntry &&
          (friendRequestsOpenFor === 'no' || friendRequestsOpenFor === null) &&
          profileState.roomId &&
          messageButton('primary')}
        {profileState.roomId && hasModActions && (
          <IconButton
            ref={modMenuBtnRef}
            size="md"
            aria-label={t('common.more')}
            aria-haspopup="menu"
            aria-expanded={modMenuOpen}
            onClick={openModMenu}
            onKeyDown={(e) => {
              if (!isMenuOpenKey(e)) return;
              e.preventDefault();
              e.stopPropagation();
              openModMenu();
            }}
          >
            <DotsThreeVerticalIcon size={18} />
          </IconButton>
        )}
      </div>
      {friendEntry?.status === 'friend' && (
        <div className={css.modActions}>
          <Button
            variant="secondary"
            className={css.modActionBtn}
            loading={friendBusyAction === 'remove'}
            spinnerWhileLoading
            disabled={friendBusy}
            onClick={handleRemoveFriend}
          >
            {t('friends.removeFriend')}
          </Button>
        </div>
      )}
      {friendsLoaded && !friendEntry && friendRequestsOpenFor === 'no' && (
        <p className={css.note}>{t('friends.notTakingRequests', { name: profile.displayName })}</p>
      )}
    </>
  );

  const detailRows = (
    <>
      <div className={css.infoRow}>
        <span className={css.infoIcon}>
          <HardDrivesIcon size={14} />
        </span>
        <Tooltip content={profile.homeserver}>
          <span className={css.infoValue}>{profile.homeserver}</span>
        </Tooltip>
        {profileState.roomId && !isOwn && profile.canModify && roleKey !== 'founder' ? (
          <Select
            surface="pill"
            icon={roleMark}
            value={String(localPowerLevel)}
            options={rolePowerOptions}
            aria-label={t('room.members.role')}
            onChange={async (next) => {
              if (!client || !profileState.roomId || !profile) return;
              const newLevel = Number(next);
              const newLabel = rolePowerOptions.find((o) => o.value === next)?.label ?? roleLabel;
              const prevLevel = localPowerLevel;
              setLocalPowerLevel(newLevel);
              try {
                await client.setPowerLevel(profileState.roomId, profile.userId, newLevel);
                void queryClient.invalidateQueries({
                  queryKey: queryKeys.members(profileState.roomId),
                });
                void queryClient.invalidateQueries({
                  queryKey: queryKeys.roleHoldersOutside(profileState.roomId),
                });
                void queryClient.invalidateQueries({
                  queryKey: queryKeys.roomSettings(profileState.roomId),
                });
                toast.success(
                  t('room.settings.members.permissionsApplySuccess', {
                    name: profile.displayName,
                    level: newLabel,
                  })
                );
              } catch (err) {
                toast.error(
                  t('room.settings.permissions.saveFailed', {
                    error: getErrorMessage(err),
                  })
                );
                setLocalPowerLevel(prevLevel);
              }
            }}
          />
        ) : (
          profileState.roomId && (
            <span className={roleClass}>
              {roleMark}
              {roleLabel}
            </span>
          )
        )}
      </div>

      {extFields?.timezone && (
        <div className={css.infoRow}>
          <span className={css.infoIcon}>
            <ClockIcon size={14} />
          </span>
          <Tooltip content={extFields.timezone}>
            <span className={css.infoValue}>
              <LocalTime timeZone={extFields.timezone} />
            </span>
          </Tooltip>
        </div>
      )}

      {!isOwn && <VerificationRow client={client} userId={profile.userId} />}
      {!isOwn && <DeviceSummaryRow client={client} userId={profile.userId} />}
      {!isOwn && (
        <LastActiveRow client={client} userId={profile.userId} isOnline={presence === 'online'} />
      )}
      <StatusMessageRow client={client} userId={profile.userId} />
    </>
  );

  // On phones the two panes stack into one card, so the frame and effect wrap the whole card.
  const cosmetics = (
    <>
      {extFields?.profileEffect && <ProfileEffect effect={extFields.profileEffect} />}
      {extFields?.profileFrame && <ProfileFrame frame={extFields.profileFrame} client={client} />}
    </>
  );

  const memberActions = (
    <>
      {isKnock && canModerate && (
        <div className={css.modActions}>
          <Button
            variant="secondary"
            className={css.modActionBtn}
            loading={rejecting}
            onClick={handleReject}
          >
            <XIcon size={16} />
            {t('room.members.reject')}
          </Button>
          <Button
            variant="primary"
            className={css.modActionBtn}
            loading={approving}
            onClick={handleApprove}
          >
            <CheckIcon size={16} />
            {t('room.members.approve')}
          </Button>
        </div>
      )}

      {isOwn && profileState.source === 'userpanel' && (
        <div className={css.accountSwitcherSlot}>
          <AccountSwitcher
            onAddAccount={() => {
              handleClose();
              navigate('/welcome?add=1');
            }}
          />
        </div>
      )}
    </>
  );
  const bannerMedia = (
    <>
      {bannerLightboxOpen && (
        <MediaLightbox
          src={bannerSrc ?? undefined}
          name={profile.displayName}
          client={client}
          avatarMxc={ownAvatarMxc}
          avatarId={profile.userId}
          onClose={() => setBannerLightboxOpen(false)}
          onReplace={
            banner?.canModify
              ? () => {
                  setBannerLightboxOpen(false);
                  setTimeout(() => handleBannerEdit(), 100);
                }
              : undefined
          }
          onRemove={
            banner?.canModify
              ? () => {
                  setBannerLightboxOpen(false);
                  handleBannerRemove();
                }
              : undefined
          }
        />
      )}

      {banner?.canModify && (
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          className={css.hiddenInput}
          onChange={handleBannerFileChange}
        />
      )}
    </>
  );
  const bio = extFields?.bio && (
    <ExpandableBio
      text={extFields.bio}
      displayName={profile.displayName}
      plain={!showFull}
      open={bioOpen}
      onViewFull={() => setBioOpen(true)}
      onClose={() => setBioOpen(false)}
    />
  );
  const popoverStyle = washColor
    ? ({ '--card-accent': washColor } as React.CSSProperties)
    : undefined;
  const mutualCount = mutualRooms.length + mutualSpaces.length;
  const mutualSummary = [
    mutualSpaces.length > 0 && t('profile.mutualSpaces', { count: mutualSpaces.length }),
    mutualRooms.length > 0 && t('profile.mutualRooms', { count: mutualRooms.length }),
  ]
    .filter(Boolean)
    .join(' · ');
  if (!showFull) {
    const popoverPlacement: Placement = profileState.placement ?? 'right-start';
    return (
      <>
        <Popover
          open
          anchoredOnly
          popoverRef={popoverRef}
          onClose={() => {
            // Notes save on blur. Outside mousedown and Escape can unmount them first.
            const active = document.activeElement;
            if (active instanceof HTMLTextAreaElement && popoverRef.current?.contains(active)) {
              active.blur();
            }
            handleClose();
          }}
          outsidePressIgnoreRef={outsidePressIgnoreRef}
          anchorRect={profileState.anchorRect}
          placement={popoverPlacement}
          role="dialog"
          ariaLabel={profile.displayName}
          labelledBy={popoverTitleId}
          className={css.popoverCard}
          maxHeight={720}
        >
          {cosmetics}
          <div className={css.popoverInner} style={popoverStyle}>
            <div className={css.popoverCoverWrap}>
              <button
                type="button"
                className={css.popoverBanner}
                disabled={!bannerClickable}
                aria-label={t('settings.account.banner')}
                onClick={handleBannerClick}
              >
                {cover}
              </button>
              <button
                type="button"
                className={css.popoverExpandBtn}
                onClick={() => setExpanded(true)}
                aria-label={t('profile.viewFullScreen')}
                title={t('profile.viewFullScreen')}
              >
                <ArrowsOutSimpleIcon size={16} />
              </button>
            </div>
            <div className={css.popoverBody}>
              <div className={css.popoverTopRow}>
                <div className={css.popoverAvatarRow}>
                  <DecoratedAvatar decoration={extFields?.avatarDecoration ?? null} client={client}>
                    <button
                      type="button"
                      className={`${css.popoverAvatarWrap}${isOwn ? ` ${css.avatarWrapEditable}` : ''}`}
                      aria-label={isOwn ? t('presence.editProfile') : t('profile.viewFullScreen')}
                      onClick={isOwn ? openAccountSettings : () => setExpanded(true)}
                    >
                      <Avatar
                        name={profile.displayName}
                        id={profile.userId}
                        mxcUrl={ownAvatarMxc}
                        client={client ?? undefined}
                        size="xl"
                        placeholder="logo"
                        presence={dotPresence}
                      />
                      {isOwn && (
                        <div className={css.avatarEdit}>
                          <GearIcon size={20} />
                        </div>
                      )}
                    </button>
                  </DecoratedAvatar>
                  {avatarActions}
                </div>
                {nameSection(popoverTitleId)}
              </div>
              {!isOwn && mutualCount > 0 && (
                <button
                  type="button"
                  className={cardCss.viewBioButton}
                  onClick={() => {
                    setFullTab('mutual');
                    setExpanded(true);
                  }}
                >
                  {mutualSummary}
                </button>
              )}
              <ActivityCards activities={liveActivities} />
              {bio && <strong className={css.notesLabel}>{t('profile.cosmetics.aboutMe')}</strong>}
              {bio}
              {detailRows}
              {!isOwn && <NotesSection client={client} userId={profile.userId} />}
              {memberActions}
              {primaryActions}
              <button
                type="button"
                className={cardCss.viewProfileButton}
                onClick={() => setExpanded(true)}
              >
                {t('profile.viewFullProfile')}
              </button>
            </div>
          </div>
        </Popover>
        {bannerMedia}
      </>
    );
  }

  return (
    <>
      <div className={css.fullModalOverlay} role="presentation" onClick={handleClose} />
      <FocusTrap
        active
        focusTrapOptions={{
          escapeDeactivates: false,
          allowOutsideClick: true,
          // Start on the dialog itself, not the first icon: focusing "Copy link" opened its tooltip
          // over the profile the moment the card appeared.
          initialFocus: () => modalRef.current ?? false,
        }}
      >
        <div
          key="full-profile-modal"
          ref={modalRef}
          className={css.fullModal}
          style={
            washColor
              ? ({
                  '--card-accent': washColor,
                  borderColor: `color-mix(in srgb, var(--card-accent) 70%, ${vars.color.border})`,
                } as React.CSSProperties)
              : undefined
          }
          onPointerDown={(e) => {
            pressedOnMargin.current = e.target === e.currentTarget;
          }}
          onClick={(e) => {
            e.stopPropagation();
            // On phones the modal is a full-screen scroll area; a tap on the empty margin dismisses it.
            // A text selection dragged out of the card ends on the margin but did not start there.
            const pressed = pressedOnMargin.current;
            pressedOnMargin.current = false;
            if (pressed && e.target === e.currentTarget) handleClose();
          }}
          role="dialog"
          aria-modal="true"
          aria-labelledby={fullModalTitleId}
          tabIndex={-1}
        >
          <div className={css.fullModalCard} ref={sheetRef}>
            <div className={css.fullModalHandle} aria-hidden="true" />
            <div className={css.fullModalScroll} ref={scrollRef}>
              <div className={css.fullModalLeftWrap}>
                <div className={css.fullModalLeft}>
                  <div
                    className={css.coverWrap}
                    onClick={handleBannerClick}
                    style={bannerClickable ? { cursor: 'pointer' } : undefined}
                  >
                    {cover}
                  </div>

                  <div className={css.topRow}>
                    <div className={css.avatarRow}>
                      <DecoratedAvatar
                        decoration={extFields?.avatarDecoration ?? null}
                        client={client}
                      >
                        <div
                          className={`${css.avatarWrap}${isOwn ? ` ${css.avatarWrapEditable}` : ''}`}
                          onClick={handleAvatarClick}
                        >
                          <Avatar
                            name={profile.displayName}
                            id={profile.userId}
                            mxcUrl={ownAvatarMxc}
                            client={client ?? undefined}
                            size="lg"
                            placeholder="logo"
                            presence={dotPresence}
                          />
                          {isOwn && (
                            <div className={css.avatarEdit}>
                              <GearIcon size={16} />
                            </div>
                          )}
                        </div>
                      </DecoratedAvatar>

                      <div style={{ flex: 1 }} />

                      {avatarActions}
                    </div>

                    {nameSection(fullModalTitleId)}
                  </div>

                  {primaryActions}

                  {memberActions}
                  <ActivityCards activities={liveActivities} />
                  {bio}

                  {profileState.roomId && (
                    <MemberSinceRow
                      client={client}
                      roomId={profileState.roomId}
                      userId={profile.userId}
                    />
                  )}
                </div>
                {!isPhone && cosmetics}
              </div>

              <div className={css.fullModalRight}>
                <div className={css.fullModalHeader}>
                  <div className={css.fullModalTabs} role="tablist">
                    <button
                      type="button"
                      id={`${fullModalTitleId}-tab-info`}
                      role="tab"
                      className={css.fullModalTab}
                      aria-selected={fullTab === 'info'}
                      aria-controls={`${fullModalTitleId}-panel-info`}
                      onClick={() => setFullTab('info')}
                    >
                      {t('profile.tabs.details', { defaultValue: 'Details' })}
                    </button>
                    <button
                      type="button"
                      id={`${fullModalTitleId}-tab-activity`}
                      role="tab"
                      className={css.fullModalTab}
                      aria-selected={fullTab === 'activity'}
                      aria-controls={`${fullModalTitleId}-panel-activity`}
                      onClick={() => setFullTab('activity')}
                    >
                      {t('profile.tabs.activity', { defaultValue: 'Activity' })}
                    </button>
                    <button
                      type="button"
                      id={`${fullModalTitleId}-tab-mutual`}
                      role="tab"
                      className={css.fullModalTab}
                      aria-selected={fullTab === 'mutual'}
                      aria-controls={`${fullModalTitleId}-panel-mutual`}
                      onClick={() => setFullTab('mutual')}
                    >
                      {t('profile.tabs.mutualRooms', { defaultValue: 'Mutual Rooms' })}
                      <span className={css.fullModalTabBadge}>
                        {mutualRooms.length + mutualSpaces.length}
                      </span>
                    </button>
                  </div>
                  <button
                    type="button"
                    className={css.fullModalCloseBtn}
                    onClick={handleClose}
                    aria-label={t('common.close')}
                  >
                    <XIcon size={18} />
                  </button>
                </div>

                <div className={css.fullModalBody}>
                  {fullTab === 'mutual' && (
                    <div
                      className={cardCss.mutualList}
                      role="tabpanel"
                      id={`${fullModalTitleId}-panel-mutual`}
                      aria-labelledby={`${fullModalTitleId}-tab-mutual`}
                    >
                      {mutualSpaces.length > 0 && (
                        <>
                          <h4 className={cardCss.mutualHeading}>
                            {t('profile.mutualSpacesHeading')}
                          </h4>
                          {mutualSpaces.map((s: MutualRoom) => (
                            <button
                              key={s.roomId}
                              type="button"
                              className={cardCss.mutualItem}
                              onClick={() => {
                                navigate(`/space/${encodeURIComponent(s.roomId)}`);
                                handleClose();
                              }}
                            >
                              <Avatar
                                name={s.name}
                                id={s.roomId}
                                mxcUrl={s.avatarMxc}
                                client={client}
                                size="sm"
                              />
                              <span className={cardCss.mutualItemName}>{s.name}</span>
                            </button>
                          ))}
                        </>
                      )}
                      {mutualRooms.length > 0 && (
                        <>
                          <h4 className={cardCss.mutualHeading}>
                            {t('profile.mutualRoomsHeading')}
                          </h4>
                          {mutualRooms.map((r: MutualRoom) => (
                            <button
                              key={r.roomId}
                              type="button"
                              className={cardCss.mutualItem}
                              onClick={() => {
                                navigate(`/r/${encodeURIComponent(r.roomId)}`);
                                handleClose();
                              }}
                            >
                              <Avatar
                                name={r.name}
                                id={r.roomId}
                                mxcUrl={r.avatarMxc}
                                client={client}
                                size="sm"
                              />
                              <span className={cardCss.mutualItemName}>{r.name}</span>
                            </button>
                          ))}
                        </>
                      )}
                      {mutualRooms.length === 0 && mutualSpaces.length === 0 && (
                        <p className={css.note}>{t('profile.mutualEmpty')}</p>
                      )}
                    </div>
                  )}

                  {fullTab === 'info' && (
                    <div
                      style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}
                      role="tabpanel"
                      id={`${fullModalTitleId}-panel-info`}
                      aria-labelledby={`${fullModalTitleId}-tab-info`}
                    >
                      {detailRows}
                      {!isOwn && <NotesSection client={client} userId={profile.userId} />}
                    </div>
                  )}

                  {fullTab === 'activity' && (
                    <div
                      style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}
                      role="tabpanel"
                      id={`${fullModalTitleId}-panel-activity`}
                      aria-labelledby={`${fullModalTitleId}-tab-activity`}
                    >
                      <ActivityCards activities={liveActivities} />
                      <ActivityPanel room={null} userId={profile.userId} />
                    </div>
                  )}
                </div>
              </div>
            </div>
            {isPhone && cosmetics}
          </div>
        </div>
      </FocusTrap>

      {avatarLightboxOpen && (
        <MediaLightbox
          src={avatarSrc ?? undefined}
          name={profile.displayName}
          client={client}
          avatarMxc={ownAvatarMxc}
          avatarId={profile.userId}
          onClose={() => setAvatarLightboxOpen(false)}
          onReplace={
            isOwn
              ? () => {
                  setAvatarLightboxOpen(false);
                  setTimeout(() => avatarFileRef.current?.click(), 100);
                }
              : undefined
          }
          onRemove={
            isOwn
              ? () => {
                  setAvatarLightboxOpen(false);
                  handleRemoveOwnAvatar();
                }
              : undefined
          }
        />
      )}

      {bannerMedia}
      {isOwn && (
        <input
          ref={avatarFileRef}
          type="file"
          accept="image/*"
          className={css.hiddenInput}
          onChange={handleAvatarFileChange}
        />
      )}
    </>
  );
}
