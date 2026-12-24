import { useCallback, useEffect, useRef } from 'react';
import { useAtomValue, useSetAtom, useStore } from 'jotai';
import { useTranslation } from 'react-i18next';
import type { CallSnapshot, LeaveReason } from '@/call/media';
import type { ActiveCall } from '@/call/activeCall';
import { BrowserCall, browserCallsAvailable } from '@/bridge/browserCall';
import {
  callServerOverrideAtom,
  callDevicesAtom,
  callVolumesAtom,
  callUserAudioAtom,
  callActionsAtom,
  callIsVoiceRoomAtom,
  callUiAtom,
  callSessionAtom,
  pendingCallRoomIdAtom,
  leavingCallRoomIdAtom,
  pushToTalkModeAtom,
  showNonVideoParticipantsAtom,
  showOwnScreenShareAtom,
  browserCallsAtom,
  browserCallWindowAtom,
  type CallPresentation,
} from '@/app/store/atoms/call';
import { currentRoomIdAtom } from '@/app/store/atoms/rooms';
import { settingsHighlightAtom, settingsOpenAtom, settingsPageAtom } from '@/app/store/atoms/ui';
import {
  deafenedAtom,
  micMutedAtom,
  noiseSuppressionAtom,
  echoCancellationAtom,
  autoGainControlAtom,
  screenShareQualityAtom,
  screenShareFpsAtom,
  screenShareCursorAtom,
  preferencesAtom,
  DEFAULT_PREFERENCES,
  type Preferences,
} from '@/app/store/atoms/settings';
import { useToast } from '@/app/hooks/useToast';
import { playVoiceSound, type VoiceSound } from '@/app/features/voice/voiceSounds';
import { loopSoundKind, playSoundKind } from '@/util/notificationSounds';
import { usePushToTalk } from '@/app/features/calls/usePushToTalk';
import { useScreenWakeLock } from './useScreenWakeLock';
import { AloneNotice } from './AloneNotice';
import { getMatrixClientOrNull, onSessionEnd } from '@/client/initMatrix';
import { hideScreenShareBar, onScreenShareStop, showScreenShareBar } from '@/util/desktop';

const LEAVE_CONFIRM_TIMEOUT_MS = 30_000;

function audioProcessingOf(prefs: Partial<Preferences>) {
  return {
    noiseSuppression: prefs.noiseSuppression ?? DEFAULT_PREFERENCES.noiseSuppression,
    echoCancellation: prefs.echoCancellation ?? DEFAULT_PREFERENCES.echoCancellation,
    autoGainControl: prefs.autoGainControl ?? DEFAULT_PREFERENCES.autoGainControl,
  };
}

const IDLE_UI = {
  roomId: null,
  phase: 'idle' as const,
  presentation: 'hidden' as const,
  isMuted: false,
  isDeafened: false,
  isVideoMuted: false,
  isScreenSharing: false,
  isSpotlight: true,
};

/** Mirrors the call's screen-share state onto the desktop shell's floating share bar. */
function useDesktopScreenShareBar(sharing: boolean, alive: boolean, toggleScreenshare: () => void) {
  const { t } = useTranslation();
  const shownRef = useRef(false);
  const sharingRef = useRef(sharing);
  sharingRef.current = sharing;
  const toggleRef = useRef(toggleScreenshare);
  toggleRef.current = toggleScreenshare;
  const active = sharing && alive;

  useEffect(() => {
    if (active === shownRef.current) return;
    shownRef.current = active;
    if (active) {
      showScreenShareBar({
        title: t('call.sharingTitle'),
        stop: t('call.stopShare'),
        back: t('call.returnToCall'),
      });
    } else {
      hideScreenShareBar();
    }
  }, [active, t]);

  useEffect(
    () => () => {
      if (!shownRef.current) return;
      shownRef.current = false;
      hideScreenShareBar();
    },
    []
  );

  useEffect(
    () =>
      onScreenShareStop(() => {
        if (sharingRef.current) toggleRef.current();
      }),
    []
  );
}

