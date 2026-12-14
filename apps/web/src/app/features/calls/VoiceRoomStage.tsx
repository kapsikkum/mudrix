import { useTranslation } from 'react-i18next';
import { useAtomValue, useSetAtom } from 'jotai';
import type { MudrixClient } from '@mudrix/core';
import { ChatTextIcon, SpeakerHighIcon } from '@phosphor-icons/react';
import { useRoom } from '@/app/data';
import { openRoomChatAtom } from '@/app/store/atoms';
import { callUiAtom, callPopoutOpenAtom } from '@/app/store/atoms/call';
import { effectiveThemeAtom } from '@/app/store/atoms/settings';
import { RoomHeader } from '@/app/features/timeline/RoomHeader';
import { useJoinVoiceRoom } from './useJoinVoiceRoom';
import { buildCallBackground } from '@/app/features/calls/callBackground';
import * as css from './VoiceRoomStage.css';

interface Props {
  client: MudrixClient;
  roomId: string;
}

export function VoiceRoomStage({ client, roomId }: Props) {
  const { t } = useTranslation();
  const theme = useAtomValue(effectiveThemeAtom);
  const callUi = useAtomValue(callUiAtom);
  const openRoomChat = useSetAtom(openRoomChatAtom);
  const joinVoiceRoom = useJoinVoiceRoom(client);

  const room = useRoom(roomId);
  const background = buildCallBackground(theme);
  const popoutOpen = useAtomValue(callPopoutOpenAtom);
  const callPoppedOut = callUi.roomId === roomId && (popoutOpen || callUi.presentation === 'tile');

  // No receipts from here: the stage shows the call, not the messages. The room's chat is only
  // read in its chat panel, whose timeline sends receipts (and refreshes the counts) as it is read.

  return (
    <div className={css.stageRoot}>
      <RoomHeader client={client} roomId={roomId} />
      <div
        className={css.stage}
        style={{
          backgroundColor: background.base,
          backgroundImage: background.glow,
        }}
      >
        <div className={css.stageContent}>
          <h1 className={css.stageTitle}>{room?.name ?? roomId}</h1>
          {callPoppedOut ? (
            <p className={css.stageNote}>{t('call.poppedOut')}</p>
          ) : (
            <div className={css.stageActions}>
              <button
                type="button"
                className={css.stageJoinBtn}
                onClick={() => void joinVoiceRoom(roomId)}
              >
                <SpeakerHighIcon size={18} weight="fill" />
                {t('room.joinVoice')}
              </button>
              <button
                type="button"
                className={css.stageChatBtn}
                onClick={() => openRoomChat(roomId)}
              >
                <ChatTextIcon size={18} />
                {t('room.openChat')}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
