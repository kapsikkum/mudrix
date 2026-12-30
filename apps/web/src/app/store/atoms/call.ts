import { atom } from 'jotai';
import { PANEL_OVERLAY_QUERY } from '@/const/breakpoints';
import { atomWithStorage } from 'jotai/utils';
import type { PreferredDevices } from '@/call/media';
import type { ActiveCall } from '@/call/activeCall';
import { roomsByIdAtom } from '@/app/data/atoms';
import {
  STORAGE_KEY_CALL_DEVICES,
  STORAGE_KEY_CALL_VOLUMES,
  STORAGE_KEY_CALL_SHOW_REACTIONS,
  STORAGE_KEY_SHARE_SCREEN_AUDIO,
  STORAGE_KEY_CALL_SERVER,
  STORAGE_KEY_CALL_USER_AUDIO,
  STORAGE_KEY_BROWSER_CALLS,
} from '@/const/storageKeys';
import { atomWithAccountStorage } from './accountStorage';
import { currentRoomIdAtom } from './rooms';
import { keybindsAtom, pushToTalkEnabledAtom } from './settings';

export type CallPhase = 'idle' | 'joining' | 'joined';

export type CallPresentation = 'hidden' | 'tile' | 'room' | 'fullscreen';

export type CallView = 'hidden' | 'docked' | 'tile' | 'fullscreen';

export interface IncomingCall {
  roomId: string;
  /** The ring event, to decline */
  eventId: string;
  callerId: string;
  callerName: string;
  voiceOnly: boolean;
  /** Ring audibly (DMs and small rooms); otherwise it's a quiet "call started" notice */
  ring: boolean;
  /** The room is muted: shown on screen, but it neither rings nor asks for attention */
  muted: boolean;
  /** Set for group rooms, which name the room too */
  roomName: string | null;
}

export interface CallUiState {
  roomId: string | null;
  phase: CallPhase;
  voiceOnly: boolean;
  isMuted: boolean;
  isDeafened: boolean;
  isVideoMuted: boolean;
  isScreenSharing: boolean;
  isSpotlight: boolean;
  /** The strip of other people under the focused tile is put away (kept while moving around). */
  hideMembers: boolean;
  presentation: CallPresentation;
  incoming: IncomingCall | null;
}

export const CALL_INITIAL_STATE: CallUiState = {
  roomId: null,
  phase: 'idle',
  voiceOnly: false,
  isMuted: false,
  isDeafened: false,
  isVideoMuted: false,
  isScreenSharing: false,
  isSpotlight: true,
  hideMembers: false,
  presentation: 'hidden',
  incoming: null,
};

export const callUiAtom = atom<CallUiState>(CALL_INITIAL_STATE);

export const pendingCallRoomIdAtom = atom<string | null>(null);

export const leavingCallRoomIdAtom = atom<string | null>(null);

// The running call (LiveKit media plus the core's MatrixRTC session)
export const callSessionAtom = atom<ActiveCall | null>(null);

/**
 * Desktop: the call's interface is in a window of its own (see CallPopoutWindow). The call itself
 * stays in the main window.
 */
export const callPopoutOpenAtom = atom(false);

export const showNonVideoParticipantsAtom = atom(true);

// Seeing your own share inside itself is a hall of mirrors, so the preview starts hidden
export const showOwnScreenShareAtom = atom(false);

export interface CallUserAudio {
  volume: number;
  muted: boolean;
  streamVolume?: number;
}
export const callUserAudioAtom = atomWithAccountStorage<Record<string, CallUserAudio>>(
  STORAGE_KEY_CALL_USER_AUDIO,
  {}
);

export const callDevicesAtom = atomWithStorage<PreferredDevices>(STORAGE_KEY_CALL_DEVICES, {});

export interface CallVolumes {
  input: number;
  output: number;
}
export const callVolumesAtom = atomWithStorage<CallVolumes>(STORAGE_KEY_CALL_VOLUMES, {
  input: 1,
  output: 1,
});

/** Whether other people's reactions and raised hands show on their tiles. */
export const callShowReactionsAtom = atomWithStorage<boolean>(
  STORAGE_KEY_CALL_SHOW_REACTIONS,
  true
);

