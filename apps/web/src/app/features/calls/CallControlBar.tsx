import { useRef, useState } from 'react';
import { useAtom, useAtomValue, useSetAtom } from 'jotai';
import { useTranslation } from 'react-i18next';
import {
  ArrowsInIcon,
  ArrowsOutIcon,
  ArrowsOutSimpleIcon,
  ChatTextIcon,
  DotsThreeVerticalIcon,
  MicrophoneIcon,
  MicrophoneSlashIcon,
  MonitorArrowUpIcon,
  PhoneXIcon,
  PresentationIcon,
  QueueIcon,
  SquaresFourIcon,
  VideoCameraIcon,
  VideoCameraSlashIcon,
  YoutubeLogoIcon,
} from '@phosphor-icons/react';
import { Tooltip } from '@/app/components/Tooltip';
import { Popover } from '@/app/components/Popover';
import {
  browserCallWindowAtom,
  callActionsAtom,
  callIsVoiceRoomAtom,
  callPopoutOpenAtom,
  callUiAtom,
} from '@/app/store/atoms/call';
import {
  openRoomChatAtom,
  closeRoomChatAtom,
  roomChatPanelOpenAtom,
  roomChatRoomIdAtom,
} from '@/app/store/atoms';
import { useReturnToCall } from './useReturnToCall';
import { useNarrowCall } from './useNarrowCall';
import { DeviceControl, SplitControl } from './DeviceMenu';
import { ScreenShareQualityMenu } from './ScreenShareQualityMenu';
import { PushToTalkDot } from './PushToTalkDot';
import { SoundboardButton } from '@/app/features/soundboard/SoundboardButton';
import { useCallSnapshot } from './stage/useCallSnapshot';
import { useCallView } from './useCallView';
import { canOpenCallPopoutWindow, useToggleCallPopout } from './CallPopoutWindow';
import { isTauriMobile } from '@/util/desktop';
import { PANEL_OVERLAY_QUERY } from '@/const/breakpoints';
import {
  watchActionsAtom,
  watchDialogOpenAtom,
  watchFocusRequestAtom,
  watchFocusedAtom,
  watchInviteHiddenAtom,
  watchQueueOpenAtom,
  watchStateAtom,
  watchingVideoIdAtom,
} from './watchTogether/watchTogether';
import * as css from './CallControlBar.css';
import { ArrowSquareInIcon, ArrowSquareOutIcon } from '@/app/components/icons/directional';

/**
 * Phones and tablets have no room for a popout: the call already fills the screen. The main window's
 * width means nothing while the call is in the pop-out window, so it is not asked then.
 */
const isMobileLayout = (poppedOut: boolean) =>
  isTauriMobile() || (!poppedOut && window.matchMedia(PANEL_OVERLAY_QUERY).matches);

