/**
 * The call page the desktop app opens in the system browser when its webview has no WebRTC
 * (bridge/browserCall.ts, src/browser_call.rs). It runs the call with the app's own core over the
 * loopback connection and reports the call's state back, so the app's controls stay in sync.
 */
import { StrictMode, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { getDefaultStore, useAtomValue } from 'jotai';
import { useTranslation } from 'react-i18next';
import { SpeakerHighIcon } from '@phosphor-icons/react';
import { MudrixClient } from '@mudrix/core';
import i18n from '@/i18n';
import { connectLoopback, type LoopbackLink } from '@/core/rpc/loopback';
import { adoptClient } from '@/client/initMatrix';
import { setStoredUserId } from '@/const/accountStorage';
import { STORAGE_KEY_LANGUAGE } from '@/const/storageKeys';
import type { ActiveCall } from '@/call/activeCall';
import type { CallSnapshot } from '@/call/media';
import type { AppMessage, BrowserCallRequest, CallWindowMessage } from '@/bridge/browserCall';
import { queryClient } from '@/app/queryClient';
import { DataSync, useRoom } from '@/app/data';
import { currentRoomIdAtom } from '@/app/store/atoms/rooms';
import {
  browserCallWindowAtom,
  callActionsAtom,
  callDevicesAtom,
  callServerOverrideAtom,
  callSessionAtom,
  callShowReactionsAtom,
  callUserAudioAtom,
  callVolumesAtom,
  pushToTalkModeAtom,
  shareScreenAudioAtom,
} from '@/app/store/atoms/call';
import {
  customThemesAtom,
  deafenedAtom,
  effectiveThemeAtom,
  keybindsAtom,
  micMutedAtom,
  preferencesAtom,
} from '@/app/store/atoms/settings';
import { THEMES, DEFAULT_THEME } from '@/theme/themes.css';
import {
  applyCustomThemeVars,
  isCustomThemeName,
  isLightTheme,
  resolveThemeColors,
  setCustomThemeRegistry,
} from '@/theme/customThemes';
import { ToastContainer } from '@/app/components/Toast';
import { ErrorDialog } from '@/app/components/ErrorDialog';
import { CallContainer, CallContainerProvider } from '@/app/features/calls/CallContainer';
import { CallLayer } from '@/app/features/calls/CallLayer';
import { CallController } from '@/app/features/calls/CallController';
import { WatchTogetherController } from '@/app/features/calls/watchTogether/WatchTogetherController';
import * as headerCss from '@/app/features/timeline/RoomHeader.css';
import * as css from './BrowserCallWindow.css';

const SNAPSHOT_INTERVAL_MS = 100;

/** The call methods the app may run here (bridge/browserCall.ts) */
const COMMANDS = new Set<string>([
  'leave',
  'ringAgain',
  'setStreamVolume',
  'setMicrophone',
  'setPushToTalk',
  'setTransmitting',
  'setInputVolume',
  'setAudioProcessing',
  'setOutputVolume',
  'sendReaction',
  'setHandRaised',
  'setDeafened',
  'setCamera',
  'setScreenShare',
  'setScreenShareQuality',
  'switchDevice',
  'startAudio',
  'setUserVolume',
  'setUserMuted',
  'setWatchingScreen',
  'setCameraHidden',
  'playSound',
  'prefetchSound',
  'stopSounds',
  'sendData',
]);

/** The snapshot without its media tracks, which only exist on this page */
function plain(snapshot: CallSnapshot): CallSnapshot {
  return {
    ...snapshot,
    participants: snapshot.participants.map((p) => ({ ...p, camera: null, screen: null })),
  };
}

/** Stored settings are read when an atom is first used: these are, before the call reads them */
function SettingsPrimer() {
  useAtomValue(micMutedAtom);
  useAtomValue(deafenedAtom);
  useAtomValue(preferencesAtom);
  useAtomValue(keybindsAtom);
  useAtomValue(callDevicesAtom);
  useAtomValue(callVolumesAtom);
  useAtomValue(pushToTalkModeAtom);
  useAtomValue(callServerOverrideAtom);
  useAtomValue(callUserAudioAtom);
  useAtomValue(callShowReactionsAtom);
  useAtomValue(shareScreenAudioAtom);
  return null;
}

/** The app's theme, as the app sets it (App.tsx) */
function useWindowTheme() {
  const theme = useAtomValue(effectiveThemeAtom);
  const customThemes = useAtomValue(customThemesAtom);
  setCustomThemeRegistry(customThemes);
  useEffect(() => {
    const custom = isCustomThemeName(theme);
    const themeClass = custom
      ? THEMES[isLightTheme(theme) ? 'Ethereal' : DEFAULT_THEME]
      : (THEMES[theme] ?? THEMES[DEFAULT_THEME]);
    Object.values(THEMES).forEach((cls) => document.documentElement.classList.remove(cls));
    document.documentElement.classList.add(themeClass);
    applyCustomThemeVars(custom ? resolveThemeColors(theme) : null);
  }, [theme, customThemes]);
}

function Notice({ title, body }: { title: string; body: string }) {
  return (
    <div className={css.notice}>
      <h1 className={css.noticeTitle}>{title}</h1>
      <p className={css.noticeBody}>{body}</p>
    </div>
  );
}

function BrowserCallWindow({
  link,
  client,
  request,
}: {
  link: LoopbackLink;
  client: MudrixClient;
  request: BrowserCallRequest;
}) {
  const { t } = useTranslation();
  const store = getDefaultStore();
  const actions = useAtomValue(callActionsAtom);
  const session = useAtomValue(callSessionAtom);
  const room = useRoom(request.roomId);
  const [ended, setEnded] = useState(false);
  const started = useRef(false);
  const hadSession = useRef(false);
  const queued = useRef<Extract<AppMessage, { type: 'command' }>[]>([]);

  useWindowTheme();

  useEffect(() => {
    document.title = room?.name ? `${room.name} · Mudrix` : 'Mudrix';
  }, [room?.name]);

  useEffect(() => {
    if (!actions || started.current) return;
    started.current = true;
    void actions
      .start(request.roomId, {
        voiceOnly: request.voiceOnly,
        ring: request.ring,
        presentation: 'fullscreen',
      })
      .finally(() => {
        // Never started (the call code didn't load, or the server has no calls): the app hears
        if (hadSession.current || store.get(callSessionAtom)) return;
        setEnded(true);
        link.send({ type: 'ended' } satisfies CallWindowMessage);
      });
  }, [actions, request, link, store]);

  useEffect(() => {
    const run = (current: ActiveCall, message: Extract<AppMessage, { type: 'command' }>) => {
      const reply = (error?: string) =>
        link.send({ type: 'reply', id: message.id, error } satisfies CallWindowMessage);
      if (!COMMANDS.has(message.method)) {
        reply(`unknown command ${message.method}`);
        return;
      }
      const method = (current as unknown as Record<string, (...args: unknown[]) => unknown>)[
        message.method
      ];
      Promise.resolve()
        .then(() => method.apply(current, message.args))
        .then(
          () => reply(),
          (error: unknown) => reply(error instanceof Error ? error.message : String(error))
        );
    };
    link.onControl((data) => {
      const message = data as AppMessage;
      if (message.type === 'focus') {
        window.focus();
        return;
      }
      const current = store.get(callSessionAtom);
      if (current) run(current, message);
      else queued.current.push(message);
    });
    link.onEnd((appGone) => {
      const current = store.get(callSessionAtom);
      if (current) void current.leave(appGone ? 'unload' : 'hangup').catch(() => {});
      else setEnded(true);
    });
    return store.sub(callSessionAtom, () => {
      const current = store.get(callSessionAtom);
      if (!current) return;
      for (const message of queued.current.splice(0)) run(current, message);
    });
  }, [link, store]);

  useEffect(() => {
    if (!session) {
      if (!hadSession.current) return;
      setEnded(true);
      // The membership has to be gone before the app closes this page's connection
      void import('@/call/media')
        .then(({ leavesSettled }) => leavesSettled())
        .catch(() => {})
        .then(() => {
          link.send({ type: 'ended' } satisfies CallWindowMessage);
          link.close();
          window.close();
        });
      return;
    }
    hadSession.current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const send = () =>
      link.send({
        type: 'snapshot',
        snapshot: plain(session.getSnapshot()),
      } satisfies CallWindowMessage);
    send();
    const unsubscribe = session.subscribe(() => {
      const phase = session.getSnapshot().phase;
      if (phase === 'left' || phase === 'error') {
        clearTimeout(timer);
        timer = undefined;
        send();
        return;
      }
      timer ??= setTimeout(() => {
        timer = undefined;
        send();
      }, SNAPSHOT_INTERVAL_MS);
    });
    return () => {
      clearTimeout(timer);
      unsubscribe();
    };
  }, [session, link]);

  if (ended) {
    return (
      <>
        <Notice title={t('call.window.endedTitle')} body={t('call.window.endedBody')} />
        <ToastContainer />
        <ErrorDialog />
      </>
    );
  }

  return (
    <CallContainerProvider>
      <main className={css.window}>
        <header className={headerCss.header}>
          <SpeakerHighIcon size={18} className={headerCss.roomIcon} />
          <span className={headerCss.roomName}>{room?.name ?? ''}</span>
        </header>
        <CallContainer />
        <CallLayer client={client} />
        <CallController />
        <WatchTogetherController />
      </main>
      <ToastContainer />
      <ErrorDialog />
    </CallContainerProvider>
  );
}

/** Renders the call page; main.tsx runs it once the translations are there */
export async function startBrowserCallWindow() {
  const element = document.getElementById('root');
  if (!element) throw new Error('Root element not found');
  const root = createRoot(element);
  // The port and token are in the fragment, which never reaches a server; not kept in history
  const params = new URLSearchParams(location.hash.slice(1));
  history.replaceState(null, '', `${location.pathname}${location.search}`);

  let link: LoopbackLink;
  try {
    link = await connectLoopback(
      `ws://127.0.0.1:${params.get('port') ?? ''}/call?token=${params.get('token') ?? ''}`
    );
  } catch {
    root.render(
      <Notice title={i18n.t('call.window.expiredTitle')} body={i18n.t('call.window.expiredBody')} />
    );
    return;
  }

  const request = link.hello.request as BrowserCallRequest;
  for (const [key, value] of Object.entries(request.settings)) localStorage.setItem(key, value);
  const language = localStorage.getItem(STORAGE_KEY_LANGUAGE);
  if (language) await i18n.changeLanguage(language).catch(() => {});

  const client = new MudrixClient(link.hello.client);
  adoptClient(client);
  setStoredUserId(client.userId() ?? null);
  const store = getDefaultStore();
  store.set(browserCallWindowAtom, true);
  store.set(currentRoomIdAtom, request.roomId);

  root.render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <SettingsPrimer />
          <DataSync client={client} />
          <BrowserCallWindow link={link} client={client} request={request} />
        </MemoryRouter>
      </QueryClientProvider>
    </StrictMode>
  );
}