export const shareScreenAudioAtom = atomWithStorage<boolean>(STORAGE_KEY_SHARE_SCREEN_AUDIO, true);

/**
 * Open calls in the system browser (desktop app whose webview has no WebRTC). Read on first use:
 * a call reads it with `store.get`, which a stored atom otherwise answers with its default.
 */
export const browserCallsAtom = atomWithStorage<boolean>(
  STORAGE_KEY_BROWSER_CALLS,
  false,
  undefined,
  {
    getOnInit: true,
  }
);

/** This page is the call window the desktop app opened in the browser */
export const browserCallWindowAtom = atom(false);

export const isInCallAtom = atom((get) => get(callUiAtom).roomId !== null);

export const callRoomIdAtom = atom((get) => get(callUiAtom).roomId);

export const callIsVoiceRoomAtom = atom((get) => {
  const roomId = get(callUiAtom).roomId;
  return !!roomId && !!get(roomsByIdAtom).get(roomId)?.isVoice;
});

/**
 * Phones and touch tablets: a call there is a screen of its own, not a strip above the chat. Tracks
 * the media query while something is subscribed.
 */
export const callDedicatedScreenAtom = atom(
  typeof window !== 'undefined' && window.matchMedia(PANEL_OVERLAY_QUERY).matches
);
callDedicatedScreenAtom.onMount = (set) => {
  const query = window.matchMedia(PANEL_OVERLAY_QUERY);
  const update = () => set(query.matches);
  update();
  query.addEventListener('change', update);
  return () => query.removeEventListener('change', update);
};

export const callEffectiveViewAtom = atom<CallView>((get) => {
  const { roomId, presentation } = get(callUiAtom);
  if (roomId === null) return 'hidden';
  if (presentation === 'tile') return 'tile';
  // Anywhere but the call's own room the call follows you as a tile, and docks back in when you
  // return (see CallController). Phones show a call as a screen of its own, so there it just stays
  // out of the way (the call bar in the room list leads back).
  if (get(currentRoomIdAtom) !== roomId) return get(callDedicatedScreenAtom) ? 'hidden' : 'tile';
  if (presentation === 'hidden') return 'hidden';
  if (presentation === 'fullscreen' || get(callDedicatedScreenAtom)) return 'fullscreen';
  return get(callIsVoiceRoomAtom) ? 'fullscreen' : 'docked';
});

export interface CallActions {
  start: (
    roomId: string,
    opts?: {
      voiceOnly?: boolean;
      presentation?: CallPresentation;
      /** Starting a call, not joining or answering one; the core skips it for running calls */
      ring?: boolean;
    }
  ) => Promise<void>;
  hangup: () => void;
  toggleMute: () => void;
  setMicrophone: (enabled: boolean) => void;
  toggleDeafen: () => void;
  toggleVideo: () => void;
  toggleScreenshare: () => void;
  setSpotlight: (spotlight: boolean) => void;
  setPresentation: (presentation: CallPresentation) => void;
}

export const callActionsAtom = atom<CallActions | null>(null);

export const MATRIX_ORG_CALL_SERVER = 'https://livekit-jwt.call.matrix.org';

/** A LiveKit service the user picked, used instead of the homeserver's (null: the homeserver's) */
export const callServerOverrideAtom = atomWithAccountStorage<string | null>(
  STORAGE_KEY_CALL_SERVER,
  null
);

export interface CommandActions {
  placeCall?: (roomId: string) => Promise<void> | void;
  joinVoice?: (roomId: string) => Promise<void> | void;
  hangup?: () => void;
}

export const commandActionsAtom = atom<CommandActions | null>(null);

export const pushToTalkModeAtom = atom(
  (get) => get(pushToTalkEnabledAtom) && !!get(keybindsAtom).pushToTalk
);
export const pushToTalkHeldAtom = atom(false);

export type GlobalKeyStatus = 'active' | 'taken' | 'no-permission' | 'unsupported';
export const globalKeyStatusAtom = atom<Partial<Record<string, GlobalKeyStatus>>>({});
export const globalKeysGrantedAtom = atom(0);
export const systemShortcutsAtom = atom<SystemShortcuts | null>(null);
