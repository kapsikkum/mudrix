import { useMemo, type CSSProperties, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAtom, useAtomValue, useSetAtom } from 'jotai';
import { Trans, useTranslation } from 'react-i18next';
import type { Friend, MudrixClient } from '@mudrix/core';
import {
  CameraIcon,
  ChatCircleIcon,
  CompassIcon,
  LinkIcon,
  ShieldWarningIcon,
  SpeakerHighIcon,
  XIcon,
} from '@phosphor-icons/react';
import {
  createSpaceOpenAtom,
  exploreOpenAtom,
  inboxInitialTabAtom,
  inboxOpenAtom,
  newDmOpenAtom,
  openRoomThreadAtom,
  pendingEventJumpAtom,
  sessionKeysBrokenAtom,
  sessionVerificationAtom,
  settingsOpenAtom,
  settingsPageAtom,
  signInAgainOpenAtom,
  verifySkippedDeviceAtom,
  type SettingsPage,
} from '@/app/store/atoms';
import { inviteAvatarsAtom, showLastMessageAtom } from '@/app/store/atoms/settings';
import { Avatar } from '@/app/components/Avatar';
import { Button } from '@/app/components/Button';
import {
  parentSpacesOf,
  roomsByIdAtom,
  useAllJoinedSpaces,
  useProfile,
  useSpaceGraph,
} from '@/app/data';
import { useInvites, type Invite } from '@/app/features/inbox/useInvites';
import { useUnreadFeed } from '@/app/features/inbox/useUnreadFeed';
import { unreadFeedSnippet, type UnreadFeedItem } from '@/app/features/inbox/unreadFeed';
import { personaAvatar, personaColorId } from '@/app/features/timeline/message/entry';
import { useJoinVoiceRoom } from '@/app/features/calls/useJoinVoiceRoom';
import { useRoomEntries, type RoomEntry } from '@/app/features/roomSwitcher/roomEntries';
import { useInviteActions } from '@/app/features/inbox/useInviteActions';
import { mergePendingInvites } from '@/app/features/inbox/friendRequests';
import { incomingFriendRequests, useFriendsState } from '@/app/features/inbox/useFriends';
import {
  FriendAvatar,
  useFriendLook,
  useVisiblePresence,
} from '@/app/features/friends/FriendAvatar';
import {
  friendName,
  pickHomeFriends,
  sortedAcceptedFriends,
} from '@/app/features/friends/friendsList';
import { useFriendCommands } from '@/app/features/friends/useFriendCommands';
import { useDms } from '@/app/hooks/useDms';
import { useOpenRoomPreview } from '@/app/features/roomPreview/roomPreviewAtom';
import { WhatsNewPanel } from '@/app/features/whatsNew/WhatsNewPanel';
import { formatRelativeTime } from '@/util/format';
import { lastMessagePreview } from '@/util/lastMessage';
import { formatUserId } from '@/util/matrix';
import { MODIFIER_KEY } from '@/app/util/platform';
import { AddFriendButton } from './AddFriendButton';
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

function Section({
  id,
  index,
  title,
  action,
  className,
  children,
}: {
  id: string;
  index: number;
  title: string;
  action?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section
      className={`${css.section} ${css.enter}${className ? ` ${className}` : ''}`}
      style={step(index)}
      aria-labelledby={id}
    >
      <header className={css.sectionHeader}>
        <h2 id={id} className={css.sectionTitle}>
          {title}
        </h2>
        {action}
      </header>
      {children}
    </section>
  );
}

/** A friend as a face: opens the chat you have, or their profile when there is none yet. */
function FriendTile({
  friend,
  client,
  onOpen,
}: {
  friend: Friend;
  client: MudrixClient;
  onOpen: (friend: Friend, element: HTMLElement) => void;
}) {
  const look = useFriendLook(client, friend.userId, true);
  return (
    <li className={css.friend}>
      <button
        type="button"
        className={css.friendTile}
        title={look.line ?? friend.userId}
        onClick={(e) => onOpen(friend, e.currentTarget)}
      >
        <FriendAvatar friend={friend} client={client} size="lg" look={look} />
        <span className={css.friendName}>
          <bdi>{friendName(friend)}</bdi>
        </span>
      </button>
    </li>
  );
}