export function CallControlBar() {
  const { t } = useTranslation();
  const ui = useAtomValue(callUiAtom);
  const actions = useAtomValue(callActionsAtom);
  const view = useCallView();
  const isVoiceCall = useAtomValue(callIsVoiceRoomAtom);
  const callSnapshot = useCallSnapshot();
  const status = callSnapshot?.status ?? 'joiningMedia';
  const roomChatOpen = useAtomValue(roomChatPanelOpenAtom);
  const roomChatRoomId = useAtomValue(roomChatRoomIdAtom);
  const openRoomChat = useSetAtom(openRoomChatAtom);
  const closeRoomChat = useSetAtom(closeRoomChatAtom);
  const returnToCall = useReturnToCall();
  const popoutOpen = useAtomValue(callPopoutOpenAtom);
  const popOut = useToggleCallPopout();
  // The browser's call window shows only the call: no room chat, nothing to leave fullscreen for
  const browserCallWindow = useAtomValue(browserCallWindowAtom);
  const canExitFullscreen =
    view === 'fullscreen' && !isVoiceCall && !popoutOpen && !browserCallWindow;
  const menuBtnRef = useRef<HTMLSpanElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const watchState = useAtomValue(watchStateAtom);
  const watching = !!watchState;
  const watchActions = useAtomValue(watchActionsAtom);
  const openWatchDialog = useSetAtom(watchDialogOpenAtom);
  const watchingVideoId = useAtomValue(watchingVideoIdAtom);
  const participating = !!watchState && watchingVideoId === watchState.videoId;
  const watchFocused = useAtomValue(watchFocusedAtom);
  const setInviteHidden = useSetAtom(watchInviteHiddenAtom);
  const requestWatchFocus = useSetAtom(watchFocusRequestAtom);
  const [queueOpen, setQueueOpen] = useAtom(watchQueueOpenAtom);

  const barRef = useRef<HTMLDivElement>(null);
  // Then the buttons that also fit in the menu are only there, and hanging up stays on screen
  const narrow = useNarrowCall(barRef, !!actions);

  if (!actions) return null;

  const micTitle = ui.isMuted ? t('call.unmute') : t('call.mute');
  const cameraTitle = ui.isVideoMuted ? t('call.cameraOff') : t('call.cameraOn');
  const shareTitle = ui.isScreenSharing ? t('call.stopShare') : t('call.shareScreen');
  const viewTitle = ui.isSpotlight ? t('call.switchToGrid') : t('call.switchToSpotlight');
  const closeMenu = () => setMenuOpen(false);

  const chatRoomId = ui.roomId;
  const chatOpen = roomChatOpen && roomChatRoomId === chatRoomId;
  const chatTitle = chatOpen ? t('common.close') : t('room.openChat');
  const toggleChat = () => {
    if (!chatRoomId) return;
    if (chatOpen) closeRoomChat();
    else openRoomChat(chatRoomId);
  };

  return (
    <div ref={barRef} className={css.bar} role="group" aria-label={t('call.controls')}>
      {callSnapshot && status !== 'connected' && (
        <div className={css.reconnecting} role="status" aria-live="polite">
          <span className={css.reconnectingSpinner} aria-hidden="true" />
          {status === 'reconnecting'
            ? t('call.reconnecting')
            : status === 'joiningSlow'
              ? t('call.joiningSlow')
              : t('call.joining')}
        </div>
      )}
      <div className={css.group}>
        <DeviceControl
          kinds={['audioinput', 'audiooutput']}
          label={t('call.audioSettings')}
          variant="bar"
        >
          <Tooltip content={micTitle}>
            <button
              type="button"
              className={ui.isMuted ? css.ctrlDanger : css.ctrl}
              onClick={() => actions.toggleMute()}
              aria-label={micTitle}
              aria-pressed={ui.isMuted}
            >
              <PushToTalkDot>
                {ui.isMuted ? <MicrophoneSlashIcon size={20} /> : <MicrophoneIcon size={20} />}
              </PushToTalkDot>
            </button>
          </Tooltip>
        </DeviceControl>

        <DeviceControl kinds={['videoinput']} label={t('call.cameraSettings')} variant="bar">
          <Tooltip content={cameraTitle}>
            <button
              type="button"
              className={ui.isVideoMuted ? css.ctrl : css.ctrlActive}
              onClick={() => actions.toggleVideo()}
              aria-label={cameraTitle}
              aria-pressed={ui.isVideoMuted}
            >
              {ui.isVideoMuted ? (
                <VideoCameraSlashIcon size={20} />
              ) : (
                <VideoCameraIcon size={20} weight="fill" />
              )}
            </button>
          </Tooltip>
        </DeviceControl>

        {!narrow && (
          <SplitControl
            menu={(close) => <ScreenShareQualityMenu onDone={close} />}
            label={t('call.shareQuality.title')}
            variant="bar"
          >
            <Tooltip content={shareTitle}>
              <button
                type="button"
                className={ui.isScreenSharing ? css.ctrlActive : css.ctrl}
                onClick={() => actions.toggleScreenshare()}
                aria-label={shareTitle}
                aria-pressed={ui.isScreenSharing}
              >
                <MonitorArrowUpIcon size={20} weight={ui.isScreenSharing ? 'fill' : 'regular'} />
              </button>
            </Tooltip>
          </SplitControl>
        )}

        {view !== 'tile' && <SoundboardButton />}
      </div>

      <span className={css.divider} />

      <div className={css.group}>
        {!narrow && view !== 'docked' && (
          <Tooltip content={viewTitle}>
            <button
              type="button"
              className={css.ctrl}
              onClick={() => actions.setSpotlight(!ui.isSpotlight)}
              aria-label={viewTitle}
              aria-pressed={ui.isSpotlight}
            >
              {ui.isSpotlight ? <PresentationIcon size={20} /> : <SquaresFourIcon size={20} />}
            </button>
          </Tooltip>
        )}

        {!browserCallWindow && (isVoiceCall || view === 'fullscreen') && (
          <Tooltip content={chatTitle}>
            <button
              type="button"
              className={chatOpen ? css.ctrlAccent : css.ctrl}
              onClick={toggleChat}
              aria-label={chatTitle}
              aria-pressed={chatOpen}
            >
              <ChatTextIcon size={20} />
            </button>
          </Tooltip>
        )}

        <span ref={menuBtnRef} className={css.menuAnchor}>
          <Tooltip content={t('common.moreOptions')}>
            <button
              type="button"
              className={menuOpen ? css.ctrlAccent : css.ctrl}
              onClick={() => setMenuOpen((open) => !open)}
              aria-label={t('common.moreOptions')}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
            >
              <DotsThreeVerticalIcon size={20} weight="bold" />
            </button>
          </Tooltip>
        </span>

        <Tooltip content={t('call.hangup')}>
          <button
            type="button"
            className={css.ctrlDanger}
            onClick={() => actions.hangup()}
            aria-label={t('call.hangup')}
          >
            <PhoneXIcon size={20} />
          </button>
        </Tooltip>
      </div>

      <Popover
        open={menuOpen}
        onClose={closeMenu}
        anchorRef={menuBtnRef}
        placement="top"
        role="menu"
        dense
      >
        <div className={css.menu}>
          {canOpenCallPopoutWindow() && !isMobileLayout(popoutOpen) && (
            <button
              type="button"
              role="menuitemcheckbox"
              className={css.menuItem}
              aria-checked={popoutOpen}
              onClick={() => {
                popOut();
                closeMenu();
              }}
            >
              <ArrowSquareOutIcon size={16} />
              <span className={css.menuItemLabel}>{t('call.popOutWindow')}</span>
              <span className={css.menuItemSpacer} />
            </button>
          )}

          {view === 'docked' && (
            <button
              type="button"
              role="menuitem"
              className={css.menuItem}
              onClick={() => {
                actions.setPresentation('fullscreen');
                closeMenu();
              }}
            >
              <ArrowsOutIcon size={16} />
              <span className={css.menuItemLabel}>{t('common.fullscreen')}</span>
              <span className={css.menuItemSpacer} />
            </button>
          )}

          {canExitFullscreen && (
            <button
              type="button"
              role="menuitem"
              className={css.menuItem}
              onClick={() => {
                actions.setPresentation('room');
                closeMenu();
              }}
            >
              <ArrowsInIcon size={16} />
              <span className={css.menuItemLabel}>{t('common.exitFullscreen')}</span>
              <span className={css.menuItemSpacer} />
            </button>
          )}

          {view === 'tile' && (
            <button
              type="button"
              role="menuitem"
              className={css.menuItem}
              onClick={() => {
                returnToCall();
                closeMenu();
              }}
            >
              <ArrowSquareInIcon size={16} />
              <span className={css.menuItemLabel}>{t('call.returnToCall')}</span>
              <span className={css.menuItemSpacer} />
            </button>
          )}

          {(canOpenCallPopoutWindow() ||
            view === 'docked' ||
            canExitFullscreen ||
            view === 'tile') && <div className={css.menuDivider} role="separator" />}

          {narrow && view !== 'docked' && (
            <button
              type="button"
              role="menuitem"
              className={css.menuItem}
              onClick={() => {
                actions.setSpotlight(!ui.isSpotlight);
                closeMenu();
              }}
            >
              {ui.isSpotlight ? <PresentationIcon size={16} /> : <SquaresFourIcon size={16} />}
              <span className={css.menuItemLabel}>{viewTitle}</span>
            </button>
          )}

          <button
            type="button"
            role="menuitemcheckbox"
            className={css.menuItem}
            aria-checked={ui.isScreenSharing}
            onClick={() => {
              actions.toggleScreenshare();
              closeMenu();
            }}
          >
            <MonitorArrowUpIcon size={16} weight={ui.isScreenSharing ? 'fill' : 'regular'} />
            <span className={css.menuItemLabel}>
              {ui.isScreenSharing ? t('call.stopShare') : t('call.shareScreen')}
            </span>
          </button>

          {watchActions && watching && view !== 'docked' && (!participating || !watchFocused) && (
            <button
              type="button"
              role="menuitem"
              className={css.menuItem}
              onClick={() => {
                setInviteHidden(false);
                requestWatchFocus((n) => n + 1);
                closeMenu();
              }}
            >
              <ArrowsOutSimpleIcon size={16} />
              <span className={css.menuItemLabel}>{t('call.watchTogether.focus')}</span>
            </button>
          )}

          {watchActions && participating && view !== 'docked' && view !== 'tile' && (
            <button
              type="button"
              role="menuitemcheckbox"
              className={css.menuItem}
              aria-checked={queueOpen}
              onClick={() => {
                setQueueOpen((open) => !open);
                closeMenu();
              }}
            >
              <QueueIcon size={16} />
              <span className={css.menuItemLabel}>{t('call.watchTogether.queue.title')}</span>
            </button>
          )}

          {watchActions && (
            <button
              type="button"
              role="menuitem"
              className={css.menuItem}
              onClick={() => {
                if (watching) watchActions.stop();
                else openWatchDialog(true);
                closeMenu();
              }}
            >
              <YoutubeLogoIcon size={16} />
              <span className={css.menuItemLabel}>
                {watching ? t('call.watchTogether.stop') : t('call.watchTogether.menuWatch')}
              </span>
            </button>
          )}
        </div>
      </Popover>
    </div>
  );
}
