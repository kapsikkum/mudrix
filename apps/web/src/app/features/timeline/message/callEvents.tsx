import { useEffect, useState } from 'react';
import { useAtomValue, useSetAtom } from 'jotai';
import { Trans, useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { PhoneIcon, PhoneXIcon, VideoCameraIcon } from '@phosphor-icons/react';
import type { CallHistoryView, MudrixClient as MatrixClient } from '@mudrix/core';
import { useRoom } from '@/app/data';
import { callActionsAtom, callUiAtom } from '@/app/store/atoms/call';
import { toggleUserProfileAtom } from '@/app/store/atoms/userProfile';
import { useUsernameColor } from '@/app/hooks/useUsernameColor';
import { useRoomRolesContext } from '@/app/features/space/RoomRolesContext';
import { builtinKeyOf, roleColorOf } from '@/app/features/space/spaceRoles';
import { tagColorOf } from '@/app/features/room/roles';
import { useLoadedMembers } from './members';
import { formatDuration, formatTime } from '@/util/format';
import { formatUserId } from '@/util/matrix';
import * as css from '../Timeline.css';

interface CallHistoryProps {
  call: CallHistoryView;
  client: MatrixClient;
  roomId?: string | null;
}

const TICK_MS = 1000;

/** How long a finished call lasted, in words ("a few seconds", "5 minutes", "2 hours"). */
export function callDuration(ms: number, t: TFunction): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return t('call.event.fewSeconds');
  if (minutes < 60) return t('call.event.minutes', { count: minutes });
  return t('call.event.hours', { count: Math.round(minutes / 60) });
}

/** The sentence that describes a call, from the point of view of the signed-in user. */
function callLine(
  call: CallHistoryView,
  me: string | null,
  t: TFunction
): { key: string; duration?: string } {
  const mine = call.startedBy === me;
  switch (call.outcome) {
    case 'ongoing':
      return { key: mine ? 'call.event.startedYou' : 'call.event.started' };
    case 'ended':
      if (call.partial || call.endedAt === null) {
        return { key: mine ? 'call.event.startedYou' : 'call.event.started' };
      }
      return {
        key: mine ? 'call.event.lastedYou' : 'call.event.lasted',
        duration: callDuration(call.endedAt - call.startedAt, t),
      };
    case 'missed':
      return { key: 'call.event.missedFrom' };
    case 'declined':
      if (mine) return { key: 'call.event.declinedYours' };
      return {
        key:
          me && call.declinedBy.includes(me)
            ? 'call.event.declinedByYou'
            : 'call.event.declinedOther',
      };
    case 'unanswered':
      return { key: mine ? 'call.event.unansweredYours' : 'call.event.unansweredOther' };
  }
}

/** A call in the timeline, in one line like a message: who started it and how it went. */
export function CallHistoryDisplay({ call, client, roomId }: CallHistoryProps) {
  const { t, i18n } = useTranslation();
  const room = useRoom(roomId);
  const callUi = useAtomValue(callUiAtom);
  const callActions = useAtomValue(callActionsAtom);
  const members = useLoadedMembers(roomId);
  const colorFor = useUsernameColor();
  const { roles: roomRoles, settings: roomSettings, roleTags } = useRoomRolesContext();
  const toggleProfile = useSetAtom(toggleUserProfileAtom);

  const isOngoing = call.outcome === 'ongoing';
  const answered = isOngoing || call.outcome === 'ended';
  const inCall = !!room?.inCall || (!!roomId && callUi.roomId === roomId);

  // A call that is still going shows how long it has been running.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!isOngoing) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), TICK_MS);
    return () => window.clearInterval(id);
  }, [isOngoing]);

  const starter = call.startedBy;
  const name =
    members.get(starter)?.displayName ??
    call.participants.find((p) => p.userId === starter)?.displayName ??
    formatUserId(starter);
  // A role's colour (a Modern space) replaces the name colour everyone gets by default.
  const nameColor =
    roleColorOf(
      roomRoles,
      starter,
      builtinKeyOf(roomSettings, starter, members.get(starter)?.powerLevel ?? 0)
    ) ??
    tagColorOf(roleTags, starter) ??
    colorFor(starter);
  const { key, duration } = callLine(call, client.userId(), t);

  return (
    <div className={css.callLine}>
      <span
        className={answered ? css.callLineIcon : css.callLineIconMissed}
        role="img"
        aria-label={t(call.video ? 'timeline.videoCall' : 'timeline.voiceCall')}
      >
        {!answered ? (
          <PhoneXIcon size={18} weight="fill" />
        ) : call.video ? (
          <VideoCameraIcon size={18} weight="fill" />
        ) : (
          <PhoneIcon size={18} weight="fill" />
        )}
      </span>
      <span className={css.callLineText}>
        <Trans
          i18nKey={key}
          values={{ name, duration }}
          components={{
            name: (
              <button
                type="button"
                className={css.callLineName}
                style={nameColor ? { color: nameColor } : undefined}
                onClick={(e) => {
                  const rect = e.currentTarget.getBoundingClientRect();
                  toggleProfile({
                    userId: starter,
                    roomId,
                    anchorRect: {
                      top: rect.top,
                      left: rect.left,
                      width: rect.width,
                      height: rect.height,
                    },
                    triggerElement: e.currentTarget,
                  });
                }}
              />
            ),
          }}
        />
        {isOngoing && !call.partial && (
          <>
            {' '}
            <span className={css.callLineTimer}>
              {formatDuration(Math.max(0, now - call.startedAt))}
            </span>
          </>
        )}{' '}
        <span className={css.callLineTime}>{formatTime(call.startedAt, i18n.language)}</span>
      </span>
      {isOngoing && !inCall && roomId && callActions && (
        <button
          type="button"
          className={css.callLineJoin}
          onClick={() =>
            void callActions.start(roomId, {
              voiceOnly: !!room?.isVoice || !call.video,
              presentation: 'room',
              ring: false,
            })
          }
        >
          {t('common.join')}
        </button>
      )}
    </div>
  );
}
