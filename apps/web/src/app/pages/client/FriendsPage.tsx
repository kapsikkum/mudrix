import { useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { Friend, MudrixClient } from '@mudrix/core';
import {
  ChatCircleIcon,
  DotsThreeIcon,
  MagnifyingGlassIcon,
  ProhibitIcon,
  UserIcon,
  UserMinusIcon,
  UsersIcon,
} from '@phosphor-icons/react';
import { Button, IconButton } from '@/app/components/Button';
import { EmptyState } from '@/app/components/EmptyState';
import { Input } from '@/app/components/Input';
import { useInViewOnce } from '@/app/features/profile/ListCosmetics';
import {
  FriendAvatar,
  useFriendLook,
  useVisiblePresence,
} from '@/app/features/friends/FriendAvatar';
import {
  compareFriends,
  filterFriends,
  friendName,
  isAround,
  sortedAcceptedFriends,
} from '@/app/features/friends/friendsList';
import { useFriendCommands } from '@/app/features/friends/useFriendCommands';
import {
  incomingFriendRequests,
  outgoingFriendRequests,
  useFriendsState,
} from '@/app/features/inbox/useFriends';
import { useContextMenu } from '@/app/hooks/useContextMenu';
import { formatRelativeTime } from '@/util/format';
import { AddFriendButton } from './AddFriendButton';
import * as css from './FriendsPage.css';

function FriendRow({
  friend,
  client,
  note,
  request = false,
  onOpen,
  children,
}: {
  friend: Friend;
  client: MudrixClient;
  /** Replaces the status line, e.g. when a request arrived */
  note?: string;
  /** Has text buttons, which go under the name on a narrow screen */
  request?: boolean;
  onOpen: (friend: Friend, element: HTMLElement) => void;
  children: ReactNode;
}) {
  const [observe, seen] = useInViewOnce<HTMLLIElement>();
  const look = useFriendLook(client, friend.userId, seen);
  return (
    <li ref={observe} className={request ? css.requestRow : css.row}>
      <button
        type="button"
        className={css.rowMain}
        onClick={(e) => onOpen(friend, e.currentTarget)}
      >
        <FriendAvatar friend={friend} client={client} look={look} />
        <span className={css.rowText}>
          <span className={css.rowName}>
            <bdi>{friendName(friend)}</bdi>
          </span>
          <span className={css.rowSub}>
            <bdi>{note ?? look.line ?? friend.userId}</bdi>
          </span>
        </span>
      </button>
      <span className={css.rowActions}>{children}</span>
    </li>
  );
}

function Group({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  return (
    <section className={css.group}>
      <h2 className={css.groupTitle}>
        {title} <span className={css.groupCount}>{count}</span>
      </h2>
      <ul className={css.rows}>{children}</ul>
    </section>
  );
}

/** Everyone you are friends with, the requests waiting for you and the ones you sent. */
export function FriendsPage({ client }: { client: MudrixClient }) {
  const { t, i18n } = useTranslation();
  const { friends, loaded } = useFriendsState(client);
  const { openContextMenu } = useContextMenu();
  const commands = useFriendCommands(client);
  const presence = useVisiblePresence();
  const [query, setQuery] = useState('');

  const accepted = useMemo(
    () => sortedAcceptedFriends(friends, i18n.language),
    [friends, i18n.language]
  );
  const incoming = useMemo(
    () => incomingFriendRequests(friends).sort((a, b) => (b.since ?? 0) - (a.since ?? 0)),
    [friends]
  );
  const outgoing = useMemo(
    () => outgoingFriendRequests(friends).sort(compareFriends(i18n.language)),
    [friends, i18n.language]
  );

  const matches = filterFriends(accepted, query);
  const around = matches.filter((f) => isAround(presence[f.userId]));
  const rest = around.length > 0 ? matches.filter((f) => !isAround(presence[f.userId])) : matches;
  const busy = commands.busyId !== null;
  const isBusy = (friend: Friend, action: string) =>
    commands.busyId === friend.userId && commands.busyAction === action;

  const friendRow = (friend: Friend) => {
    const name = friendName(friend);
    return (
      <FriendRow key={friend.userId} friend={friend} client={client} onOpen={commands.openProfile}>
        <IconButton
          size="lg"
          tooltip={t('profile.message')}
          aria-label={`${t('profile.message')}: ${name}`}
          aria-busy={isBusy(friend, 'message') || undefined}
          disabled={busy}
          onClick={() => void commands.message(friend)}
        >
          <ChatCircleIcon size={20} />
        </IconButton>
        <IconButton
          size="lg"
          tooltip={t('common.more')}
          aria-label={`${t('common.more')}: ${name}`}
          aria-haspopup="menu"
          disabled={busy}
          onClick={(e) => {
            const button = e.currentTarget;
            openContextMenu(e, [
              {
                label: t('presence.viewProfile'),
                icon: <UserIcon size={14} />,
                onClick: () => commands.openProfile(friend, button),
              },
              {
                label: t('friends.removeFriend'),
                icon: <UserMinusIcon size={14} />,
                danger: true,
                divider: true,
                onClick: () => void commands.remove(friend),
              },
            ]);
          }}
        >
          <DotsThreeIcon size={20} weight="bold" />
        </IconButton>
      </FriendRow>
    );
  };

  const nobody = accepted.length === 0;
  const nothing = nobody && incoming.length === 0 && outgoing.length === 0;

  return (
    <div className={css.page}>
      <div className={css.inner}>
        <h1 className={css.title}>{t('friends.title')}</h1>

        {!loaded ? (
          <p className={css.status} role="status">
            {t('common.loading')}
          </p>
        ) : nothing ? (
          <EmptyState
            className={css.empty}
            icon={<UsersIcon size={40} />}
            title={t('friends.emptyFriends')}
            action={<AddFriendButton client={client} />}
          >
            {t('friends.emptyHint')}
          </EmptyState>
        ) : (
          <>
            <div className={css.toolbar}>
              <Input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t('friends.search')}
                aria-label={t('friends.search')}
                leadingIcon={<MagnifyingGlassIcon size={16} />}
              />
              <AddFriendButton client={client} size="md" />
            </div>

            {incoming.length > 0 && !query && (
              <Group title={t('friends.requestsHeading')} count={incoming.length}>
                {incoming.map((friend) => (
                  <FriendRow
                    key={friend.userId}
                    friend={friend}
                    client={client}
                    request
                    note={
                      friend.since != null
                        ? `${friend.userId} · ${formatRelativeTime(friend.since, t, i18n.language)}`
                        : friend.userId
                    }
                    onOpen={commands.openProfile}
                  >
                    <Button
                      size="sm"
                      loading={commands.acceptingId === friend.userId}
                      spinnerWhileLoading
                      disabled={busy}
                      onClick={() => void commands.accept(friend)}
                    >
                      {t('common.accept')}
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={busy}
                      onClick={() => void commands.decline(friend)}
                    >
                      {t('common.decline')}
                    </Button>
                    <IconButton
                      size="sm"
                      tooltip={t('friends.declineAndBlock')}
                      aria-label={`${t('friends.declineAndBlock')}: ${friendName(friend)}`}
                      disabled={busy}
                      onClick={() => void commands.declineAndBlock(friend)}
                    >
                      <ProhibitIcon size={16} />
                    </IconButton>
                  </FriendRow>
                ))}
              </Group>
            )}

            {around.length > 0 && (
              <Group title={t('presence.online')} count={around.length}>
                {around.map(friendRow)}
              </Group>
            )}
            {rest.length > 0 && (
              <Group
                title={around.length > 0 ? t('presence.offline') : t('friends.allFriends')}
                count={rest.length}
              >
                {rest.map(friendRow)}
              </Group>
            )}
            {!nobody && matches.length === 0 && (
              <p className={css.status}>{t('common.noResults')}</p>
            )}

            {outgoing.length > 0 && !query && (
              <Group title={t('friends.sentHeading')} count={outgoing.length}>
                {outgoing.map((friend) => (
                  <FriendRow
                    key={friend.userId}
                    friend={friend}
                    client={client}
                    request
                    note={friend.userId}
                    onOpen={commands.openProfile}
                  >
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={busy}
                      onClick={() => void commands.cancel(friend)}
                    >
                      {t('friends.cancelRequest')}
                    </Button>
                  </FriendRow>
                ))}
              </Group>
            )}
          </>
        )}
      </div>
    </div>
  );
}
