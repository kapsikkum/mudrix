import {
  Suspense,
  lazy,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { Routes, Route, Navigate, useParams, useLocation, useNavigate } from 'react-router-dom';
import { useAtom, useAtomValue, useSetAtom } from 'jotai';
import {
  currentSpaceIdAtom,
  currentRoomIdAtom,
  themeEditorAtom,
  sidebarViewAtom,
  mobileDrawerOpenAtom,
  globalSearchOpenAtom,
  createSpaceOpenAtom,
  inboxOpenAtom,
  mobileYouOpenAtom,
  membersPanelOpenAtom,
  spaceMembersPanelOpenAtom,
  widgetsPanelOpenAtom,
  mediaPanelOpenAtom,
  pendingEventJumpAtom,
  threadsPanelViewAtom,
  threadPanelExpandedAtom,
  panelRoomIdAtom,
  roomChatPanelOpenAtom,
  roomChatRoomIdAtom,
  closeRoomChatAtom,
  openRoomChatAtom,
  setSidePanelContextAtom,
  isInCallAtom,
  callActionsAtom,
  callRoomIdAtom,
  callEffectiveViewAtom,
  settingsOpenAtom,
  settingsPageAtom,
  userProfileAtom,
} from '@/app/store/atoms';
import { commandActionsAtom } from '@/app/store/atoms/call';
import type { SidebarView } from '@/app/store/atoms';
import { mergeHomeAndDmsAtom } from '@/app/store/atoms/settings';
import { ImagePacksProvider } from '@/app/hooks/useImagePacks';
import { useSyncReady } from '@/app/hooks/useSync';
import { useMatrixToLinks } from '@/app/hooks/useMatrixToLinks';
import { useSettingsSync } from '@/app/hooks/useSettingsSync';
import { useActivitySharing } from '@/app/hooks/useActivitySharing';
import { useStreamerMode } from '@/app/hooks/useStreamerMode';
import { useVerification } from '@/app/hooks/useVerification';
import { useSessionVerification } from '@/app/hooks/useSessionVerification';
import { useSessionKeysCheck } from '@/app/hooks/useSessionKeysCheck';
import { useSignInVerificationPrompt } from '@/app/hooks/useSignInVerificationPrompt';
import {
  isEditableTarget,
  isModOnly,
  shortcutKey,
} from '@/app/features/keyboardShortcuts/keyEvents';
import { useGlobalKeysPermissionWatch, useVoiceKeybinds } from '@/app/hooks/useKeybinds';
import { IS_MAC } from '@/app/util/platform';
import { getMatrixClientOrNull, logout, onSessionInvalid } from '@/client/initMatrix';
import { useEnsureMudrixUserFlag } from '@/app/hooks/useExtendedProfile';
import { roomsByIdAtom, useRoom, useSpaceGraph, useUserId } from '@/app/data';
import { useVoiceChannelFlag } from '@/app/features/room/voiceChannel';
import { RoomRolesProvider } from '@/app/features/space/RoomRolesContext';
import { isChildOfSpace, findParentSpaceId, isVoiceRoom } from '@/util/matrix';
import { Timeline } from '@/app/features/timeline';
import { TitleBar, TitleBarSearch } from '@/app/components/TitleBar';
import { Inbox, MobileInboxPage } from '@/app/features/inbox';
import { MobileSettingsHome } from '@/app/features/settings/MobileSettingsHome';
import { useMediaQuery } from '@/app/hooks/useMediaQuery';
import { ListIcon } from '@phosphor-icons/react';
import { SIDE_PANEL_OVERLAY_QUERY, TABLET_QUERY } from '@/const/breakpoints';
import { useBackToClose } from '@/app/hooks/useBackToClose';
import { useEscape } from '@/app/hooks/useEscape';
import { useClosingPanel } from '@/app/hooks/useClosingPanel';
import { SWIPE_DRAWER_ATTR, SWIPE_SCRIM_ATTR, useSwipePanels } from '@/app/hooks/useSwipePanels';
import { useEdgeSwipeBack, useLongPressContextMenu } from '@/app/hooks/useTouchGestures';
import { TOUCH_FIRST_QUERY } from '@/theme/uiDensity';
import { AccountSwitchGuard } from '@/app/components/AccountSwitchGuard';
import { CallLayer } from '@/app/features/calls/CallLayer';
import { ReturnToCallBar } from '@/app/features/calls/ReturnToCallBar';
import { useJoinVoiceRoom } from '@/app/features/calls/useJoinVoiceRoom';
import { CallContainerProvider, CallContainer } from '@/app/features/calls/CallContainer';
import { CallController } from '@/app/features/calls/CallController';
import { WatchTogetherController } from '@/app/features/calls/watchTogether/WatchTogetherController';
import { useTranslation } from 'react-i18next';
import { useClientNotifications } from './hooks/useClientNotifications';
import { useRecordLastRoom, useSwitchContext } from './hooks/useContextNavigation';
import { useFaviconBadge } from '@/app/hooks/useFaviconBadge';
import { useDocumentTitle } from '@/app/hooks/useDocumentTitle';
import { registerNotificationServiceWorker } from '@/app/hooks/useNotifications';
import { useUpdateCheck } from '@/app/hooks/useUpdateCheck';
import { usePresenceSender } from '@/app/hooks/usePresenceSender';
import { useBindFavouriteRooms } from '@/app/hooks/useBindFavouriteRooms';
import { useSpaceNicknameSync } from '@/app/hooks/useSpaceNicknames';
import { useMudrixStateWatch } from '@/app/features/space/mudrixRoomState';
import { usePresenceListener } from '@/app/hooks/usePresenceListener';
import { useConnectionStatusWatcher } from '@/app/hooks/useConnectionStatus';
import { useCustomStatusSync } from '@/app/features/status/customStatus';
import { useSavedMessagesSync } from '@/app/hooks/useSavedMessagesSync';
import { useReminderDelivery } from '@/app/hooks/useReminderDelivery';
import { useAutoJoinSpaceRooms } from '@/app/hooks/useAutoJoinSpaceRooms';
import { useFollowSpaceUpgrades } from '@/app/features/space/upgrade/useFollowSpaceUpgrades';
import { useVoiceMoves } from '@/app/features/voice/useVoiceMoves';
import { UpdateButton } from '@/app/components/UpdateButton/UpdateButton';
import { EncryptionWarningButton } from '@/app/components/EncryptionWarningButton/EncryptionWarningButton';
import { HelpButton } from '@/app/components/HelpButton/HelpButton';
import { SpacesList } from './SpacesList';
import { MobileTabBar } from './MobileTabBar';
import { useMobileListOpen } from './hooks/useMobileListOpen';
import { RoomListPanel } from './RoomListPanel';
import { MembersSidebar } from './MembersSidebar';
import * as sidebarCss from './MembersSidebar.css';
import * as threadPanelCss from './ThreadPanel.css';
import * as sidePanelCss from './SidePanel.css';
import { ThreadPanel } from './ThreadPanel';
import { ThreadListPanel } from './ThreadListPanel';
import { MediaPanel } from './MediaPanel';
import { VoiceRoomChatPanel } from './VoiceRoomChatPanel';
import { WidgetsPanel } from '@/app/features/widget/WidgetsPanel';
import { VoiceRoomStage } from '@/app/features/calls/VoiceRoomStage';
import { MobileHeader } from './MobileHeader';
import { GlobalModals } from './GlobalModals';
import { SpaceOverview } from './SpaceOverview';
import { ActiveNowPanel } from './ActiveNowPanel';
import { InviteScreen } from '@/app/features/inbox/InviteScreen';
import { FriendsPage } from './FriendsPage';
import { HomeWelcome } from './HomeWelcome';
import { NotJoinedScreen } from './NotJoinedScreen';
import { useNotJoined } from './hooks/useNotJoined';
import { useFriendsState } from '@/app/features/inbox/useFriends';
import {
  FRIENDSHIP_LINK_LOOKUP_TIMEOUT_MS,
  friendshipLinkDecision,
  friendshipListMatchKey,
  friendshipLookupStale,
  friendshipRedirectKey,
} from './friendshipLink';
import * as css from './ClientLayout.css';

// Small and rarely opened: loaded the first time someone edits a theme.
const ThemeEditorPanel = lazy(() =>
  import('@/app/features/themeEditor/ThemeEditorPanel').then((m) => ({
    default: m.ThemeEditorPanel,
  }))
);

function HomePage() {
  const client = getMatrixClientOrNull();
  return (
    <div className={css.homeLayout}>
      {client && <HomeWelcome client={client} />}
      {client && <ActiveNowPanel client={client} />}
    </div>
  );
}

function FriendsRoute() {
  const client = getMatrixClientOrNull();
  return (
    <div className={css.homeLayout}>
      {client && <FriendsPage client={client} />}
      {client && <ActiveNowPanel client={client} />}
    </div>
  );
}

const RoomPage = memo(function RoomPage() {
  const { roomId } = useParams<{ roomId: string }>();
  const client = getMatrixClientOrNull();
  const decodedRoomId = roomId ? decodeURIComponent(roomId) : null;
  const room = useRoom(decodedRoomId);
  // A text room can be dedicated as a voice channel; the flag loads here for the room being opened.
  useVoiceChannelFlag(decodedRoomId);
  const notJoined = useNotJoined(decodedRoomId);
  const navigate = useNavigate();
  const location = useLocation();
  const setUserProfile = useSetAtom(userProfileAtom);
  const { friends, loaded: friendsLoaded } = useFriendsState(client);
  // A direct /r/ or /dm/ link to a hidden friendship room opens the counterparty's profile, not
  // a timeline. Validated friendship rooms are never listed, so a listed room (ordinary, or a
  // friendship-typed room the core left visible) is never intercepted and never looked up.
  // An unlisted room is resolved by the core's per-room lookup, which covers duplicate
  // friendship rooms individually and applies the closed/ignored privacy rules; the loaded
  // friends list is only a fast path while that lookup is pending (see friendshipLink.ts).
  // A lookup failure — an error or the timeout below — settles as failed (`unresolved`),
  // never as ordinary: the room may be a hidden friendship, so it gets the bounded
  // not-joined/preview screen instead of a timeline, without waiting forever. A lookup that
  // answers (peer or none) is definitive and reaches the normal page as before; ordinary
  // rooms answer none at once, far inside the timeout.
  // The redirect replaces the history entry (pushing Home would make Back revisit the friendship
  // link and redirect again, a loop) and the once-per-navigation guard keeps a re-render or a
  // strict double effect from firing it twice for the identical URL; a different room — or the
  // same room at a different URL, e.g. after the notification param stripping in
  // useClientNotifications navigates back to this route without its query — re-arms it.
  const roomListed = room !== null;
  const [peerLookup, setPeerLookup] = useState<{
    roomId: string;
    peerUserId: string | null;
    /** True when the lookup timed out or errored instead of answering (see the doc above). */
    failed: boolean;
    /** The friends-list match present when the lookup started (see friendshipLookupStale). */
    matchKey: string | null;
  } | null>(null);
  const matchKey = friendshipListMatchKey(decodedRoomId, friendsLoaded, friends);
  const lookupForRoom = peerLookup?.roomId === decodedRoomId ? peerLookup : null;
  // A settled-none answer older than a matching friendship is asked again; until it
  // answers, the decision treats the lookup as pending.
  const lookupStale = lookupForRoom !== null && friendshipLookupStale(lookupForRoom, matchKey);
  useEffect(() => {
    if (!client || !decodedRoomId) return;
    if (roomListed) {
      // A room that (re)appears in the list is ordinary; forget any settled lookup for it so
      // a later re-hiding looks it up again instead of reusing a stale ordinary answer.
      setPeerLookup((prev) => (prev?.roomId === decodedRoomId ? null : prev));
      return;
    }
    if (lookupForRoom && !lookupStale) return;
    let cancelled = false;
    let finished = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const settle = (peerUserId: string | null, failed = false) => {
      if (cancelled || finished) return;
      finished = true;
      if (timer !== undefined) clearTimeout(timer);
      setPeerLookup({ roomId: decodedRoomId, peerUserId, failed, matchKey });
    };
    timer = setTimeout(() => settle(null, true), FRIENDSHIP_LINK_LOOKUP_TIMEOUT_MS);
    void (async () => {
      try {
        settle((await client.friendshipPeerForRoom(decodedRoomId)) ?? null);
      } catch {
        settle(null, true);
      }
    })();
    return () => {
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [client, decodedRoomId, lookupForRoom, lookupStale, matchKey, roomListed]);
  const friendshipDecision = friendshipLinkDecision({
    roomId: decodedRoomId,
    roomListed,
    peerUserId: lookupForRoom && !lookupStale ? lookupForRoom.peerUserId : undefined,
    peerLookupFailed: lookupForRoom && !lookupStale ? lookupForRoom.failed : false,
    friendsLoaded,
    friends,
    ownUserId: client?.userId() ?? null,
  });
  const friendshipUserId =
    friendshipDecision.kind === 'friendship' ? friendshipDecision.userId : null;
  const redirectedRef = useRef<string | null>(null);
  const routeKey = location.pathname + location.search + location.hash;
  useEffect(() => {
    if (!friendshipUserId || !decodedRoomId) return;
    const key = friendshipRedirectKey(`${decodedRoomId}\n${routeKey}`, friendshipUserId);
    if (redirectedRef.current === key) return;
    redirectedRef.current = key;
    setUserProfile({
      userId: friendshipUserId,
      anchorRect: {
        top: window.innerHeight / 2,
        left: window.innerWidth / 2,
        width: 1,
        height: 1,
      },
    });
    navigate('/', { replace: true });
  }, [decodedRoomId, friendshipUserId, navigate, routeKey, setUserProfile]);
  if (!client || !decodedRoomId) return null;
  // 'wait' renders nothing yet (bounded by the lookup timeout); 'friendship' renders
  // nothing while the redirect effect above replaces the navigation.
  if (friendshipDecision.kind === 'wait' || friendshipDecision.kind === 'friendship') {
    return null;
  }
  // Failed lookup: the room's kind is unknown and it may be a hidden friendship, so it
  // never reaches a timeline. The bounded outcome is the same preview/not-joined screen an
  // unlisted room gets — reachable, terminal, and recoverable by reloading once the core
  // answers; a room that (re)appears in the list clears the failure and navigates normally.
  if (friendshipDecision.kind === 'unresolved') {
    return <NotJoinedScreen roomId={decodedRoomId} />;
  }
  if (room?.isInvite) return <InviteScreen roomId={decodedRoomId} />;
  if (notJoined) return <NotJoinedScreen roomId={decodedRoomId} />;
  if (room && isVoiceRoom(room)) {
    return <VoiceRoomStage key={decodedRoomId} client={client} roomId={decodedRoomId} />;
  }
  return (
    <RoomRolesProvider roomId={decodedRoomId}>
      <Timeline key={decodedRoomId} client={client} roomId={decodedRoomId} />
    </RoomRolesProvider>
  );
});

function SpaceOverviewPage() {
  const { spaceId } = useParams<{ spaceId: string }>();
  if (!spaceId) return null;
  const decodedSpaceId = decodeURIComponent(spaceId);
  return <SpaceOverview spaceId={decodedSpaceId} />;
}

export function ClientLayout() {
  const { t } = useTranslation();
  const client = getMatrixClientOrNull();
  useActivitySharing(client);
  const [currentSpaceId, setCurrentSpaceId] = useAtom(currentSpaceIdAtom);
  const [sidebarView, setSidebarView] = useAtom(sidebarViewAtom);
  const setDrawerOpen = useSetAtom(mobileDrawerOpenAtom);

  const currentSpaceIdRef = useRef(currentSpaceId);
  currentSpaceIdRef.current = currentSpaceId;
  const spaceGraph = useSpaceGraph();
  const spaceGraphRef = useRef(spaceGraph);
  spaceGraphRef.current = spaceGraph;
  const roomsById = useAtomValue(roomsByIdAtom);

  const switchContext = useSwitchContext();
  const handleSelectView = useCallback(
    (view: SidebarView, spaceId?: string | null) => {
      const nextSpaceId = spaceId ?? null;
      if (view === sidebarView && (view !== 'space' || nextSpaceId === currentSpaceId)) return;
      switchContext(view, nextSpaceId);
    },
    [sidebarView, currentSpaceId, switchContext]
  );

  const location = useLocation();
  useRecordLastRoom();
  useFollowSpaceUpgrades();

  useDocumentTitle();
  // Close the mobile sidebar drawer whenever the route changes, except on Home/DMs/space
  // switches, which keep it open so a room can be picked from the new list
  const keepDrawer = (location.state as { keepDrawer?: boolean } | null)?.keepDrawer === true;
  const keepDrawerRef = useRef(keepDrawer);
  keepDrawerRef.current = keepDrawer;
  useEffect(() => {
    if (!keepDrawerRef.current) setDrawerOpen(false);
  }, [location.pathname, setDrawerOpen]);
  const spaceOverviewMatch = location.pathname.match(/^\/space\/(.+)/);
  const spaceOverviewSpaceId = spaceOverviewMatch
    ? decodeURIComponent(spaceOverviewMatch[1])
    : null;
  const roomMatch = location.pathname.match(/^\/(?:r|dm)\/(.+)/);
  const currentRoomId = roomMatch ? decodeURIComponent(roomMatch[1]) : null;
  const sidebarRoomId = spaceOverviewSpaceId ?? currentRoomId;

  const [selectedRoomId, setCurrentRoomId] = useAtom(currentRoomIdAtom);

  // Extract stable values from mutable location.state
  const navState = location.state as
    { sidebarView?: SidebarView; currentSpaceId?: string | null } | null | undefined;
  const stateSidebar = navState?.sidebarView;
  const stateSpaceId = navState?.currentSpaceId;

  // Sync sidebar/space/room atoms with the current URL
  useLayoutEffect(() => {
    const path = location.pathname;

    const dmMatch = path.match(/^\/dm\/(.+)/);
    if (dmMatch) {
      const roomId = decodeURIComponent(dmMatch[1]);
      setSidebarView(stateSidebar ?? 'dms');
      setCurrentSpaceId(stateSpaceId !== undefined ? stateSpaceId : null);
      setCurrentRoomId(roomId);
      return;
    }

    const spaceMatch = path.match(/^\/space\/(.+)/);
    if (spaceMatch) {
      const spaceId = decodeURIComponent(spaceMatch[1]);
      setSidebarView(stateSidebar ?? 'space');
      setCurrentSpaceId(stateSpaceId ?? spaceId);
      setCurrentRoomId(null);
      return;
    }

    const roomMatch = path.match(/^\/r\/(.+)/);
    if (roomMatch) {
      const roomId = decodeURIComponent(roomMatch[1]);
      setCurrentRoomId(roomId);

      if (stateSidebar !== undefined || stateSpaceId !== undefined) {
        if (stateSidebar !== undefined) setSidebarView(stateSidebar);
        if (stateSpaceId !== undefined) setCurrentSpaceId(stateSpaceId);
        return;
      }

      const graph = spaceGraphRef.current;
      const keepSpaceId = !client
        ? null
        : currentSpaceIdRef.current && isChildOfSpace(roomId, currentSpaceIdRef.current, graph)
          ? currentSpaceIdRef.current
          : findParentSpaceId(roomId, graph);
      setSidebarView(keepSpaceId ? 'space' : 'home');
      setCurrentSpaceId(keepSpaceId);
      return;
    }

    if (path === '/' || path === '/friends') {
      setSidebarView(stateSidebar ?? 'home');
      setCurrentSpaceId(stateSpaceId !== undefined ? stateSpaceId : null);
      setCurrentRoomId(null);
    }
  }, [
    location.pathname,
    stateSidebar,
    stateSpaceId,
    client,
    setSidebarView,
    setCurrentSpaceId,
    setCurrentRoomId,
  ]);

  // When space graph finishes loading asynchronously, ensure the room's parent space is selected
  useEffect(() => {
    if (stateSidebar !== undefined || stateSpaceId !== undefined) return;
    const path = location.pathname;
    const roomMatch = path.match(/^\/r\/(.+)/);
    if (!roomMatch || !client) return;
    const roomId = decodeURIComponent(roomMatch[1]);
    const keepSpaceId =
      currentSpaceIdRef.current && isChildOfSpace(roomId, currentSpaceIdRef.current, spaceGraph)
        ? currentSpaceIdRef.current
        : findParentSpaceId(roomId, spaceGraph);
    if (keepSpaceId && keepSpaceId !== currentSpaceIdRef.current) {
      setSidebarView('space');
      setCurrentSpaceId(keepSpaceId);
    }
  }, [
    spaceGraph,
    location.pathname,
    stateSidebar,
    stateSpaceId,
    client,
    setSidebarView,
    setCurrentSpaceId,
  ]);

  // Direct chats are listed in Home then, so there is no DMs view to stay in
  const mergeHomeAndDms = useAtomValue(mergeHomeAndDmsAtom);
  useLayoutEffect(() => {
    if (mergeHomeAndDms && sidebarView === 'dms') setSidebarView('home');
  }, [mergeHomeAndDms, sidebarView, setSidebarView]);

  const openGlobalSearch = useSetAtom(globalSearchOpenAtom);
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && shortcutKey(e) === 'k') {
        e.preventDefault();
        openGlobalSearch(true);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [openGlobalSearch]);

  const navigate = useNavigate();
  useEffect(() => {
    const keyStep = (e: KeyboardEvent): -1 | 1 | null => {
      if (e.shiftKey) return null;
      if (IS_MAC && isModOnly(e) && !e.altKey) {
        if (e.code === 'BracketLeft') return -1;
        if (e.code === 'BracketRight') return 1;
        return null;
      }
      if (!e.altKey || e.ctrlKey || e.metaKey) return null;
      if (IS_MAC && isEditableTarget(e)) return null;
      if (e.key === 'ArrowLeft') return -1;
      if (e.key === 'ArrowRight') return 1;
      return null;
    };
    const handler = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const step = keyStep(e);
      if (!step) return;
      e.preventDefault();
      const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
      if (step === -1 && idx <= 0) return;
      navigate(step);
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [navigate]);

  // Keyboard shortcuts settings
  const openSettings = useSetAtom(settingsOpenAtom);
  const setSettingsPage = useSetAtom(settingsPageAtom);
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && shortcutKey(e) === '/') {
        e.preventDefault();
        setSettingsPage('keybinds');
        openSettings(true);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [openSettings, setSettingsPage]);

  const setInboxOpen = useSetAtom(inboxOpenAtom);
  const setCreateSpaceOpen = useSetAtom(createSpaceOpenAtom);
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !isModOnly(e) || e.altKey) return;
      const key = shortcutKey(e);
      if (key === 'i' && !e.shiftKey && !isEditableTarget(e)) {
        e.preventDefault();
        setInboxOpen((open) => !open);
      } else if (key === 'n' && e.shiftKey) {
        e.preventDefault();
        setCreateSpaceOpen({ open: true });
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [setInboxOpen, setCreateSpaceOpen]);

  const syncReady = useSyncReady();

  useSettingsSync(client);
  useMatrixToLinks(client);

  // Session expiry
  useEffect(() => {
    if (!client) return;
    return onSessionInvalid(() => {
      void logout(client.userId());
    });
  }, [client]);

  // Security
  useVerification(client);
  useSessionVerification(client, syncReady);
  useSessionKeysCheck(client, syncReady);
  useSignInVerificationPrompt();

  const callActions = useAtomValue(callActionsAtom);
  const isInCall = useAtomValue(isInCallAtom);
  const startCall = callActions?.start;
  const hangupCall = callActions?.hangup;
  const callToggleMute = callActions?.toggleMute;
  const callToggleDeafen = callActions?.toggleDeafen;
  const callToggleVideo = callActions?.toggleVideo;
  const callToggleScreenShare = callActions?.toggleScreenshare;

  const placeCall = useCallback(
    async (roomId: string) => {
      if (!client || !startCall) return;
      if (!roomsById.has(roomId)) return;
      await startCall(roomId, { voiceOnly: true, presentation: 'room', ring: true });
    },
    [client, startCall, roomsById]
  );

  const joinVoiceRoom = useJoinVoiceRoom(client);

  const setCommandActions = useSetAtom(commandActionsAtom);
  useEffect(() => {
    setCommandActions({
      placeCall,
      joinVoice: joinVoiceRoom,
      hangup: hangupCall,
    });
    return () => setCommandActions(null);
  }, [placeCall, joinVoiceRoom, hangupCall, setCommandActions]);

  // Keyboard shortcuts
  const [membersPanelOpen, setMembersPanelOpen] = useAtom(membersPanelOpenAtom);
  const [spaceMembersPanelOpen, setSpaceMembersPanelOpen] = useAtom(spaceMembersPanelOpenAtom);
  // The room members panel is hidden on a space overview
  const membersPanelVisible = spaceOverviewSpaceId ? spaceMembersPanelOpen : membersPanelOpen;
  const setMembersVisible = spaceOverviewSpaceId ? setSpaceMembersPanelOpen : setMembersPanelOpen;
  const [threadsPanelView, setThreadsPanelView] = useAtom(threadsPanelViewAtom);
  const threadPanelExpanded = useAtomValue(threadPanelExpandedAtom);

  const [threadsClosing, setThreadsClosing] = useState(false);
  const closeThreadsTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancelThreadsClose = useCallback(() => {
    if (closeThreadsTimer.current !== null) {
      clearTimeout(closeThreadsTimer.current);
      closeThreadsTimer.current = null;
    }
    setThreadsClosing(false);
  }, []);

  const closeThreads = useCallback(() => {
    if (!threadsPanelView) return;
    setThreadsClosing(true);
    if (closeThreadsTimer.current !== null) clearTimeout(closeThreadsTimer.current);
    closeThreadsTimer.current = setTimeout(() => {
      setThreadsPanelView(null);
      setThreadsClosing(false);
      closeThreadsTimer.current = null;
    }, 220);
  }, [threadsPanelView, setThreadsPanelView]);

  useEffect(() => () => cancelThreadsClose(), [cancelThreadsClose]);

  // A fresh open request cancels an in-flight closing animation
  useEffect(() => {
    if (threadsPanelView) cancelThreadsClose();
  }, [threadsPanelView, cancelThreadsClose]);

  // Voice-room chat panel (opened via the room list's "Open chat" action)
  const roomChatOpen = useAtomValue(roomChatPanelOpenAtom);
  const [widgetsPanelOpen, setWidgetsPanelOpen] = useAtom(widgetsPanelOpenAtom);
  // A room's widgets: not on a space overview or the home page
  const widgetsPanelVisible = widgetsPanelOpen && !spaceOverviewSpaceId && !!currentRoomId;
  const hideWidgetsPanel = useCallback(() => setWidgetsPanelOpen(false), [setWidgetsPanelOpen]);
  // As a bottom sheet the panel slides away before it unmounts
  const {
    closing: widgetsClosing,
    requestClose: closeWidgetsPanel,
    cancel: cancelWidgetsClose,
  } = useClosingPanel(widgetsPanelVisible, hideWidgetsPanel, SIDE_PANEL_OVERLAY_QUERY);
  const [mediaPanelOpen, setMediaPanelOpen] = useAtom(mediaPanelOpenAtom);
  const currentRoom = currentRoomId ? roomsById.get(currentRoomId) : undefined;
  const mediaPanelVisible =
    mediaPanelOpen && !spaceOverviewSpaceId && !!currentRoom && !currentRoom.isInvite;
  const hideMediaPanel = useCallback(() => setMediaPanelOpen(false), [setMediaPanelOpen]);
  const {
    closing: mediaClosing,
    requestClose: closeMediaPanel,
    cancel: cancelMediaClose,
  } = useClosingPanel(mediaPanelVisible, hideMediaPanel, SIDE_PANEL_OVERLAY_QUERY);
  // Closing the Media sheet gives focus back to whatever opened it (the header's More menu, the
  // media toggle, …), when that element is still there and focus has not already moved on.
  const mediaOpenerRef = useRef<HTMLElement | null>(null);
  const mediaWasVisibleRef = useRef(false);
  useEffect(() => {
    const wasVisible = mediaWasVisibleRef.current;
    if (mediaPanelVisible && !wasVisible) {
      const active = document.activeElement;
      if (active instanceof HTMLElement && active !== document.body) {
        mediaOpenerRef.current = active;
      }
    } else if (!mediaPanelVisible && wasVisible) {
      const opener = mediaOpenerRef.current;
      mediaOpenerRef.current = null;
      const active = document.activeElement;
      const focusInPanel =
        active instanceof HTMLElement && active.closest('[data-side-panel]') !== null;
      const focusStillWithOpener = active === opener;
      if (
        opener?.isConnected &&
        (active === document.body || focusInPanel || focusStillWithOpener)
      ) {
        opener.focus({ preventScroll: true });
      }
    }
    mediaWasVisibleRef.current = mediaPanelVisible;
  }, [mediaPanelVisible]);
  const roomChatRoomId = useAtomValue(roomChatRoomIdAtom);
  const closeRoomChat = useSetAtom(closeRoomChatAtom);
  const openRoomChat = useSetAtom(openRoomChatAtom);
  const callRoomId = useAtomValue(callRoomIdAtom);
  const callView = useAtomValue(callEffectiveViewAtom);
  const setPendingJump = useSetAtom(pendingEventJumpAtom);
  const jumpToRoomEvent = useCallback(
    (eventId: string) => {
      if (!currentRoomId) return;
      setPendingJump({ roomId: currentRoomId, eventId });
      // On phones the panel is a sheet over the chat
      if (window.matchMedia(SIDE_PANEL_OVERLAY_QUERY).matches) closeMediaPanel();
      const callCoversChat = callRoomId === currentRoomId && callView === 'fullscreen';
      if (isVoiceRoom(currentRoom) || callCoversChat) openRoomChat(currentRoomId);
    },
    [
      currentRoomId,
      currentRoom,
      setPendingJump,
      closeMediaPanel,
      callRoomId,
      callView,
      openRoomChat,
    ]
  );
  const jumpFromThread = useCallback(
    (eventId: string) => {
      closeThreads();
      jumpToRoomEvent(eventId);
    },
    [closeThreads, jumpToRoomEvent]
  );
  const [roomChatClosing, setRoomChatClosing] = useState(false);
  const roomChatCloseTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancelRoomChatClose = useCallback(() => {
    if (roomChatCloseTimer.current !== null) {
      clearTimeout(roomChatCloseTimer.current);
      roomChatCloseTimer.current = null;
    }
    setRoomChatClosing(false);
  }, []);

  const closeRoomChatPanel = useCallback(() => {
    if (!roomChatOpen) return;
    setRoomChatClosing(true);
    if (roomChatCloseTimer.current !== null) clearTimeout(roomChatCloseTimer.current);
    roomChatCloseTimer.current = setTimeout(() => {
      closeRoomChat();
      setRoomChatClosing(false);
      roomChatCloseTimer.current = null;
    }, 220);
  }, [roomChatOpen, closeRoomChat]);

  useEffect(() => () => cancelRoomChatClose(), [cancelRoomChatClose]);

  useEffect(() => {
    if (roomChatOpen) cancelRoomChatClose();
  }, [roomChatOpen, cancelRoomChatClose]);

  useEffect(() => {
    if (!roomChatOpen || !roomChatRoomId) return;
    // The atom, not the URL: the router applies navigations in a transition, so the URL can
    // still show the previous room for a render after the chat was opened for the new one
    const room = selectedRoomId ? roomsById.get(selectedRoomId) : null;
    const sameRoom = !!room && room.id === roomChatRoomId;
    // Voice rooms have no timeline, so the panel is always the chat surface there.
    const voiceRoomChat = !!room && isVoiceRoom(room);
    // Normal rooms keep their own timeline visible except while a fullscreen call covers it.
    const callCoversTimeline = callRoomId === roomChatRoomId && callView === 'fullscreen';
    // Moving between voice rooms keeps the chat open, now for the new room
    if (room && voiceRoomChat && !room.isInvite && !sameRoom) openRoomChat(room.id);
    else if (!sameRoom || (!voiceRoomChat && !callCoversTimeline)) closeRoomChatPanel();
  }, [
    roomChatOpen,
    roomChatRoomId,
    selectedRoomId,
    roomsById,
    callRoomId,
    callView,
    closeRoomChatPanel,
    openRoomChat,
  ]);

  const setPanelRoomId = useSetAtom(panelRoomIdAtom);
  // Scope the remembered thread panel to the selected room before paint, so the
  // panel for the previous room never shows over the new one.
  useLayoutEffect(() => {
    setPanelRoomId(currentRoomId);
  }, [currentRoomId, setPanelRoomId]);

  useEffect(() => {
    cancelThreadsClose();
    cancelWidgetsClose();
    cancelMediaClose();
  }, [currentRoomId, cancelThreadsClose, cancelWidgetsClose, cancelMediaClose]);

  useEffect(() => {
    if (membersPanelOpen) cancelThreadsClose();
  }, [membersPanelOpen, cancelThreadsClose]);

  useEffect(() => {
    if (spaceOverviewSpaceId) setSpaceMembersPanelOpen(false);
  }, [spaceOverviewSpaceId, setSpaceMembersPanelOpen]);

  useGlobalKeysPermissionWatch();
  useVoiceKeybinds(isInCall, {
    toggleMute: callToggleMute ?? (() => {}),
    toggleDeafen: callToggleDeafen ?? (() => {}),
    toggleVideo: callToggleVideo ?? (() => {}),
    disconnect: hangupCall ?? (() => {}),
    toggleScreenShare: callToggleScreenShare ?? (() => {}),
  });

  useClientNotifications();
  useEnsureMudrixUserFlag(client);

  useEffect(() => {
    registerNotificationServiceWorker();
  }, []);

  useFaviconBadge();
  useUpdateCheck();

  usePresenceSender(client);
  useStreamerMode();
  useBindFavouriteRooms();
  useSpaceNicknameSync(client);
  useMudrixStateWatch(client);
  usePresenceListener(client);
  useConnectionStatusWatcher();
  useCustomStatusSync(client);
  useSavedMessagesSync(client);
  useReminderDelivery(client);
  useAutoJoinSpaceRooms(client);
  const myUserId = useUserId();
  useVoiceMoves(client, joinVoiceRoom, myUserId);

  const isMobile = useMediaQuery('(max-width: 768px)');
  const touchFirst = useMediaQuery(TOUCH_FIRST_QUERY);
  useLongPressContextMenu(touchFirst);
  useEdgeSwipeBack(touchFirst && isMobile);
  const mobileListOpen = useMobileListOpen();
  // Touch tablets keep the title bar and the chat's width: the sidebar is a drawer there.
  const isTablet = useMediaQuery(TABLET_QUERY);
  const drawerOpen = useAtomValue(mobileDrawerOpenAtom);
  const tabletDrawerOpen = isTablet && drawerOpen;
  useSwipePanels({
    enabled: touchFirst && (isMobile || isTablet),
    // The sidebar is a drawer on touch tablets and in the browser's phone layout.
    leftDrawer: true,
    leftOpen: tabletDrawerOpen || drawerOpen,
    setLeftOpen: setDrawerOpen,
    canOpenRight:
      !mobileListOpen &&
      !!sidebarRoomId &&
      !membersPanelVisible &&
      !threadsPanelView &&
      !roomChatOpen &&
      !mediaPanelVisible &&
      !widgetsPanelVisible,
    openRight: () => setMembersVisible(true),
    leftEdgeOwned: isMobile,
  });

  // Where the side panels are overlays (phones, touch tablets), the browser's back button dismisses
  // them. Back from a room opens the room list (the sidebar drawer) instead of leaving the page; the
  // list opened that way has no history entry of its own, so a second Back leaves as normal.
  const panelsOverlay = useMediaQuery(SIDE_PANEL_OVERLAY_QUERY);
  // Too narrow for the members panel beside the chat: close it (it can be reopened as an
  // overlay). Closing on the layout change, not on every render, leaves a panel the person opens
  // at this width alone.
  useEffect(() => {
    if (!panelsOverlay) return;
    setMembersPanelOpen(false);
    setSpaceMembersPanelOpen(false);
  }, [panelsOverlay, setMembersPanelOpen, setSpaceMembersPanelOpen]);
  const backCloses = panelsOverlay;
  useBackToClose(backCloses && membersPanelVisible, () => setMembersVisible(false));
  useBackToClose(backCloses && !!threadsPanelView, closeThreads);
  useBackToClose(backCloses && roomChatOpen, closeRoomChatPanel);
  useBackToClose(backCloses && widgetsPanelVisible, closeWidgetsPanel);
  // The Media sheet is a layer like the others: Back pops it before the room entry below it, and
  // a photo opened from it (registered later, on top) still closes first.
  useBackToClose(backCloses && mediaPanelVisible, closeMediaPanel);
  const [themeEditorId, setThemeEditorId] = useAtom(themeEditorAtom);
  const closeThemeEditor = useCallback(() => setThemeEditorId(null), [setThemeEditorId]);
  useBackToClose(backCloses && themeEditorId !== null, closeThemeEditor);
  // Normal rooms and voice rooms keep separate side panels. Invites and rooms you are not in
  // show a normal room screen, so they count as normal rooms.
  const setSidePanelContext = useSetAtom(setSidePanelContextAtom);
  const selectedRoom = selectedRoomId ? roomsById.get(selectedRoomId) : undefined;
  const inVoiceRoom = !!selectedRoom && !selectedRoom.isInvite && isVoiceRoom(selectedRoom);
  useLayoutEffect(() => {
    setSidePanelContext({ context: inVoiceRoom ? 'voice' : 'room', roomId: selectedRoomId });
  }, [inVoiceRoom, selectedRoomId, setSidePanelContext]);

  // Over the chat they are layers like any other, so Escape closes them too
  useEscape(panelsOverlay && membersPanelVisible, () => setMembersVisible(false));
  useEscape(panelsOverlay && !!threadsPanelView && !threadsClosing, closeThreads);
  useEscape(panelsOverlay && roomChatOpen && !roomChatClosing, closeRoomChatPanel);
  useEscape(panelsOverlay && widgetsPanelVisible, closeWidgetsPanel);
  useEscape(panelsOverlay && mediaPanelVisible && !mediaClosing, closeMediaPanel);
  useEscape(drawerOpen && !mobileListOpen, () => setDrawerOpen(false));
  const [listFromBack, setListFromBack] = useState(false);
  useEffect(() => {
    if (!drawerOpen) setListFromBack(false);
  }, [drawerOpen]);
  const inRoomView = backCloses && location.pathname !== '/';
  useBackToClose(inRoomView && !drawerOpen, () => {
    setListFromBack(true);
    setDrawerOpen(true);
  });
  useBackToClose(backCloses && drawerOpen && !listFromBack, () => setDrawerOpen(false));
  const inboxOpen = useAtomValue(inboxOpenAtom);
  const youOpen = useAtomValue(mobileYouOpenAtom);
  const sidebarClass = [css.sidebar, mobileListOpen || drawerOpen ? css.sidebarOpen : null]
    .filter(Boolean)
    .join(' ');

  return (
    <>
      <AccountSwitchGuard client={client} />

      <CallContainerProvider>
        <div className={css.appFrame}>
          <MobileHeader />
          {!isMobile && (
            <TitleBar
              start={
                <button
                  type="button"
                  className={css.titleBarMenuBtn}
                  aria-label={t('common.menu')}
                  aria-expanded={tabletDrawerOpen}
                  onClick={() => setDrawerOpen((open) => !open)}
                >
                  <ListIcon size={20} />
                </button>
              }
              center={<TitleBarSearch />}
              end={
                <>
                  <UpdateButton />
                  <EncryptionWarningButton />
                  <Inbox />
                  <HelpButton />
                </>
              }
            />
          )}
          <div className={css.appShell}>
            {/* Sidebar: spaces column + room list panel */}
            <nav
              aria-label={t('nav.title')}
              className={sidebarClass}
              data-swipe-back-reveal
              {...{ [SWIPE_DRAWER_ATTR]: 'left' }}
            >
              <SpacesList
                sidebarView={sidebarView}
                currentSpaceId={currentSpaceId}
                onSelectView={handleSelectView}
              />
              <RoomListPanel onVoiceJoin={joinVoiceRoom} />
            </nav>
            {drawerOpen && !mobileListOpen && (
              <div
                className={css.panelDrawerOverlay}
                role="presentation"
                data-back-dismiss
                {...{ [SWIPE_SCRIM_ATTR]: 'left' }}
                onClick={() => setDrawerOpen(false)}
              />
            )}
            {mobileListOpen && youOpen && (
              <div className={css.mobileInbox}>
                <MobileSettingsHome />
              </div>
            )}
            {mobileListOpen && inboxOpen && !youOpen && (
              <div className={css.mobileInbox}>
                <MobileInboxPage />
              </div>
            )}
            {mobileListOpen && <MobileTabBar />}

            {/* Main content - call layer above the chat timeline */}
            <main
              data-swipe-back="screen"
              className={`${css.mainContent}${threadsPanelView && threadPanelExpanded ? ` ${css.mainContentHidden}` : ''}`}
            >
              <ReturnToCallBar />
              <CallContainer />
              <Routes>
                <Route path="/" element={<HomePage />} />
                <Route path="/friends" element={<FriendsRoute />} />
                <Route path="/space/:spaceId" element={<SpaceOverviewPage />} />
                <Route path="/r/:roomId" element={<RoomPage />} />
                <Route path="/dm/:roomId" element={<RoomPage />} />
                <Route path="*" element={<Navigate to="/" replace />} />
              </Routes>
              <CallLayer client={client} />
              <CallController />
              <WatchTogetherController />
            </main>

            <MembersSidebar
              spaceId={sidebarRoomId}
              open={membersPanelVisible}
              onClose={() => setMembersVisible(false)}
              className={
                membersPanelVisible
                  ? sidebarCss.membersSidebarOpen
                  : sidebarCss.membersSidebarClosed
              }
            />
            {membersPanelVisible && (
              <div
                className={css.membersDrawerOverlay}
                role="presentation"
                data-back-dismiss
                {...{ [SWIPE_SCRIM_ATTR]: 'right' }}
                onClick={() => setMembersVisible(false)}
              />
            )}

            {(widgetsPanelVisible || widgetsClosing) && currentRoomId && client && (
              <>
                <WidgetsPanel
                  key={currentRoomId}
                  client={client}
                  roomId={currentRoomId}
                  className={widgetsClosing ? undefined : sidePanelCss.sidePanelOpen}
                  onClose={closeWidgetsPanel}
                />
                <div
                  className={css.drawerOverlay}
                  role="presentation"
                  data-back-dismiss
                  {...{ [SWIPE_SCRIM_ATTR]: 'right' }}
                  style={widgetsClosing ? { pointerEvents: 'none' } : undefined}
                  onClick={closeWidgetsPanel}
                />
              </>
            )}

            {(mediaPanelVisible || mediaClosing) && currentRoomId && client && (
              <>
                <MediaPanel
                  key={currentRoomId}
                  client={client}
                  roomId={currentRoomId}
                  className={mediaClosing ? undefined : sidePanelCss.sidePanelOpen}
                  onJumpToEvent={jumpToRoomEvent}
                  onClose={closeMediaPanel}
                />
                <div
                  className={css.drawerOverlay}
                  role="presentation"
                  data-back-dismiss
                  {...{ [SWIPE_SCRIM_ATTR]: 'right' }}
                  // Once closing starts the scrim must not take taps meant for the chat again, not
                  // even in the brief slide-out (with reduced motion the sheet is already gone).
                  style={mediaClosing ? { pointerEvents: 'none' } : undefined}
                  onClick={closeMediaPanel}
                />
              </>
            )}

            {threadsPanelView && currentRoomId && client && (
              <>
                {threadsPanelView.type === 'list' ? (
                  <ImagePacksProvider client={client} roomId={currentRoomId}>
                    <ThreadListPanel
                      client={client}
                      roomId={currentRoomId}
                      className={threadsClosing ? undefined : sidePanelCss.sidePanelOpen}
                      onSelectThread={(rootEventId) =>
                        setThreadsPanelView({ type: 'thread', rootEventId })
                      }
                      onClose={closeThreads}
                    />
                  </ImagePacksProvider>
                ) : (
                  <ThreadPanel
                    client={client}
                    roomId={currentRoomId}
                    rootEventId={threadsPanelView.rootEventId}
                    className={threadsClosing ? undefined : threadPanelCss.threadPanelOpen}
                    onJumpToRoomEvent={jumpFromThread}
                    onClose={closeThreads}
                    onBack={() => setThreadsPanelView({ type: 'list' })}
                  />
                )}
                <div
                  className={css.drawerOverlay}
                  role="presentation"
                  data-back-dismiss
                  {...{ [SWIPE_SCRIM_ATTR]: 'right' }}
                  onClick={closeThreads}
                />
              </>
            )}

            {themeEditorId !== null && (
              // No scrim: the app behind stays undimmed so the edits show as they are.
              <Suspense fallback={null}>
                <ThemeEditorPanel key={themeEditorId} />
              </Suspense>
            )}

            {roomChatOpen && roomChatRoomId && client && (
              <>
                <VoiceRoomChatPanel
                  client={client}
                  roomId={roomChatRoomId}
                  className={roomChatClosing ? undefined : sidePanelCss.sidePanelOpen}
                  onClose={closeRoomChatPanel}
                />
                <div
                  className={css.drawerOverlay}
                  role="presentation"
                  data-back-dismiss
                  {...{ [SWIPE_SCRIM_ATTR]: 'right' }}
                  onClick={closeRoomChatPanel}
                />
              </>
            )}
          </div>
        </div>
      </CallContainerProvider>

      <GlobalModals />
    </>
  );
}
