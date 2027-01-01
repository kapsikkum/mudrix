/** `window.desktopAPI` on Tauri: what the desktop app adds to the web UI */
import { getVersion } from '@tauri-apps/api/app';
import { Channel, invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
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

/** The shell's authoritative update snapshot (revisioned pending + activity + progress). */
async function updateSnapshot(): Promise<UpdateStateSnapshot> {
  return invoke<UpdateStateSnapshot>('update_state');
}

const isUpdateState = (payload: unknown): payload is UpdateStateSnapshot => {
  if (typeof payload !== 'object' || payload === null) return false;
  const snapshot = payload as Partial<UpdateStateSnapshot>;
  const progress = snapshot.progress;
  return (
    typeof snapshot.revision === 'number' &&
    Number.isFinite(snapshot.revision) &&
    (snapshot.pending === 'none' ||
      snapshot.pending === 'download' ||
      snapshot.pending === 'install') &&
    (snapshot.activity === null ||
      snapshot.activity === 'checking' ||
      snapshot.activity === 'downloading' ||
      snapshot.activity === 'installing') &&
    (progress === null ||
      (typeof progress === 'object' &&
        typeof progress.downloaded === 'number' &&
        (progress.total === null || typeof progress.total === 'number') &&
        (progress.percent === null || typeof progress.percent === 'number')))
  );
};

/**
 * The one `update-state` subscription. Registration is awaited before the initial
 * snapshot is fetched, and the snapshot is delivered through the same callback as
 * events: the consumer's revision guard orders them (a fetch that resolves after a
 * newer event is dropped whole). Once unsubscribed, nothing fires again — however
 * late registration lands or the fetch resolves.
 */
function onUpdateState(listener: (snapshot: UpdateStateSnapshot) => void): () => void {
  let stopped = false;
  let unlisten: (() => void) | undefined;
  const deliver = (snapshot: UpdateStateSnapshot) => {
    if (!stopped) listener(snapshot);
  };
  void listen<unknown>('update-state', (e) => {
    if (isUpdateState(e.payload)) deliver(e.payload);
  })
    .then((stop) => {
      if (stopped) {
        stop();
        return;
      }
      unlisten = stop;
      return updateSnapshot()
        .then((snapshot) => {
          if (isUpdateState(snapshot)) deliver(snapshot);
        })
        .catch(() => {});
    })
    .catch(() => {});
  return () => {
    stopped = true;
    unlisten?.();
  };
}

/** The shell's authoritative Flatpak update snapshot (revision + state). */
async function flatpakUpdateSnapshot(): Promise<FlatpakUpdateSnapshot> {
  return invoke<FlatpakUpdateSnapshot>('flatpak_update_state');
}

const isFlatpakUpdate = (payload: unknown): payload is FlatpakUpdateSnapshot => {
  if (typeof payload !== 'object' || payload === null) return false;
  const snapshot = payload as Partial<FlatpakUpdateSnapshot>;
  const update = snapshot.update as unknown as
    { status?: unknown; percent?: unknown; message?: unknown } | null | undefined;
  if (typeof snapshot.revision !== 'number' || !Number.isFinite(snapshot.revision)) return false;
  if (typeof update !== 'object' || update === null) return false;
  switch (update.status) {
    case 'unavailable':
    case 'upToDate':
    case 'available':
    case 'installed':
      return true;
    case 'installing':
      return update.percent === null || typeof update.percent === 'number';
    case 'failed':
      return typeof update.message === 'string';
    default:
      return false;
  }
};

/**
 * The one `flatpak-update` subscription, exactly as `onUpdateState`: registration is
 * awaited before the initial snapshot is fetched, and the snapshot is delivered through
 * the same callback as events — the consumer's revision guard orders them (a fetch that
 * resolves after a newer event is dropped whole). Once unsubscribed, nothing fires
 * again, however late registration lands or the fetch resolves. This is what makes a
 * remount clean: a fresh subscription replays the shell's current snapshot, installing
 * and all, instead of starting blank or from a stale fetch.
 */
function onFlatpakUpdate(listener: (snapshot: FlatpakUpdateSnapshot) => void): () => void {
  let stopped = false;
  let unlisten: (() => void) | undefined;
  const deliver = (snapshot: FlatpakUpdateSnapshot) => {
    if (!stopped) listener(snapshot);
  };
  void listen<unknown>('flatpak-update', (e) => {
    if (isFlatpakUpdate(e.payload)) deliver(e.payload);
  })
    .then((stop) => {
      if (stopped) {
        stop();
        return;
      }
      unlisten = stop;
      return flatpakUpdateSnapshot()
        .then((snapshot) => {
          if (isFlatpakUpdate(snapshot)) deliver(snapshot);
        })
        .catch(() => {});
    })
    .catch(() => {});
  return () => {
    stopped = true;
    unlisten?.();
  };
}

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
  async saveMedia(client, source, filename, size, token, report) {
    const onProgress = new Channel<{ received: number; total: number | null }>(report);
    return invoke<string>('save_media', {
      client: await client.ready,
      source,
      filename,
      size,
      token,
      onProgress,
    });
  },
  revealFile: (path) => invoke('reveal_file', { path }),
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
  watchSystemIdle: (afterMs) => invoke('watch_system_idle', { afterMs }),
  onSystemAway: (listener) => onDesktopEvent<boolean>('system-away', listener),
  getPushToTalkPermission: () => invoke<boolean>('global_keys_permission', { prompt: false }),
  requestPushToTalkPermission: () => invoke<boolean>('global_keys_permission', { prompt: true }),
  onUpdateState,
  updateState: updateSnapshot,
  installUpdate: () => invoke<void>('install_update'),
  checkForUpdate: (includePrereleases) => invoke('check_for_update', { includePrereleases }),
  updateMode: () => invoke('update_mode'),
  flatpakUpdateState: flatpakUpdateSnapshot,
  onFlatpakUpdate,
  checkFlatpakUpdate: () => invoke<FlatpakUpdateSnapshot>('flatpak_update_check'),
  installFlatpakUpdate: () => invoke('flatpak_update_install'),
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
