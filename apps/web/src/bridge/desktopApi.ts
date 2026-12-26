/** `window.desktopAPI` on Tauri: what the desktop app adds to the web UI */
import { getVersion } from '@tauri-apps/api/app';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { revealItemInDir } from '@tauri-apps/plugin-opener';
import { getCurrentWindow, UserAttentionType } from '@tauri-apps/api/window';
import {
  getDesktopSources,
  onOpenDesktopPicker,
  openScreenCaptureSettings,
  screenShareAudioSupported,
  selectDesktopSource,
  startScreenShare,
} from './screenCapture';

export function onDesktopEvent<T>(event: string, listener: (payload: T) => void): () => void {
  const unlisten = listen<T>(event, (e) => listener(e.payload));
  return () => void unlisten.then((stop) => stop());
}

function platform(): string {
  if (/Mac/.test(navigator.userAgent)) return 'darwin';
  if (/Win/.test(navigator.userAgent)) return 'win32';
  return 'linux';
}

interface ClipboardFile {
  name: string;
  mime: string;
  data: string;
}

function asFiles(files: ClipboardFile[]): File[] {
  return files.map(({ name, mime, data }) => {
    const binary = atob(data);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return new File([bytes], name, { type: mime });
  });
}

async function readClipboardFiles(): Promise<File[]> {
  return asFiles(await invoke<ClipboardFile[]>('clipboard_files'));
}

async function readFilePaths(paths: string[]): Promise<File[]> {
  return asFiles(await invoke<ClipboardFile[]>('read_file_paths', { paths }));
}

const takePendingRoom = () => invoke<string | null>('take_pending_room');

/** The shell's authoritative update snapshot (pending kind + in-flight activity). */
async function updateSnapshot(): Promise<UpdateStateSnapshot> {
  return invoke<UpdateStateSnapshot>('update_state');
}

interface LiveSubscription {
  stop: () => void;
  /** Resolves once the event registration is live at the shell (or failed). */
  registered: Promise<void>;
  stopped: () => boolean;
  /** Whether an accepted event has already been delivered on this subscription. */
  sawEvent: () => boolean;
}

/**
 * A Tauri event subscription with the races `onDesktopEvent` cannot give update state:
 * registration is awaitable (snapshots must not be fetched before events can arrive),
 * payloads are validated (an explicit kind/activity or nothing — never guessed), and
 * once unsubscribed no callback fires again, however late its registration lands.
 */
function liveListen<T>(
  event: string,
  accept: (payload: unknown) => payload is T,
  listener: (payload: T) => void
): LiveSubscription {
  let stopped = false;
  let seen = false;
  let unlisten: (() => void) | undefined;
  const registered = listen<unknown>(event, (e) => {
    if (stopped || !accept(e.payload)) return;
    seen = true;
    listener(e.payload);
  })
    .then((stop) => {
      if (stopped) stop();
      else unlisten = stop;
    })
    .catch(() => {});
  return {
    stop: () => {
      stopped = true;
      unlisten?.();
    },
    registered,
    stopped: () => stopped,
    sawEvent: () => seen,
  };
}

const isPendingKind = (payload: unknown): payload is UpdatePendingKind =>
  payload === 'none' || payload === 'download' || payload === 'install';

const isActivity = (payload: unknown): payload is UpdateActivityKind | null =>
  payload === null ||
  payload === 'checking' ||
  payload === 'downloading' ||
  payload === 'installing';

const isProgressPayload = (
  payload: unknown
): payload is { downloaded: number; total: number | null; percent: number | null } =>
  typeof payload === 'object' &&
  payload !== null &&
  'percent' in payload &&
  (typeof payload.percent === 'number' || payload.percent === null);

