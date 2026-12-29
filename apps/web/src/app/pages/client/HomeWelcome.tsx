import { useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAtom, useAtomValue, useSetAtom } from 'jotai';
import { Trans, useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type { MudrixClient } from '@mudrix/core';
import {
  BellRingingIcon,
  CameraIcon,
  ChatCircleIcon,
  ClockCounterClockwiseIcon,
  CompassIcon,
  EnvelopeSimpleIcon,
  LinkIcon,
  ShieldWarningIcon,
  SpeakerHighIcon,
  UsersIcon,
  XIcon,
} from '@phosphor-icons/react';
import {
  createSpaceOpenAtom,
  currentRoomIdAtom,
  exploreOpenAtom,
  inboxInitialTabAtom,
  inboxOpenAtom,
  newDmOpenAtom,
  openRoomThreadAtom,
  pendingEventJumpAtom,
  sessionVerificationAtom,
  settingsOpenAtom,
  settingsPageAtom,
  sidebarViewAtom,
  toggleUserProfileAtom,
  verifySkippedDeviceAtom,
  type InboxTab,
  type SettingsPage,
} from '@/app/store/atoms';
import { Avatar } from '@/app/components/Avatar';
import { Button } from '@/app/components/Button';
import { parentSpacesOf, useAllJoinedSpaces, useProfile, useSpaceGraph } from '@/app/data';
import { useInvites, type Invite } from '@/app/features/inbox/useInvites';
import { useUnreadFeed } from '@/app/features/inbox/useUnreadFeed';
import { unreadFeedSnippet, type UnreadFeedItem } from '@/app/features/inbox/unreadFeed';
import { personaAvatar, personaColorId } from '@/app/features/timeline/message/entry';
import { useJoinVoiceRoom } from '@/app/features/calls/useJoinVoiceRoom';
import { useRoomEntries, type RoomEntry } from '@/app/features/roomSwitcher/roomEntries';
import { useInviteActions } from '@/app/features/inbox/useInviteActions';
import { useFriendActions } from '@/app/features/inbox/useFriendActions';
import { mergePendingInvites } from '@/app/features/inbox/friendRequests';
import {
  incomingFriendRequests,
  outgoingFriendRequests,
  useFriendsState,
  type Friend,
} from '@/app/features/inbox/useFriends';
import { getMatrixClientOrNull } from '@/client/initMatrix';
import { useToast } from '@/app/hooks/useToast';
import { getErrorMessage } from '@/util/error';
import { AddFriendButton } from './AddFriendButton';
import { homeFriendsView, shouldShowFriendSearch, sortedAcceptedFriends } from './homeFriends';
import { useOpenRoomPreview } from '@/app/features/roomPreview/roomPreviewAtom';
import { WhatsNewPanel } from '@/app/features/whatsNew/WhatsNewPanel';
import { formatUserId } from '@/util/matrix';
import { MODIFIER_KEY } from '@/app/util/platform';
import { PersonAvatar } from './ActiveNowPanel';
import { useActiveVoiceCards } from './useActiveVoiceCards';
import * as css from './HomeWelcome.css';
import { CaretRightIcon } from '@/app/components/icons/directional';

const HOME_INVITES_SHOWN = 3;
const HOME_MENTIONS_SHOWN = 6;
const RECENT_ROOMS = 6;
const LIVE_ROOMS = 4;
const LIVE_AVATARS = 4;

/** Puts a block in line for the staggered entrance. */
const step = (i: number) => ({ '--i': i }) as CSSProperties;

interface Action {
  id: string;
  icon: ReactNode;
  title: string;
  description: string;
  onClick: () => void;
  warning?: boolean;
  /** A setup row the person can hide for this device (the old app's card could be ignored) */
  onDismiss?: () => void;
}

const roomPath = (kind: 'room' | 'dm' | 'space', roomId: string) =>
  `/${kind === 'dm' ? 'dm' : kind === 'space' ? 'space' : 'r'}/${encodeURIComponent(roomId)}`;

/** "5 min. ago" in the viewer's language; "just now" under a minute. */
function relativeTime(t: TFunction, language: string, ts: number): string {
  const seconds = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (seconds < 60) return t('timeline.home.justNow');
  const rtf = new Intl.RelativeTimeFormat(language, { numeric: 'auto', style: 'short' });
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return rtf.format(-minutes, 'minute');
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return rtf.format(-hours, 'hour');
  const days = Math.floor(hours / 24);
  if (days < 30) return rtf.format(-days, 'day');
  return new Intl.DateTimeFormat(language, { month: 'short', day: 'numeric' }).format(ts);
}

function Panel({
  id,
  index,
  icon,
  title,
  action,
  className,
  children,
}: {
  id: string;
  index: number;
  icon: ReactNode;
  title: ReactNode;
  action?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section
      className={`${css.panel} ${css.enter}${className ? ` ${className}` : ''}`}
      style={step(index)}
      aria-labelledby={id}
    >
      <header className={css.panelHeader}>
        <span className={css.panelIcon} aria-hidden>
          {icon}
        </span>
        <h2 id={id} className={css.panelTitle}>
          {title}
        </h2>
        {action}
      </header>
      {children}
    </section>
  );
}

/** The Home tab once signed in: a dashboard of what needs you, what is going on, and the way in. */
export function HomeWelcome({ client }: { client: MudrixClient }) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const setNewDmOpen = useSetAtom(newDmOpenAtom);
  const setCreateSpaceOpen = useSetAtom(createSpaceOpenAtom);
  const setExploreOpen = useSetAtom(exploreOpenAtom);
  const setSettingsOpen = useSetAtom(settingsOpenAtom);
  const setSettingsPage = useSetAtom(settingsPageAtom);
  const setInboxOpen = useSetAtom(inboxOpenAtom);
  const setInboxInitialTab = useSetAtom(inboxInitialTabAtom);
  const setCurrentRoomId = useSetAtom(currentRoomIdAtom);
  const setSidebarView = useSetAtom(sidebarViewAtom);
  const toast = useToast();
  const setPendingJump = useSetAtom(pendingEventJumpAtom);
  const setOpenRoomThread = useSetAtom(openRoomThreadAtom);
  const openRoomPreview = useOpenRoomPreview();
  const toggleProfile = useSetAtom(toggleUserProfileAtom);
  const { status: verification } = useAtomValue(sessionVerificationAtom);
  const [skippedDevice, setSkippedDevice] = useAtom(verifySkippedDeviceAtom);
  const deviceId = client.session().deviceId;
  const myId = client.userId();
  const { data: profile } = useProfile(myId);
  const joinVoiceRoom = useJoinVoiceRoom(client);
  const entries = useRoomEntries();
  const spaces = useAllJoinedSpaces();
  const graph = useSpaceGraph();

  const invites = useInvites();
  const { friends, loaded: friendsLoaded } = useFriendsState(client);
  const [friendQuery, setFriendQuery] = useState('');
  const friendInvites = useMemo(
    () => incomingFriendRequests(friends).sort((a, b) => (b.since ?? 0) - (a.since ?? 0)),
    [friends]
  );
  // The Friends panel: accepted mutuals only, sorted, bounded to the first slice (search runs
  // over everyone; the footer opens Inbox → Friends for the rest and for sent requests).
  const acceptedFriends = useMemo(
    () => sortedAcceptedFriends(friends, i18n.language),
    [friends, i18n.language]
  );
  const outgoingCount = useMemo(() => outgoingFriendRequests(friends).length, [friends]);
  const showFriendSearch = shouldShowFriendSearch(acceptedFriends.length);
  const friendsView = useMemo(
    () => homeFriendsView(acceptedFriends, showFriendSearch ? friendQuery : ''),
    [acceptedFriends, friendQuery, showFriendSearch]
  );
  const {
    busyId: friendBusyId,
    busyAction: friendBusyAction,
    acceptingId: friendAcceptingId,
    begin: beginFriendAction,
    end: endFriendAction,
    run: runFriendActionShared,
  } = useFriendActions(client);
  const unreadItems = useUnreadFeed(client, HOME_MENTIONS_SHOWN);

  const openSettings = (page: SettingsPage) => {
    setSettingsPage(page);
    setSettingsOpen(true);
  };

  // ---------- data ----------

  const recent = useMemo(
    () =>
      entries
        .filter((e) => e.kind !== 'space' && e.lastActiveTs > 0)
        .sort((a, b) => b.lastActiveTs - a.lastActiveTs)
        .slice(0, RECENT_ROOMS),
    [entries]
  );
  const hasRooms = entries.length > 0;

  const live = useActiveVoiceCards(client);

  // One newest-first list across friend requests and room invites: timestamped rows first
  // (a friend request's `since` is null until the core can read it, and no timestamp is
  // invented for it), unknown-time rows after, capped together so neither kind can crowd
  // the other out of Home entirely.
  const shownInvites = useMemo(
    () => mergePendingInvites(friendInvites, invites, HOME_INVITES_SHOWN),
    [friendInvites, invites]
  );
  const shownMentions = unreadItems.slice(0, HOME_MENTIONS_SHOWN);
  const hasMentions = shownMentions.length > 0;
  const hasInvites = shownInvites.length > 0;
  const hasLists = hasMentions || hasInvites;

  // Accepting opens the room, space or DM, as in the Inbox. Friend requests below go through
  // the core friend calls instead (never `acceptInvite` on their hidden rooms) and stay on Home.
  const inviteActions = useInviteActions({
    client,
    onAccepted: (invite) => navigate(roomPath(invite.kind, invite.roomId)),
  });

  const friendInviteName = (friend: Friend) => friend.displayName ?? formatUserId(friend.userId);

  // Friend actions and room-invite actions serialize against each other (see Inbox).
  const anyActionBusy = friendBusyId !== null || inviteActions.busyId !== null;

  // Only this opening is directed to the requested tab.
  const openInbox = (tab: InboxTab) => {
    setInboxInitialTab(tab);
    setInboxOpen(true);
  };

  const runFriendAction = async (friend: Friend, run: () => Promise<void>, accepting = false) => {
    if (inviteActions.busyId) return;
    await runFriendActionShared(friend.userId, 'friend', () => run(), accepting);
  };

  const openFriendProfile = (friend: Friend, element: HTMLElement) => {
    const rect = element.getBoundingClientRect();
    toggleProfile({
      userId: friend.userId,
      anchorRect: { top: rect.top, left: rect.left, width: rect.width, height: rect.height },
      triggerElement: element,
    });
  };

  // Message is its own action, apart from the profile row: same discipline as the Inbox —
  // the busy claim (`begin`, which also refuses with no client) covers the DM open, failures
  // toast, and the friendship room id is never navigated to.
  const messageFriend = async (friend: Friend) => {
    if (client !== getMatrixClientOrNull() || inviteActions.busyId) return;
    if (!beginFriendAction(friend.userId, 'message')) return;
    try {
      const roomId = await client.startDm(friend.userId);
      if (client !== getMatrixClientOrNull()) return;
      setCurrentRoomId(roomId);
      setSidebarView('dms');
      navigate(roomPath('dm', roomId));
    } catch (err) {
      if (client === getMatrixClientOrNull()) {
        toast.error(t('friends.actionFailed', { error: getErrorMessage(err) }));
      }
    } finally {
      endFriendAction(friend.userId);
    }
  };

  const spaceNameOf = (roomId: string) => {
    const parentId = parentSpacesOf(graph, roomId)[0];
    return parentId ? (spaces.find((s) => s.id === parentId)?.name ?? null) : null;
  };

  // As in the Inbox: an item in a thread opens that thread, anything else jumps to the exact event.
  const openUnreadItem = (item: UnreadFeedItem) => {
    const kind = item.isDirect ? 'dm' : 'room';
    if (item.threadRoot) {
      setOpenRoomThread({ roomId: item.roomId, rootEventId: item.threadRoot });
      navigate(roomPath(kind, item.roomId));
      return;
    }
    if (item.eventId) setPendingJump({ roomId: item.roomId, eventId: item.eventId });
    navigate(roomPath(kind, item.roomId));
  };

  const inviteKindLabel = (invite: Invite) =>
    invite.kind === 'space'
      ? t('timeline.home.spaceLabel')
      : invite.kind === 'dm'
        ? t('timeline.home.dmLabel')
        : t('timeline.home.roomLabel');

  const previewInvite = (invite: Invite) => openRoomPreview({ idOrAlias: invite.roomId });

  const inviteLine = (invite: Invite) =>
    invite.inviterDisplayName || invite.inviterUserId
      ? t('timeline.home.invitedBy', {
          name: invite.inviterDisplayName ?? formatUserId(invite.inviterUserId),
        })
      : t('timeline.home.invitation');

  const roomSubtitle = (entry: RoomEntry) => {
    if (entry.kind === 'dm') return t('timeline.home.dmLabel');
    const space = spaceNameOf(entry.roomId);
    const label = entry.isVoice ? t('timeline.home.voiceLabel') : t('timeline.home.roomLabel');
    return space ? `${label} · ${space}` : label;
  };

  // ---------- quick actions and setup ----------

  const start: Action[] = [
    {
      id: 'dm',
      icon: <ChatCircleIcon size={20} />,
      title: t('timeline.startDm'),
      description: t('timeline.home.dmDesc'),
      onClick: () => setNewDmOpen(true),
    },
    {
      id: 'space',
      icon: <LinkIcon size={20} />,
      title: t('space.join.title'),
      description: t('timeline.home.spaceDesc'),
      onClick: () => setCreateSpaceOpen({ open: true, view: 'join' }),
    },
    {
      id: 'explore',
      icon: <CompassIcon size={20} />,
      title: t('timeline.home.exploreTitle'),
      description: t('timeline.home.exploreDesc'),
      onClick: () => setExploreOpen(true),
    },
  ];

  const setup: Action[] = [];
  if (profile && !profile.avatarUrl) {
    setup.push({
      id: 'profile',
      icon: <CameraIcon size={20} />,
      title: t('timeline.home.profileTitle'),
      description: t('timeline.home.profileDesc'),
      onClick: () => openSettings('account'),
    });
  }
  if (verification === 'no-identity' || verification === 'unverified') {
    const notSetUp = verification === 'no-identity';
    // The old app keeps this as an ordinary card the person can leave alone: no dialog, and it
    // stays out of the way once dismissed for this session's device.
    const dismissed = !!deviceId && skippedDevice === deviceId;
    if (!dismissed)
      setup.push({
        id: 'encryption',
        icon: <ShieldWarningIcon size={20} />,
        title: notSetUp ? t('verification.session.setupButton') : t('verification.session.title'),
        description: t('timeline.home.encryptionDesc'),
        // Settings → Sessions is where the old app sent this card: set up encryption and verify
        // the session from there.
        onClick: () => openSettings('sessions'),
        warning: true,
        onDismiss: deviceId ? () => setSkippedDevice(deviceId) : undefined,
      });
  }

  // Each block that shows takes the next place in the entrance.
  let place = 1;
  const next = () => place++;

  const friendsIndex = next();
  const quickIndex = next();
  const recentIndex = recent.length > 0 ? next() : 0;
  const mentionsIndex = hasMentions ? next() : 0;
  const invitesIndex = hasInvites ? next() : 0;
  const liveIndex = live.length > 0 ? next() : 0;

  const startGrid = (
    <section className={css.section} aria-labelledby="home-start-heading">
      <h2
        id="home-start-heading"
        className={`${css.sectionLabel} ${css.enter}`}
        style={step(quickIndex)}
      >
        {t('timeline.home.startHeading')}
      </h2>
      <ul className={css.grid}>
        {start.map((action, i) => (
          <li
            key={action.id}
            className={`${css.gridItem} ${css.enter}`}
            style={step(quickIndex + 1 + i)}
          >
            <button type="button" className={css.card} onClick={action.onClick}>
              <span className={css.cardIcon} aria-hidden>
                {action.icon}
              </span>
              <span className={css.cardText}>
                <span className={css.cardTitle}>{action.title}</span>
                <span className={css.cardDesc}>{action.description}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );

  // Always visible near the top, even with zero rooms and zero friends: loading reads as
  // loading (not as "no friends"), the empty state still carries AddFriendButton above it,
  // and only the first slice of rows renders — search and the footer cover the rest.
  const friendsPanel = (
    <Panel
      id="home-friends-heading"
      index={friendsIndex}
      icon={<UsersIcon size={16} weight="fill" />}
      title={
        <>
          {t('inbox.tabFriends')}
          {friendsLoaded && acceptedFriends.length > 0 && (
            <span className={css.friendsCount}>{acceptedFriends.length}</span>
          )}
        </>
      }
      action={<AddFriendButton client={client} />}
    >
      {showFriendSearch && (
        <div className={css.friendsSearchWrap}>
          <input
            type="search"
            className={css.friendsSearch}
            value={friendQuery}
            onChange={(e) => setFriendQuery(e.target.value)}
            placeholder={t('room.settings.members.searchMembersPlaceholder')}
            aria-label={t('room.members.searchHint')}
          />
        </div>
      )}
      {!friendsLoaded ? (
        <p className={css.friendsStatus}>{t('common.loading')}</p>
      ) : acceptedFriends.length === 0 ? (
        <p className={css.friendsStatus}>{t('friends.emptyFriends')}</p>
      ) : friendsView.shown.length === 0 ? (
        <p className={css.friendsStatus}>{t('common.noResults')}</p>
      ) : (
        <ul className={css.rows}>
          {friendsView.shown.map((friend) => {
            const name = friendInviteName(friend);
            return (
              <li key={friend.userId} className={css.inviteRow}>
                <button
                  type="button"
                  className={css.inviteMain}
                  onClick={(e) => openFriendProfile(friend, e.currentTarget)}
                >
                  <Avatar
                    name={name}
                    id={friend.userId}
                    mxcUrl={friend.avatarUrl ?? null}
                    client={client}
                    size="md"
                  />
                  <span className={css.rowText}>
                    <span className={css.rowTitle}>
                      <bdi>{name}</bdi>
                    </span>
                    <span className={css.friendId}>
                      <bdi>{friend.userId}</bdi>
                    </span>
                  </span>
                </button>
                <span className={css.inviteActions}>
                  <Button
                    size="sm"
                    variant="secondary"
                    loading={friendBusyAction === 'message' && friendBusyId === friend.userId}
                    spinnerWhileLoading
                    disabled={anyActionBusy}
                    aria-label={`${t('profile.message')}: ${name}`}
                    onClick={() => void messageFriend(friend)}
                  >
                    {t('profile.message')}
                  </Button>
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {(acceptedFriends.length > 0 || outgoingCount > 0) && (
        <div className={css.friendsFooter}>
          {acceptedFriends.length > 0 && (
            <button type="button" className={css.panelAction} onClick={() => openInbox('friends')}>
              {t('timeline.home.inboxLink')}
              {friendsView.truncated && (
                <span className={css.friendsCount}>{friendsView.matchCount}</span>
              )}
            </button>
          )}
          {outgoingCount > 0 && (
            <button type="button" className={css.panelAction} onClick={() => openInbox('friends')}>
              {t('friends.requestSent')} ({outgoingCount})
            </button>
          )}
        </div>
      )}
    </Panel>
  );

  return (
    <div className={css.home}>
      <div className={css.inner}>
        {friendsPanel}
        {hasRooms ? (
          <section
            className={`${css.section} ${css.enter}`}
            style={step(quickIndex)}
            aria-labelledby="home-quick-heading"
          >
            <h2 id="home-quick-heading" className={css.sectionLabel}>
              {t('timeline.home.startHeading')}
            </h2>
            <ul className={css.chips}>
              {start.map((action) => (
                <li key={action.id}>
                  <button type="button" className={css.chip} onClick={action.onClick}>
                    {action.icon}
                    {action.title}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ) : (
          startGrid
        )}

        {setup.length > 0 && (
          <section className={css.section} aria-labelledby="home-setup-heading">
            <h2
              id="home-setup-heading"
              className={`${css.sectionLabel} ${css.enter}`}
              style={step(0)}
            >
              {t('timeline.home.setupHeading')}
            </h2>
            <ul className={`${css.setupList} ${css.enter}`} style={step(0)}>
              {setup.map((action) => (
                <li key={action.id} className={css.setupItem}>
                  <button type="button" className={css.setupRow} onClick={action.onClick}>
                    <span
                      className={`${css.setupIcon}${action.warning ? ` ${css.setupIconWarning}` : ''}`}
                      aria-hidden
                    >
                      {action.icon}
                    </span>
                    <span className={css.setupText}>
                      <span className={css.cardTitle}>{action.title}</span>
                      <span className={css.cardDesc}>{action.description}</span>
                    </span>
                    <CaretRightIcon size={16} className={css.chevron} aria-hidden />
                  </button>
                  {action.onDismiss && (
                    <button
                      type="button"
                      className={css.setupDismiss}
                      aria-label={t('common.dismiss')}
                      title={t('common.dismiss')}
                      onClick={action.onDismiss}
                    >
                      <XIcon size={14} weight="bold" />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}

        {recent.length > 0 && (
          <section
            className={`${css.section} ${css.enter}`}
            style={step(recentIndex)}
            aria-labelledby="home-recent-heading"
          >
            <h2 id="home-recent-heading" className={css.sectionLabel}>
              <ClockCounterClockwiseIcon size={14} aria-hidden /> {t('timeline.home.recentHeading')}
            </h2>
            <ul className={css.roomGrid}>
              {recent.map((entry) => (
                <li key={entry.roomId} className={css.gridItem}>
                  <button
                    type="button"
                    className={css.roomCard}
                    onClick={() => navigate(roomPath(entry.kind, entry.roomId))}
                  >
                    <Avatar
                      name={entry.name}
                      id={entry.roomId}
                      mxcUrl={entry.avatarMxc}
                      client={client}
                      size="md"
                    />
                    <span className={css.rowText}>
                      <span className={css.rowTitle}>
                        {entry.isVoice && (
                          <SpeakerHighIcon size={14} weight="fill" className={css.inlineIcon} />
                        )}
                        {entry.name}
                      </span>
                      <span className={css.rowSub}>{roomSubtitle(entry)}</span>
                    </span>
                    {entry.mentions > 0 ? (
                      <span
                        className={css.badgeMention}
                        aria-label={t('timeline.home.mentionBadge', { count: entry.mentions })}
                      >
                        {entry.mentions > 99 ? '99+' : entry.mentions}
                      </span>
                    ) : entry.unread ? (
                      <span
                        className={css.unreadDot}
                        role="img"
                        aria-label={t('timeline.home.unreadDot')}
                      />
                    ) : null}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        {hasLists && (
          <div className={hasMentions && hasInvites ? css.lists : css.listsSingle}>
            {hasMentions && (
              <Panel
                id="home-mentions-heading"
                index={mentionsIndex}
                icon={<BellRingingIcon size={16} weight="fill" />}
                title={t('timeline.home.unreadMentionsHeading')}
                action={
                  <button
                    type="button"
                    className={css.panelAction}
                    onClick={() => openInbox('mentions')}
                  >
                    {t('timeline.home.inboxLink')}
                  </button>
                }
              >
                <ul className={css.rows}>
                  {shownMentions.map((item) => {
                    const senderName =
                      item.persona?.displayName || item.senderName || formatUserId(item.senderId);
                    const roomName = item.isDirect
                      ? (item.dmUserName ?? senderName)
                      : (item.roomName ?? item.roomId);
                    const space = item.isDirect ? null : spaceNameOf(item.roomId);
                    const snippet = unreadFeedSnippet(item, t);
                    return (
                      <li key={item.eventId || `${item.roomId}:${item.timestamp}`}>
                        <button
                          type="button"
                          className={css.row}
                          onClick={() => openUnreadItem(item)}
                        >
                          <Avatar
                            name={senderName}
                            id={personaColorId(item.persona, item.senderId)}
                            mxcUrl={personaAvatar(item.persona, item.senderAvatarUrl)}
                            client={client}
                            size="md"
                          />
                          <span className={css.rowText}>
                            <span className={css.rowTitle}>
                              {roomName}
                              {space ? ` · ${space}` : ''}
                            </span>
                            <span className={css.rowSub}>
                              {item.isDirect ? snippet : `${senderName}: ${snippet}`}
                            </span>
                          </span>
                          <span className={css.rowTag}>
                            {relativeTime(t, i18n.language, item.timestamp)}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </Panel>
            )}

            {hasInvites && (
              <Panel
                id="home-invites-heading"
                index={invitesIndex}
                icon={<EnvelopeSimpleIcon size={16} weight="fill" />}
                title={t('timeline.home.pendingInvitesHeading')}
                action={
                  <button
                    type="button"
                    className={css.panelAction}
                    onClick={() => openInbox('invites')}
                  >
                    {t('timeline.home.inboxLink')}
                  </button>
                }
              >
                <ul className={css.rows}>
                  {shownInvites.map((row) => {
                    if (row.kind === 'friend') {
                      const friend = row.friend;
                      const name = friendInviteName(friend);
                      return (
                        <li key={friend.userId} className={css.inviteRow}>
                          <button
                            type="button"
                            className={css.inviteMain}
                            onClick={(e) => openFriendProfile(friend, e.currentTarget)}
                          >
                            <Avatar
                              name={name}
                              id={friend.userId}
                              mxcUrl={friend.avatarUrl ?? null}
                              client={client}
                              size="md"
                            />
                            <span className={css.rowText}>
                              <span className={css.rowTitle}>{name}</span>
                              <span className={css.rowSub}>{t('friends.incomingLabel')}</span>
                            </span>
                            {friend.since != null && (
                              <span className={css.rowTag}>
                                {relativeTime(t, i18n.language, friend.since)}
                              </span>
                            )}
                          </button>
                          <span className={css.inviteActions}>
                            <Button
                              size="sm"
                              variant="primary"
                              loading={friendAcceptingId === friend.userId}
                              spinnerWhileLoading
                              disabled={anyActionBusy}
                              aria-label={t('timeline.home.acceptInvite', { name })}
                              onClick={() =>
                                void runFriendAction(
                                  friend,
                                  () => client.acceptFriendRequest(friend.userId),
                                  true
                                )
                              }
                            >
                              {t('common.accept')}
                            </Button>
                            <Button
                              size="sm"
                              variant="secondary"
                              disabled={anyActionBusy}
                              aria-label={t('timeline.home.declineInvite', { name })}
                              onClick={() =>
                                void runFriendAction(friend, () =>
                                  client.declineFriendRequest(friend.userId)
                                )
                              }
                            >
                              {t('common.decline')}
                            </Button>
                          </span>
                        </li>
                      );
                    }
                    const invite = row.invite;
                    return (
                      <li key={invite.roomId} className={css.inviteRow}>
                        <button
                          type="button"
                          className={css.inviteMain}
                          onClick={() => previewInvite(invite)}
                        >
                          <Avatar
                            name={invite.name}
                            id={invite.roomId}
                            mxcUrl={invite.avatarMxc}
                            client={client}
                            size="md"
                            square={invite.kind === 'space'}
                          />
                          <span className={css.rowText}>
                            <span className={css.rowTitle}>{invite.name}</span>
                            <span className={css.rowSub}>
                              {inviteKindLabel(invite)} · {inviteLine(invite)}
                            </span>
                          </span>
                          {invite.ts ? (
                            <span className={css.rowTag}>
                              {relativeTime(t, i18n.language, invite.ts)}
                            </span>
                          ) : null}
                        </button>
                        <span className={css.inviteActions}>
                          <Button
                            size="sm"
                            variant="primary"
                            loading={inviteActions.acceptingId === invite.roomId}
                            spinnerWhileLoading
                            disabled={anyActionBusy}
                            aria-label={t('timeline.home.acceptInvite', {
                              name: invite.name,
                            })}
                            onClick={() => void inviteActions.accept(invite)}
                          >
                            {t('common.accept')}
                          </Button>
                          <Button
                            size="sm"
                            variant="secondary"
                            disabled={anyActionBusy}
                            aria-label={t('timeline.home.declineInvite', {
                              name: invite.name,
                            })}
                            onClick={() => void inviteActions.decline(invite)}
                          >
                            {t('common.decline')}
                          </Button>
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </Panel>
            )}
          </div>
        )}

        {live.length > 0 && (
          <Panel
            id="home-live-heading"
            index={liveIndex}
            icon={<SpeakerHighIcon size={16} weight="fill" />}
            title={t('timeline.home.liveHeading')}
            className={css.liveOnlyNarrow}
          >
            <ul className={css.rows}>
              {live.slice(0, LIVE_ROOMS).map((room) => (
                <li key={room.roomId} className={css.liveRow}>
                  <span className={css.rowText}>
                    <span className={css.rowTitle}>{room.roomName}</span>
                    <span className={css.rowSub}>
                      {[t('timeline.home.inCall', { count: room.people.length }), room.spaceName]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                    <span className={css.avatarStack}>
                      {room.people.slice(0, LIVE_AVATARS).map((person) => (
                        <span key={person.userId} className={css.stackItem}>
                          <PersonAvatar person={person} client={client} size="sm" />
                        </span>
                      ))}
                      {room.people.length > LIVE_AVATARS && (
                        <span className={css.stackMore}>+{room.people.length - LIVE_AVATARS}</span>
                      )}
                    </span>
                  </span>
                  <Button
                    size="sm"
                    variant={room.includesMe ? 'secondary' : 'primary'}
                    onClick={() => {
                      if (room.includesMe) navigate(roomPath('room', room.roomId));
                      else void joinVoiceRoom(room.roomId);
                    }}
                  >
                    {room.includesMe ? t('common.open') : t('common.join')}
                  </Button>
                </li>
              ))}
            </ul>
          </Panel>
        )}

        <WhatsNewPanel variant="home" />

        <p className={`${css.hint} ${css.enter}`} style={step(place + 4)}>
          <Trans
            i18nKey="timeline.home.searchHint"
            values={{ keys: `${MODIFIER_KEY} K` }}
            components={{ kbd: <kbd className={css.kbd} /> }}
          />
        </p>
      </div>
    </div>
  );
}
