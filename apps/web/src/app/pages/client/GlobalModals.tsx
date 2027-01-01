import { useEffect } from 'react';
import { ToastContainer } from '@/app/components/Toast';
import { useOutboxGuard } from '@/app/features/timeline/composer/OutgoingMessages';
import { ConfirmModal } from '@/app/components/ConfirmModal';
import { ErrorDialog } from '@/app/components/ErrorDialog';
import { PromptModal } from '@/app/components/PromptModal';
import { ImageCropModal } from '@/app/components/ImageCropModal';
import { CreateRoomModal, InviteModal } from '@/app/features/room';
import { EmojiPicker, ReportMessageModal } from '@/app/features/timeline';
import { NewDmModal } from '@/app/features/dm/NewDmModal';
import {
  VerificationBanner,
  EmojiVerificationModal,
  SignInAgainModal,
} from '@/app/features/device';
import {
  RecoveryKeyModal,
  EnterRecoveryKeyModal,
  CrossSigningUiaModal,
} from '@/app/features/keybackup';
import { LocalMediaMenu } from '@/app/features/contextMenu/LocalMediaMenu';
import { ContextMenu } from '@/app/features/contextMenu/ContextMenu';
import { CreateSpaceModal, CreateCategoryModal } from '@/app/features/space';
import { LinkTooltip } from '@/app/components/Tooltip';
import { UserProfilePopup } from '@/app/features/profile';
import { RoomSwitcher } from '@/app/features/roomSwitcher/RoomSwitcher';
import { GlobalSearch } from '@/app/features/globalSearch';
import { WhatsNewModal } from '@/app/features/whatsNew';
import { DesktopSourcePicker } from '@/app/features/calls/desktopPicker/DesktopSourcePicker';
import { GetAppsModal } from '@/app/features/getApps';
import { CustomStatusDialog } from '@/app/features/status/CustomStatusDialog';
import { RoomPreviewModal } from '@/app/features/roomPreview';
import { lazyModal } from '@/app/components/LazyModal';
import { useConfirm } from '@/app/hooks/useConfirm';
import { useSyncReady } from '@/app/hooks/useSync';
import { handlePermissionQuestions } from '@/bridge/permissions';
import { loadEmojiData } from '@/app/features/timeline/emojiData';
import {
  exploreOpenAtom,
  roomSettingsRoomIdAtom,
  settingsOpenAtom,
  spaceSettingsRoomIdAtom,
} from '@/app/store/atoms';
import { whenIdle } from '@/util/whenIdle';

const loadSettings = () => import('@/app/features/settings/Settings').then((m) => m.Settings);
const loadRoomSettings = () =>
  import('@/app/features/room/roomsettings/RoomSettings').then((m) => m.RoomSettings);
const loadSpaceSettings = () =>
  import('@/app/features/space/spacesettings/SpaceSettings').then((m) => m.SpaceSettings);
const loadExplore = () => import('@/app/features/explore/ExploreModal').then((m) => m.ExploreModal);

const Settings = lazyModal(settingsOpenAtom, false, loadSettings);
const RoomSettings = lazyModal(roomSettingsRoomIdAtom, null, loadRoomSettings);
const SpaceSettings = lazyModal(spaceSettingsRoomIdAtom, null, loadSpaceSettings);
const ExploreModal = lazyModal(exploreOpenAtom, false, loadExplore);

/** Fetched once the app has settled, so they open at once and don't depend on the connection. */
const LATER = [
  loadEmojiData,
  loadSettings,
  loadRoomSettings,
  loadSpaceSettings,
  loadExplore,
  () => import('@/call/media'),
];

export function GlobalModals() {
  const syncReady = useSyncReady();
  const confirm = useConfirm();
  useOutboxGuard();
  useEffect(() => handlePermissionQuestions(confirm), [confirm]);
  useEffect(() => {
    if (!syncReady) return undefined;
    return whenIdle(() => {
      // One failing (offline) is fine: it is fetched again when it is needed
      for (const load of LATER) load().catch(() => {});
    });
  }, [syncReady]);

  return (
    <>
      <ToastContainer />
      <ConfirmModal />
      <ErrorDialog />
      <PromptModal />
      <ImageCropModal />
      <CustomStatusDialog />
      <Settings />
      <CreateRoomModal />
      <InviteModal />
      <NewDmModal />
      <SpaceSettings />
      <CreateSpaceModal />
      <CreateCategoryModal />
      <RoomSettings />
      <EmojiPicker />
      <ReportMessageModal />
      <VerificationBanner />
      <WhatsNewModal />
      <DesktopSourcePicker />
      <EmojiVerificationModal />
      <SignInAgainModal />
      <RecoveryKeyModal />
      <EnterRecoveryKeyModal />
      <CrossSigningUiaModal />
      <ContextMenu />
      <LocalMediaMenu />
      <LinkTooltip />
      <UserProfilePopup />
      <RoomSwitcher />
      <GlobalSearch />
      <ExploreModal />
      <RoomPreviewModal />
      <GetAppsModal />
    </>
  );
}