export const desktopApi: DesktopAPI = {
  showNotification: ({ title, body, icon, avatar, roomUrl, tag }) =>
    invoke<boolean>('show_notification', {
      title,
      body,
      icon,
      avatar: avatar && Array.from(avatar),
      roomUrl,
      tag,
    }),
  closeNotifications: (tag) => invoke('close_notifications', { tag }),
  // A clicked notification leaves its room with the app until the UI takes it
  onOpenRoom(listener) {
    return onDesktopEvent('open-room', () => {
      void takePendingRoom().then((url) => url && listener(url));
    });
  },
  getPendingRoom: takePendingRoom,
  requestAttention(on) {
    void getCurrentWindow()
      .requestUserAttention(on ? UserAttentionType.Critical : null)
      .catch(() => {});
  },
  getAppVersion: getVersion,
  getPlatform: platform,
  setTitleBarTheme(background) {
    void invoke('set_background_color', { color: background }).catch(() => {});
  },
  // Raw body (the bytes) with the name in a header; the shell sanitises it and returns the path
  saveDownload: (bytes, filename) =>
    invoke<string>('save_download', bytes, {
      headers: { 'x-filename': encodeURIComponent(filename) },
    }),
  revealFile: (path) => revealItemInDir(path),
  // Several files from one action: one folder dialog, then every file is written there
  saveFiles: (files) => invoke<string[] | null>('save_files', { files }),
  pickKeyFileToSave: (defaultName) =>
    invoke<string | null>('pick_key_file_to_save', { defaultName }),
  pickKeyFileToOpen: () => invoke<string | null>('pick_key_file_to_open'),
  getSettings: () => invoke<DesktopSettings>('get_desktop_settings'),
  setSettings: (patch) => invoke<DesktopSettings>('set_desktop_settings', { patch }),
  systemPermissionBlocks: () => invoke('system_permission_blocks'),
  openSystemPermission: (device) => invoke('open_system_permission', { device }),
  onSettingsChange: (listener) =>
    onDesktopEvent<DesktopSettings>('desktop://settings-changed', listener),
  setUnreadCount(total, highlight) {
    void invoke('set_unread_count', { total, highlight }).catch(() => {});
  },
  setTrayLabels(labels) {
    void invoke('set_tray_labels', { labels }).catch(() => {});
  },
  openLogFolder: () => invoke('open_log_dir'),
  writeLog: (error, line) => invoke('write_web_log', { error, line }),
  // The window and taskbar icon follow the theme; null restores the bundled icons
  async setAppIcon(logoUrl) {
    try {
      if (!logoUrl) {
        await invoke('set_app_icon', { png: null });
        return;
      }
      const image = new Image();
      image.src = logoUrl;
      await image.decode();
      const size = 256;
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      const context = canvas.getContext('2d');
      if (!context) return;
      context.drawImage(image, 0, 0, size, size);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (!blob) return;
      await invoke('set_app_icon', { png: Array.from(new Uint8Array(await blob.arrayBuffer())) });
    } catch (error) {
      console.warn('[desktop] set_app_icon failed', error);
    }
  },
  onFullscreenChange: (listener) => onDesktopEvent<boolean>('fullscreen-changed', listener),
  // The call's window of its own is opened by the web app with window.open; the shell answers it
  // and says when the window is gone, however it went
  hideCallPopout() {
    void invoke('hide_call_popout').catch(() => {});
  },
  onCallPopoutClosed: (listener) => onDesktopEvent('call-popout-closed', () => listener()),
  setGlobalKey: (id, code) => invoke('global_key_set', { id, code }),
  onGlobalKey: (listener) =>
    onDesktopEvent<{ id: string; down: boolean }>('global-key', ({ id, down }) =>
      listener(id, down)
    ),
  systemShortcuts: (codes) => invoke<SystemShortcuts | null>('system_shortcuts', { codes }),
  onSystemShortcuts: (listener) => onDesktopEvent<SystemShortcuts>('system-shortcuts', listener),
  setKeepAwake: (on) => invoke('keep_awake', { on }),
  getPushToTalkPermission: () => invoke<boolean>('global_keys_permission', { prompt: false }),
  requestPushToTalkPermission: () => invoke<boolean>('global_keys_permission', { prompt: true }),
  onUpdateDownloaded(listener) {
    const sub = liveListen('update-downloaded', isPendingKind, listener);
    // Snapshot only after registration is live, and only if no event raced ahead of it:
    // an event delivered meanwhile is newer than anything the snapshot can report.
    void sub.registered.then(() => {
      if (sub.sawEvent()) return;
      return updateSnapshot()
        .then((snapshot) => {
          if (!sub.stopped() && !sub.sawEvent() && snapshot.pending !== 'none') {
            listener(snapshot.pending);
          }
        })
        .catch(() => {});
    });
    return sub.stop;
  },
  onUpdateActivity: (listener) => liveListen('update-activity', isActivity, listener).stop,
  updateState: updateSnapshot,
  onUpdateProgress: (listener) => liveListen('update-progress', isProgressPayload, listener).stop,
  installUpdate: () => invoke<void>('install_update'),
  checkForUpdate: (includePrereleases) => invoke('check_for_update', { includePrereleases }),
  updateMode: () => invoke('update_mode'),
  restartApp: () => {
    void invoke('restart_app');
  },
  getDesktopSources,
  onOpenDesktopPicker,
  selectDesktopSource,
  openScreenCaptureSettings,
  screenShareAudioSupported,
  startScreenShare,
  readClipboardFiles: platform() === 'linux' ? readClipboardFiles : undefined,
  readFilePaths: platform() === 'linux' ? readFilePaths : undefined,
};
