import { Trans, useTranslation } from 'react-i18next';
import { useSetAtom } from 'jotai';
import type { MudrixClient } from '@mudrix/core';
import { Avatar } from '@/app/components/Avatar';
import { AuthMediaImg } from '@/app/components/AuthMediaImg';
import { toggleUserProfileAtom } from '@/app/store/atoms';
import type { EventEntry } from './entry';
import { useLoadedMembers } from './members';
import * as css from '../Timeline.css';

interface SystemMessageProps {
  event: EventEntry;
  senderName: string;
  client: MudrixClient;
  roomId: string;
}

function useProfileOpener(userId: string, roomId: string | null | undefined) {
  const toggleProfile = useSetAtom(toggleUserProfileAtom);
  return (e: React.MouseEvent) => {
    e.stopPropagation();
    const rect = e.currentTarget.getBoundingClientRect();
    toggleProfile({
      userId,
      roomId,
      anchorRect: { top: rect.top, left: rect.left, width: rect.width, height: rect.height },
      triggerElement: e.currentTarget as HTMLElement,
    });
  };
}

export function ProfileNameLink({
  userId,
  roomId,
  client,
  avatarUrl = null,
  showAvatar = false,
  children,
}: {
  userId: string;
  roomId: string | null | undefined;
  client?: MudrixClient;
  avatarUrl?: string | null;
  showAvatar?: boolean;
  children?: React.ReactNode;
}) {
  const openProfile = useProfileOpener(userId, roomId);
  const link = (
    <button type="button" className={css.systemMsgName} onClick={openProfile}>
      {children}
    </button>
  );

  if (!showAvatar || !client) return link;

  const name = typeof children === 'string' ? children : userId;

  return (
    <span className={css.systemMsgInlineName}>
      <Avatar
        name={name}
        id={userId}
        mxcUrl={avatarUrl}
        client={client}
        size="xs"
        placeholder="logo"
        onAvatarClick={openProfile}
      />
      {link}
    </span>
  );
}

export function SystemMessageDisplay({ event, senderName, client, roomId }: SystemMessageProps) {
  const content = event.content.type === 'membership' ? event.content : null;
  const profile = event.content.type === 'profileChange' ? event.content : null;
  const state = event.content.type === 'state' ? event.content : null;
  const packChange = event.content.type === 'packChange' ? event.content : null;
  const { t } = useTranslation();
  const senderId = event.sender;
  const subjectId = content?.userId ?? profile?.userId ?? senderId;
  const openProfile = useProfileOpener(subjectId, roomId);
  const members = useLoadedMembers(roomId);
  const subject = members.get(subjectId);
  const sender = members.get(senderId);

  const subjectName =
    subject?.displayName ??
    content?.displayName ??
    profile?.currentDisplayName ??
    (subjectId === senderId ? event.senderName : null) ??
    subjectId;
  const subjectAvatar =
    subject?.avatarUrl ??
    content?.avatarUrl ??
    profile?.avatarUrl ??
    (subjectId === senderId ? event.senderAvatar : null) ??
    null;
  const change = content?.change ?? null;

  let label: React.ReactNode;

  if (profile) {
    const nameLink = { name: <ProfileNameLink userId={subjectId} roomId={roomId} /> };
    if (profile.displayName) {
      const { from, to } = profile.displayName;
      label = to ? (
        <Trans
          i18nKey="timeline.userChangedName"
          values={{ name: from || subjectId, newName: to }}
          components={nameLink}
        />
      ) : (
        <Trans
          i18nKey="timeline.userRemovedName"
          values={{ name: from || subjectId }}
          components={nameLink}
        />
      );
    } else if (profile.avatar) {
      label = (
        <Trans
          i18nKey={
            profile.avatar === 'removed'
              ? 'timeline.userRemovedAvatar'
              : 'timeline.userChangedAvatar'
          }
          values={{ name: subjectName }}
          components={nameLink}
        />
      );
    } else {
      return null;
    }
  } else if (packChange) {
    const fallback = t('room.settings.emojis.roomPack');
    const pack = packChange.name?.trim() || fallback;
    const previous = packChange.previousName?.trim() || fallback;
    const keyByAction = {
      created: 'timeline.packCreated',
      addedImages: 'timeline.packAddedImages',
      removedImages: 'timeline.packRemovedImages',
      renamed: 'timeline.packRenamed',
      deleted: 'timeline.packDeleted',
      changed: 'timeline.packChanged',
    } as const;
    label = (
      <>
        <Trans
          i18nKey={keyByAction[packChange.action]}
          values={{ name: subjectName, pack, old: previous, new: pack }}
          components={{ name: <ProfileNameLink userId={subjectId} roomId={roomId} /> }}
        />
        {packChange.previewUrls.length > 0 && (
          <span className={css.systemMsgPackPreview}>
            {packChange.previewUrls.map((url, index) => (
              <AuthMediaImg
                key={`${url}-${index}`}
                client={client}
                mxcUrl={url}
                width={26}
                height={26}
                placeholder="emoji"
                alt=""
                className={css.systemMsgPackPreviewImg}
              />
            ))}
          </span>
        )}
      </>
    );
  } else if (state) {
    // Only shown in developer mode, so the raw event type is what the reader wants to see.
    label = (
      <Trans
        i18nKey="timeline.stateEventChanged"
        values={{
          name: subjectName,
          type: state.stateKey ? `${state.eventType} ${state.stateKey}` : state.eventType,
        }}
        components={{ name: <ProfileNameLink userId={subjectId} roomId={roomId} /> }}
      />
    );
  } else if (change === 'Joined' || change === 'InvitationAccepted') {
    label = (
      <Trans
        i18nKey="timeline.userJoined"
        values={{ name: subjectName }}
        components={{ name: <ProfileNameLink userId={subjectId} roomId={roomId} /> }}
      />
    );
  } else if (change === 'Kicked') {
    label = (
      <Trans
        i18nKey="timeline.userKicked"
        values={{ user: subjectName, kicker: senderName }}
        components={{
          user: <ProfileNameLink userId={subjectId} roomId={roomId} />,
          kicker: (
            <ProfileNameLink
              userId={senderId}
              roomId={roomId}
              client={client}
              avatarUrl={sender?.avatarUrl ?? event.senderAvatar}
              showAvatar
            />
          ),
        }}
      />
    );
  } else if (change === 'KickedAndBanned') {
    label = (
      <Trans
        i18nKey="timeline.userBanned"
        values={{ name: subjectName }}
        components={{ name: <ProfileNameLink userId={subjectId} roomId={roomId} /> }}
      />
    );
  } else if (change === 'Left') {
    label = (
      <Trans
        i18nKey="timeline.userLeft"
        values={{ name: subjectName }}
        components={{ name: <ProfileNameLink userId={subjectId} roomId={roomId} /> }}
      />
    );
  } else {
    return null;
  }

  return (
    <div className={css.systemMsgRow}>
      <span className={css.systemMsgIcon}>
        <Avatar
          name={subjectName}
          id={subjectId}
          mxcUrl={subjectAvatar}
          client={client}
          size="xs"
          placeholder="logo"
          onAvatarClick={openProfile}
        />
      </span>
      {label}
    </div>
  );
}