/** The Home tab once signed in: what waits for you, a few friends, and the way back into a chat. */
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
  const setPendingJump = useSetAtom(pendingEventJumpAtom);
  const setOpenRoomThread = useSetAtom(openRoomThreadAtom);
  const openRoomPreview = useOpenRoomPreview();
  const { status: verification } = useAtomValue(sessionVerificationAtom);
  const keysBroken = useAtomValue(sessionKeysBrokenAtom);
  const setSignInAgainOpen = useSetAtom(signInAgainOpenAtom);
  const [skippedDevice, setSkippedDevice] = useAtom(verifySkippedDeviceAtom);
  const deviceId = client.session().deviceId;
  const { data: profile } = useProfile(client.userId());
  const joinVoiceRoom = useJoinVoiceRoom(client);
  const entries = useRoomEntries();
  const roomsById = useAtomValue(roomsByIdAtom);
  const showLastMessage = useAtomValue(showLastMessageAtom);
  const inviteAvatars = useAtomValue(inviteAvatarsAtom);
  const presence = useVisiblePresence();
  const dms = useDms();
  const spaces = useAllJoinedSpaces();
  const graph = useSpaceGraph();
  const invites = useInvites();
  const { friends, loaded: friendsLoaded } = useFriendsState(client);
  const mentions = useUnreadFeed(client, HOME_MENTIONS_SHOWN).slice(0, HOME_MENTIONS_SHOWN);
  const live = useActiveVoiceCards(client);

  // Accepting opens the room, space or DM, as in the Inbox. Friend requests go through the core
  // friend calls instead (never `acceptInvite` on their hidden rooms) and stay on Home.
  const inviteActions = useInviteActions({
    client,
    onAccepted: (invite) => navigate(roomPath(invite.kind, invite.roomId)),
  });
  const commands = useFriendCommands(client, { blocked: inviteActions.busyId !== null });
  const anyActionBusy = commands.busyId !== null || inviteActions.busyId !== null;

  const accepted = useMemo(
    () => sortedAcceptedFriends(friends, i18n.language),
    [friends, i18n.language]
  );
  const chatWith = useMemo(() => {
    const byUser = new Map<string, { roomId: string; ts: number }>();
    // Most recent first, so the first chat with someone is the one to open.
    for (const dm of dms) {
      if (!dm.partnerId || byUser.has(dm.partnerId)) continue;
      byUser.set(dm.partnerId, { roomId: dm.roomId, ts: dm.room.lastActivity ?? 0 });
    }
    return byUser;
  }, [dms]);
  const homeFriends = useMemo(
    () =>
      pickHomeFriends(
        accepted,
        presence,
        new Map([...chatWith].map(([userId, chat]) => [userId, chat.ts]))
      ),
    [accepted, presence, chatWith]
  );
  // One newest-first list across friend requests and room invites, capped together so neither
  // kind can crowd the other out of Home entirely.
  const waiting = useMemo(
    () => mergePendingInvites(incomingFriendRequests(friends), invites, HOME_INVITES_SHOWN),
    [friends, invites]
  );
  const recent = useMemo(
    () =>
      entries
        .filter((e) => e.kind !== 'space' && e.lastActiveTs > 0)
        .sort((a, b) => b.lastActiveTs - a.lastActiveTs)
        .slice(0, RECENT_ROOMS),
    [entries]
  );

  const openSettings = (page: SettingsPage) => {
    setSettingsPage(page);
    setSettingsOpen(true);
  };

  const openInbox = () => {
    setInboxInitialTab(waiting.length > 0 ? 'invites' : 'mentions');
    setInboxOpen(true);
  };

  const openFriend = (friend: Friend, element: HTMLElement) => {
    const chat = chatWith.get(friend.userId);
    if (chat) commands.openChat(chat.roomId);
    else commands.openProfile(friend, element);
  };

  const openFriendsPage = () => navigate('/friends');

  // As in the Inbox: an item in a thread opens that thread, anything else jumps to the exact event.
  const openUnreadItem = (item: UnreadFeedItem) => {
    if (item.threadRoot) {
      setOpenRoomThread({ roomId: item.roomId, rootEventId: item.threadRoot });
    } else if (item.eventId) {
      setPendingJump({ roomId: item.roomId, eventId: item.eventId });
    }
    navigate(roomPath(item.isDirect ? 'dm' : 'room', item.roomId));
  };

  const when = (ts: number | null | undefined) =>
    ts ? <span className={css.time}>{formatRelativeTime(ts, t, i18n.language)}</span> : null;

  const inviteKindLabel = (invite: Invite) =>
    invite.kind === 'space'
      ? t('timeline.home.spaceLabel')
      : invite.kind === 'dm'
        ? t('timeline.home.dmLabel')
        : t('timeline.home.roomLabel');

  const inviteLine = (invite: Invite) =>
    invite.inviterDisplayName || invite.inviterUserId
      ? t('timeline.home.invitedBy', {
          name: invite.inviterDisplayName ?? formatUserId(invite.inviterUserId),
        })
      : t('timeline.home.invitation');

  const recentLine = (entry: RoomEntry) => {
    const room = roomsById.get(entry.roomId);
    const preview = showLastMessage && room ? lastMessagePreview(room, t) : null;
    if (preview) return preview;
    if (entry.kind === 'dm') return t('timeline.home.dmLabel');
    const parentId = parentSpacesOf(graph, entry.roomId)[0];
    const space = parentId ? spaces.find((s) => s.id === parentId)?.name : null;
    const label = entry.isVoice ? t('timeline.home.voiceLabel') : t('timeline.home.roomLabel');
    return space ? `${label} · ${space}` : label;
  };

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
  if (keysBroken) {
    setup.push({
      id: 'encryption',
      icon: <ShieldWarningIcon size={20} />,
      title: t('verification.signInAgain.title'),
      description: t('verification.signInAgain.short'),
      onClick: () => setSignInAgainOpen(true),
      warning: true,
    });
  } else if (verification === 'no-identity' || verification === 'unverified') {
    // An ordinary row the person can leave alone: no dialog, and it stays away once dismissed for
    // this session's device.
    if (!deviceId || skippedDevice !== deviceId)
      setup.push({
        id: 'encryption',
        icon: <ShieldWarningIcon size={20} />,
        title:
          verification === 'no-identity'
            ? t('verification.session.setupButton')
            : t('verification.session.title'),
        description: t('timeline.home.encryptionDesc'),
        onClick: () => openSettings('sessions'),
        warning: true,
        onDismiss: deviceId ? () => setSkippedDevice(deviceId) : undefined,
      });
  }
  if (profile && !profile.avatarUrl) {
    setup.push({
      id: 'profile',
      icon: <CameraIcon size={20} />,
      title: t('timeline.home.profileTitle'),
      description: t('timeline.home.profileDesc'),
      onClick: () => openSettings('account'),
    });
  }

  const actionRow = (action: Action) => (
    <li key={action.id} className={css.actionItem}>
      <button type="button" className={css.actionRow} onClick={action.onClick}>
        <span className={action.warning ? css.actionIconWarning : css.actionIcon} aria-hidden>
          {action.icon}
        </span>
        <span className={css.rowText}>
          <span className={css.rowTitle}>{action.title}</span>
          <span className={css.actionDesc}>{action.description}</span>
        </span>
        <CaretRightIcon size={16} className={css.chevron} aria-hidden />
      </button>
      {action.onDismiss && (
        <button
          type="button"
          className={css.dismiss}
          aria-label={t('common.dismiss')}
          title={t('common.dismiss')}
          onClick={action.onDismiss}
        >
          <XIcon size={14} weight="bold" />
        </button>
      )}
    </li>
  );

  // Each block that shows takes the next place in the entrance.
  let place = 0;
  const next = () => place++;

  return (
    <div className={css.home}>
      <div className={css.inner}>
        {setup.length > 0 && (
          <Section id="home-setup" index={next()} title={t('timeline.home.setupHeading')}>
            <ul className={css.rows}>{setup.map(actionRow)}</ul>
          </Section>
        )}

        {(waiting.length > 0 || mentions.length > 0) && (
          <section
            className={`${css.waiting} ${css.enter}`}
            style={step(next())}
            aria-labelledby="home-waiting"
          >
            <header className={css.waitingHeader}>
              <h2 id="home-waiting" className={css.sectionTitle}>
                {t('timeline.home.waitingHeading')}
              </h2>
              <button type="button" className={css.link} onClick={openInbox}>
                {t('timeline.home.inboxLink')}
              </button>
            </header>
            <ul className={css.waitingRows}>
              {waiting.map((row) => {
                const isFriend = row.kind === 'friend';
                const name = isFriend ? friendName(row.friend) : row.invite.name;
                return (
                  <li
                    key={isFriend ? row.friend.userId : row.invite.roomId}
                    className={css.inviteRow}
                  >
                    <button
                      type="button"
                      className={css.row}
                      onClick={(e) =>
                        isFriend
                          ? commands.openProfile(row.friend, e.currentTarget)
                          : openRoomPreview({ idOrAlias: row.invite.roomId })
                      }
                    >
                      {isFriend ? (
                        <FriendAvatar friend={row.friend} client={client} />
                      ) : (
                        <Avatar
                          name={name}
                          id={row.invite.roomId}
                          mxcUrl={inviteAvatars ? row.invite.avatarMxc : null}
                          client={client}
                          square={row.invite.kind === 'space'}
                        />
                      )}
                      <span className={css.rowText}>
                        <span className={css.rowTitle}>
                          <bdi>{name}</bdi>
                        </span>
                        <span className={css.rowSub}>
                          {isFriend
                            ? t('friends.incomingLabel')
                            : `${inviteKindLabel(row.invite)} · ${inviteLine(row.invite)}`}
                        </span>
                      </span>
                    </button>
                    <span className={css.inviteActions}>
                      <Button
                        size="sm"
                        loading={
                          isFriend
                            ? commands.acceptingId === row.friend.userId
                            : inviteActions.acceptingId === row.invite.roomId
                        }
                        spinnerWhileLoading
                        disabled={anyActionBusy}
                        aria-label={t('timeline.home.acceptInvite', { name })}
                        onClick={() =>
                          void (isFriend
                            ? commands.accept(row.friend)
                            : inviteActions.accept(row.invite))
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
                          void (isFriend
                            ? commands.decline(row.friend)
                            : inviteActions.decline(row.invite))
                        }
                      >
                        {t('common.decline')}
                      </Button>
                    </span>
                  </li>
                );
              })}
              {mentions.map((item) => {
                const sender =
                  item.persona?.displayName || item.senderName || formatUserId(item.senderId);
                return (
                  <li key={item.eventId || `${item.roomId}:${item.timestamp}`}>
                    <button
                      type="button"
                      className={css.mentionRow}
                      onClick={() => openUnreadItem(item)}
                    >
                      <Avatar
                        name={sender}
                        id={personaColorId(item.persona, item.senderId)}
                        mxcUrl={personaAvatar(item.persona, item.senderAvatarUrl)}
                        client={client}
                        placeholder="logo"
                      />
                      <span className={css.rowText}>
                        <span className={css.mentionHead}>
                          <span className={css.rowTitle}>
                            <bdi>{sender}</bdi>
                            {!item.isDirect && (
                              <span className={css.mentionRoom}>
                                {' · '}
                                <bdi>{item.roomName ?? item.roomId}</bdi>
                              </span>
                            )}
                          </span>
                          {when(item.timestamp)}
                        </span>
                        <span className={css.mentionBody}>{unreadFeedSnippet(item, t)}</span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        {live.length > 0 && (
          <Section
            id="home-live"
            index={next()}
            title={t('timeline.home.liveHeading')}
            className={css.liveOnlyNarrow}
          >
            <ul className={css.rows}>
              {live.slice(0, LIVE_ROOMS).map((room) => (
                <li key={room.roomId} className={css.liveRow}>
                  <span className={css.rowText}>
                    <span className={css.rowTitle}>
                      <SpeakerHighIcon size={16} weight="fill" className={css.voiceIcon} />
                      <bdi>{room.roomName}</bdi>
                    </span>
                    <span className={css.rowSub}>
                      {[t('timeline.home.inCall', { count: room.people.length }), room.spaceName]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </span>
                  <span className={css.avatarStack} aria-hidden>
                    {room.people.slice(0, LIVE_AVATARS).map((person) => (
                      <span key={person.userId} className={css.stackItem}>
                        <PersonAvatar person={person} client={client} size="sm" />
                      </span>
                    ))}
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
          </Section>
        )}

        {friendsLoaded && (
          <Section
            id="home-friends"
            index={next()}
            title={t('friends.title')}
            action={
              accepted.length > 0 ? (
                <button type="button" className={css.link} onClick={openFriendsPage}>
                  {t('friends.allFriends')}
                </button>
              ) : undefined
            }
          >
            {accepted.length > 0 ? (
              <ul className={css.friends}>
                {homeFriends.map((friend) => (
                  <FriendTile
                    key={friend.userId}
                    friend={friend}
                    client={client}
                    onOpen={openFriend}
                  />
                ))}
              </ul>
            ) : (
              <div className={css.noFriends}>
                <p className={css.noFriendsText}>{t('friends.emptyHint')}</p>
                <AddFriendButton client={client} />
              </div>
            )}
          </Section>
        )}

        {recent.length > 0 && (
          <Section id="home-recent" index={next()} title={t('timeline.home.recentHeading')}>
            <ul className={css.recentGrid}>
              {recent.map((entry) => (
                <li key={entry.roomId}>
                  <button
                    type="button"
                    className={css.row}
                    onClick={() => navigate(roomPath(entry.kind, entry.roomId))}
                  >
                    <Avatar
                      name={entry.name}
                      id={entry.avatarId}
                      mxcUrl={entry.avatarMxc}
                      client={client}
                      placeholder={entry.kind === 'dm' ? 'logo' : 'initial'}
                    />
                    <span className={css.rowText}>
                      <span className={entry.unread ? css.rowTitleUnread : css.rowTitle}>
                        {entry.isVoice && (
                          <SpeakerHighIcon size={16} weight="fill" className={css.voiceIcon} />
                        )}
                        <bdi>{entry.name}</bdi>
                      </span>
                      <span className={css.rowSub}>{recentLine(entry)}</span>
                    </span>
                    <span className={css.recentMeta}>
                      {when(entry.lastActiveTs)}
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
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </Section>
        )}

        {entries.length === 0 ? (
          <Section id="home-start" index={next()} title={t('timeline.home.startHeading')}>
            <ul className={css.rows}>{start.map(actionRow)}</ul>
          </Section>
        ) : (
          <div className={`${css.startBar} ${css.enter}`} style={step(next())}>
            {start.map((action) => (
              <button
                key={action.id}
                type="button"
                className={css.startButton}
                onClick={action.onClick}
              >
                {action.icon}
                {action.title}
              </button>
            ))}
          </div>
        )}

        <WhatsNewPanel variant="home" />

        <p className={`${css.hint} ${css.enter}`} style={step(next())}>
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
