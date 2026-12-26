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

/**
 * The pending update kind. The shell and this web UI ship together, so there is no
 * fallback to the older boolean `update_ready`: it could not tell a release link from
 * an installer, and guessing `install` from it would resurrect exactly that confusion.
 * Callers treat a rejection (a shell without the command) as "unknown, keep state".
 */
async function pendingUpdateKind(): Promise<UpdatePendingKind> {
  return invoke<UpdatePendingKind>('update_pending');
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
    const reportWaiting = () =>
      pendingUpdateKind()
        .then((kind) => kind !== 'none' && listener(kind))
        .catch(() => {});
    const stop = onDesktopEvent<UpdatePendingKind>('update-downloaded', (kind) => {
      // Shells before the payload sent none; ask instead of assuming a kind
      if (kind === 'install' || kind === 'download') listener(kind);
      else reportWaiting();
    });
    reportWaiting();
    return stop;
  },
  updatePending: pendingUpdateKind,
  onUpdateProgress: (listener) =>
    onDesktopEvent<{ downloaded: number; total: number | null; percent: number | null }>(
      'update-progress',
      listener
    ),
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