function playParticipantSounds(previous: CallSnapshot, snap: CallSnapshot): void {
  if (previous.ring !== snap.ring) {
    if (snap.ring === 'declined') playVoiceSound('call-declined');
    if (snap.ring === 'unanswered') playVoiceSound('call-no-answer');
  }

  const others = (s: CallSnapshot) =>
    new Set(s.participants.filter((p) => !p.isLocal).map((p) => p.userId));
  const before = others(previous);
  const after = others(snap);
  if ([...after].some((userId) => !before.has(userId))) playSoundKind('join');
  else if ([...before].some((userId) => !after.has(userId))) playSoundKind('leave');

  const old = new Map(previous.participants.map((p) => [p.identity, p]));
  let sound: VoiceSound | null = null;
  for (const p of snap.participants) {
    const was = old.get(p.identity);
    if (p.screenShared !== (was?.screenShared ?? false)) {
      sound = p.screenShared ? 'screenshare-start' : 'screenshare-stop';
    } else if (!p.isLocal && p.handRaised && !was?.handRaised) {
      sound ??= 'raise-hand';
    } else if (!p.isLocal && p.reaction && p.reaction !== was?.reaction) {
      sound ??= 'reaction';
    }
  }
  if (sound) playVoiceSound(sound);
}

export function CallController() {
  const { t } = useTranslation();
  const store = useStore();
  const toast = useToast();
  const session = useAtomValue(callSessionAtom);
  const setSession = useSetAtom(callSessionAtom);
  const setUi = useSetAtom(callUiAtom);
  const setActions = useSetAtom(callActionsAtom);
  const openSettings = useSetAtom(settingsOpenAtom);
  const setSettingsPage = useSetAtom(settingsPageAtom);
  const setSettingsHighlight = useSetAtom(settingsHighlightAtom);
  const openCallServerSettings = useCallback(() => {
    setSettingsPage('voice-video');
    setSettingsHighlight(t('settings.voiceVideo.callServer.title'));
    openSettings(true);
  }, [setSettingsPage, setSettingsHighlight, openSettings, t]);
  const openBrowserCallSettings = useCallback(() => {
    setSettingsPage('voice-video');
    setSettingsHighlight(t('settings.voiceVideo.browserCalls.title'));
    openSettings(true);
  }, [setSettingsPage, setSettingsHighlight, openSettings, t]);
  const currentRoomId = useAtomValue(currentRoomIdAtom);
  const sessionRef = useRef(session);
  useEffect(() => {
    sessionRef.current = session;
  }, [session]);

  const resetUi = useCallback(() => {
    setUi((prev) => ({ ...prev, ...IDLE_UI }));
  }, [setUi]);

  // Starts are serialized: a second start waits for the first instead of racing it into two
  // sessions. The generation says whether a start is still the one the user asked for last.
  const startGenerationRef = useRef(0);
  const startChainRef = useRef<Promise<void>>(Promise.resolve());
  const enqueueStart = useCallback((task: () => Promise<void>) => {
    const run = startChainRef.current.then(task);
    startChainRef.current = run.catch(() => {});
    return run;
  }, []);

  const start = useCallback(
    async (
      roomId: string,
      opts: { voiceOnly?: boolean; presentation?: CallPresentation; ring?: boolean } = {}
    ) => {
      const client = getMatrixClientOrNull();
      if (!client) return;
      // Already in (or joining) this room's call: a second click must not leave and rejoin it
      if (sessionRef.current?.roomId === roomId) return;
      const generation = ++startGenerationRef.current;
      const isCurrent = () => generation === startGenerationRef.current;
      const runStart = async (gen: number) => {
        const isCurrentRun = () => gen === startGenerationRef.current;
        if (!isCurrentRun()) return;
        store.set(pendingCallRoomIdAtom, roomId);
        // The webview can't make calls and the user asked for them in the browser: it runs there
        const inBrowser = browserCallsAvailable && store.get(browserCallsAtom);
        // The call code is big and most sessions never call, so it is fetched on its own
        const media = inBrowser ? null : await import('@/call/media').catch(() => null);
        if (!isCurrentRun()) return;
        if (!inBrowser && !media) {
          store.set(pendingCallRoomIdAtom, null);
          toast.error(t('common.loadPartFailed'));
          return;
        }
        const presentation = inBrowser ? 'hidden' : (opts.presentation ?? 'room');
        const previous = sessionRef.current;
        const previousRoomId = store.get(callUiAtom).roomId;
        store.set(
          leavingCallRoomIdAtom,
          previous && previousRoomId !== roomId ? previousRoomId : null
        );
        if (previous) {
          sessionRef.current = null;
          setSession(null);
          setUi((prev) => ({ ...prev, roomId: null, phase: 'idle', incoming: null, presentation }));
          await previous.leave('switch');
        } else {
          setUi((prev) => ({ ...prev, incoming: null, presentation }));
        }
        if (!isCurrentRun()) return;

        const micMuted = store.get(micMutedAtom);
        const deafened = store.get(deafenedAtom);
        const voiceOnly = !!opts.voiceOnly;
        const next: ActiveCall = media
          ? new media.CallMedia(client, roomId)
          : new BrowserCall(client, roomId);
        next.onNotice = (kind, message) =>
          toast.error(
            t(kind === 'microphone' ? 'call.micFailed' : 'call.cameraFailed', { error: message })
          );
        sessionRef.current = next;
        for (const [userId, audio] of Object.entries(store.get(callUserAudioAtom))) {
          next.setUserVolume(userId, audio.volume);
          next.setUserMuted(userId, audio.muted);
          if (audio.streamVolume !== undefined) next.setStreamVolume(userId, audio.streamVolume);
        }
        setSession(next);
        store.set(showNonVideoParticipantsAtom, true);
        store.set(showOwnScreenShareAtom, true);
        setUi((prev) => ({
          ...prev,
          roomId,
          phase: 'joining',
          voiceOnly,
          isMuted: micMuted || deafened,
          isDeafened: deafened,
          isVideoMuted: true,
          isScreenSharing: false,
          // Discord starts in grid view
          isSpotlight: false,
          presentation,
        }));
        store.set(pendingCallRoomIdAtom, null);

        if (!isCurrentRun()) {
          await next.leave('switch');
          return;
        }
        try {
          await next.join({
            video: !voiceOnly,
            microphone: !micMuted,
            deafened,
            devices: store.get(callDevicesAtom),
            audioProcessing: audioProcessingOf(store.get(preferencesAtom)),
            inputVolume: store.get(callVolumesAtom).input,
            pushToTalk: store.get(pushToTalkModeAtom),
            outputVolume: store.get(callVolumesAtom).output,
            ring: !!opts.ring,
            serviceUrl: store.get(callServerOverrideAtom) ?? undefined,
          });
        } catch {
          // Reported through the session snapshot (phase 'error')
        }
        if (!isCurrentRun()) {
          // Superseded while joining: leave this session instead of orphaning it publishing.
          await next.leave('switch');
          if (sessionRef.current === next) setSession(null);
        }
      };

      const runCheckedStart = async () => {
        if (!isCurrent()) return;
        store.set(pendingCallRoomIdAtom, roomId);
        const supported =
          !!store.get(callServerOverrideAtom) || (await client.rtcSupported().catch(() => false));
        if (!isCurrent()) {
          store.set(pendingCallRoomIdAtom, null);
          return;
        }
        if (!supported) {
          store.set(pendingCallRoomIdAtom, null);
          toast.error(t('call.homeserverUnsupported'), {
            duration: 10000,
            actionLabel: t('call.setCallServer'),
            onClick: openCallServerSettings,
          });
          return;
        }
        await runStart(generation);
      };
      await enqueueStart(runCheckedStart);
    },
    [store, setSession, setUi, openCallServerSettings, toast, t, enqueueStart]
  );

  const pushToTalkMode = useAtomValue(pushToTalkModeAtom);
  useEffect(() => {
    session?.setPushToTalk(pushToTalkMode);
  }, [session, pushToTalkMode]);

  useEffect(() => {
    if (!session) return;
    let previous: CallSnapshot | null = null;
    let stopRingback: (() => void) | null = null;
    // A call in the browser makes its sounds and shows its errors there
    const quiet = !!session.inBrowser;
    // Where the webview can't call, the browser can; in the browser's call window, another browser
    const unsupportedMessage = (fallback: string) =>
      store.get(browserCallWindowAtom)
        ? t('call.window.unsupported')
        : browserCallsAvailable
          ? t('call.unsupportedBrowserCalls')
          : fallback;
    const sync = () => {
      const snap = session.getSnapshot();
      if (!quiet && snap.ring === 'ringing' && snap.phase !== 'left' && snap.phase !== 'error') {
        stopRingback ??= loopSoundKind('ringback');
      } else if (stopRingback) {
        stopRingback();
        stopRingback = null;
      }
      if (snap.phase === 'error' || snap.phase === 'left') {
        if (snap.phase === 'error' && snap.error && (!quiet || snap.errorKind === 'browser')) {
          const wasJoined = previous?.phase === 'joined';
          const reason = (() => {
            switch (snap.errorKind) {
              case 'unsupported':
                return t('call.noWebrtc');
              case 'auth':
                return t('call.errorAuth');
              case 'membership':
                return t('call.errorMembership');
              case 'connection':
                return t('call.errorConnection');
              default:
                return snap.error;
            }
          })();
          const message =
            snap.errorKind === 'noSfu'
              ? t('call.noSfuBackup')
              : snap.errorKind === 'unsupported'
                ? unsupportedMessage(t('call.startFailed', { error: reason }))
                : snap.errorKind === 'unsupportedEncryption'
                  ? unsupportedMessage(t('call.unsupportedEncryption'))
                  : snap.errorKind === 'browser'
                    ? t('call.browserFailed', { error: snap.error })
                    : snap.errorKind === 'timeout'
                      ? t('call.joinTimeout')
                      : snap.errorKind === 'disconnected'
                        ? t('call.disconnected')
                        : snap.errorKind === 'replaced'
                          ? t('call.replaced')
                          : snap.errorKind === 'removed'
                            ? t('call.removed')
                            : wasJoined
                              ? t('call.failed', { error: reason })
                              : t('call.startFailed', { error: reason });
          // No call server, or the one picked in settings can't be reached: offer to change it
          const offerCallServer =
            snap.errorKind === 'noSfu' ||
            (snap.errorKind === 'connection' && !!store.get(callServerOverrideAtom));
          // The webview can't call: offer the setting that opens calls in the browser
          const offerBrowserCalls =
            browserCallsAvailable &&
            (snap.errorKind === 'unsupported' ||
              snap.errorKind === 'unsupportedEncryption' ||
              snap.errorKind === 'browser');
          toast.error(message, {
            duration: 10000,
            ...(offerCallServer
              ? { actionLabel: t('call.setCallServer'), onClick: openCallServerSettings }
              : offerBrowserCalls
                ? { actionLabel: t('call.browserCallsAction'), onClick: openBrowserCallSettings }
                : {}),
          });
        }
        if (sessionRef.current === session) {
          sessionRef.current = null;
          setSession(null);
          resetUi();
        }
        return;
      }
      if (!quiet && previous && previous.phase !== 'joined' && snap.phase === 'joined') {
        playSoundKind('join');
      }
      if (!quiet && previous?.phase === 'joined' && snap.phase === 'joined') {
        playParticipantSounds(previous, snap);
        if (previous.deafened !== snap.deafened) {
          playVoiceSound(snap.deafened ? 'deafen' : 'undeafen');
        } else if (previous.microphone !== snap.microphone) {
          playSoundKind(snap.microphone ? 'unmute' : 'mute');
        }
        if (previous.camera !== snap.camera) {
          playSoundKind(snap.camera ? 'camera-on' : 'camera-off');
        }
      }
      previous = snap;
      setUi((prev) =>
        prev.roomId !== snap.roomId
          ? prev
          : snap.phase !== 'joined'
            ? { ...prev, phase: 'joining' }
            : {
                ...prev,
                phase: 'joined',
                isMuted: !snap.microphone,
                isDeafened: snap.deafened,
                isVideoMuted: !snap.camera,
                isScreenSharing: snap.screenshare,
              }
      );
    };
    sync();
    const unsubscribe = session.subscribe(sync);
    return () => {
      unsubscribe();
      stopRingback?.();
    };
  }, [
    session,
    setSession,
    setUi,
    resetUi,
    toast,
    t,
    store,
    openCallServerSettings,
    openBrowserCallSettings,
  ]);

  const endCall = useCallback(
    (reason: LeaveReason) => {
      // A start still joining must not publish into the call the user just hung up.
      startGenerationRef.current++;
      const current = sessionRef.current;
      // A voice channel says you left it; a call between people says it ended
      if (current) playSoundKind(store.get(callIsVoiceRoomAtom) ? 'leave' : 'callend');
      store.set(leavingCallRoomIdAtom, current ? store.get(callUiAtom).roomId : null);
      sessionRef.current = null;
      setSession(null);
      resetUi();
      void current?.leave(reason);
    },
    [setSession, resetUi, store]
  );
  const hangup = useCallback(() => endCall('hangup'), [endCall]);

  const leavingRoomId = useAtomValue(leavingCallRoomIdAtom);
  useEffect(() => {
    if (!leavingRoomId) return;
    const timer = setTimeout(
      () => store.set(leavingCallRoomIdAtom, null),
      LEAVE_CONFIRM_TIMEOUT_MS
    );
    return () => clearTimeout(timer);
  }, [leavingRoomId, store]);

  const run = useCallback(
    (action: (s: ActiveCall, snap: CallSnapshot) => Promise<void>) => {
      const current = sessionRef.current;
      if (!current) return;
      action(current, current.getSnapshot()).catch((err: unknown) =>
        toast.error(err instanceof Error ? err.message : String(err))
      );
    },
    [toast]
  );

  const setMicrophone = useCallback(
    (enabled: boolean) => run((s) => s.setMicrophone(enabled)),
    [run]
  );
  const setTransmitting = useCallback((on: boolean) => {
    sessionRef.current?.setTransmitting(on);
  }, []);
  const toggleMute = useCallback(
    () =>
      run((s, snap) => {
        // Until joined the snapshot has no microphone yet; the preferences say what join will do
        const joined = snap.phase === 'joined';
        const enable = joined
          ? !snap.microphone
          : store.get(micMutedAtom) || store.get(deafenedAtom);
        store.set(micMutedAtom, !enable);
        if (enable) store.set(deafenedAtom, false); // unmuting undeafens
        if (!joined)
          setUi((prev) => ({ ...prev, isMuted: !enable, isDeafened: !enable && prev.isDeafened }));
        return s.setMicrophone(enable);
      }),
    [run, store, setUi]
  );
  const toggleDeafen = useCallback(
    () =>
      run(async (s, snap) => {
        const joined = snap.phase === 'joined';
        const deafen = !(joined ? snap.deafened : store.get(deafenedAtom));
        store.set(deafenedAtom, deafen);
        if (!joined) {
          const muted = deafen || store.get(micMutedAtom);
          setUi((prev) => ({ ...prev, isMuted: muted, isDeafened: deafen }));
        }
        await s.setDeafened(deafen);
        if (!deafen && !store.get(micMutedAtom)) await s.setMicrophone(true);
      }),
    [run, store, setUi]
  );
  const toggleVideo = useCallback(() => run((s, snap) => s.setCamera(!snap.camera)), [run]);
  const toggleScreenshare = useCallback(
    () =>
      run((s, snap) =>
        s.setScreenShare(!snap.screenshare, {
          maxHeight:
            store.get(screenShareQualityAtom) === 'source'
              ? null
              : Number(store.get(screenShareQualityAtom)) || 1080,
          fps: store.get(screenShareFpsAtom),
          cursor: store.get(screenShareCursorAtom),
        })
      ),
    [run, store]
  );
  const setSpotlight = useCallback(
    (spotlight: boolean) => setUi((prev) => ({ ...prev, isSpotlight: spotlight })),
    [setUi]
  );
  const setPresentation = useCallback(
    (presentation: CallPresentation) => {
      // The browser's call window only shows the call; a call in the browser has nothing here
      if (store.get(browserCallWindowAtom) || sessionRef.current?.inBrowser) return;
      setUi((prev) => ({ ...prev, presentation }));
    },
    [setUi, store]
  );

  usePushToTalk(session ? setTransmitting : null);
  useScreenWakeLock(!!session);

  // A change in Settings > Voice & Audio reaches the microphone of the running call
  const noiseSuppression = useAtomValue(noiseSuppressionAtom);
  const echoCancellation = useAtomValue(echoCancellationAtom);
  const autoGainControl = useAtomValue(autoGainControlAtom);
  useEffect(() => {
    void session?.setAudioProcessing({ noiseSuppression, echoCancellation, autoGainControl });
  }, [session, noiseSuppression, echoCancellation, autoGainControl]);

  const roomId = useAtomValue(callUiAtom).roomId;
  const isScreenSharing = useAtomValue(callUiAtom).isScreenSharing;
  // A call in the browser shares from there, with the browser's own sharing bar
  useDesktopScreenShareBar(
    isScreenSharing,
    session !== null && !session.inBrowser,
    toggleScreenshare
  );
  useEffect(() => {
    if (roomId === null || currentRoomId === roomId) return;
    setUi((prev) =>
      prev.presentation === 'fullscreen' ? { ...prev, presentation: 'room' } : prev
    );
  }, [roomId, currentRoomId, setUi]);

  // Coming back to the call's room docks a call that was minimised (by hand, or by following you
  // out of the room) back in.
  const previousRoomIdRef = useRef(currentRoomId);
  useEffect(() => {
    const previous = previousRoomIdRef.current;
    previousRoomIdRef.current = currentRoomId;
    if (roomId === null || currentRoomId !== roomId || previous === roomId) return;
    setUi((prev) => (prev.presentation === 'tile' ? { ...prev, presentation: 'room' } : prev));
  }, [roomId, currentRoomId, setUi]);

  useEffect(() => {
    setActions({
      start,
      hangup,
      toggleMute,
      setMicrophone,
      toggleDeafen,
      toggleVideo,
      toggleScreenshare,
      setSpotlight,
      setPresentation,
    });
    return () => setActions(null);
  }, [
    start,
    hangup,
    toggleMute,
    setMicrophone,
    toggleDeafen,
    toggleVideo,
    toggleScreenshare,
    setSpotlight,
    setPresentation,
    setActions,
  ]);

  useEffect(
    () =>
      onSessionEnd(async () => {
        startGenerationRef.current++;
        const current = sessionRef.current;
        if (!current) return;
        sessionRef.current = null;
        setSession(null);
        resetUi();
        await current.leave('signedOut');
      }),
    [setSession, resetUi]
  );

  useEffect(() => {
    const onUnload = () => void sessionRef.current?.leave('unload');
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, []);

  if (session?.inBrowser) return null;
  return <AloneNotice session={session} onLeave={() => endCall('alone')} />;
}
