/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly APP_VERSION: string;
  readonly APP_HOME_URL: string;
  readonly DESKTOP: boolean;
  readonly VITE_GIPHY_API_KEY?: string;
  readonly VITE_KLIPY_API_KEY?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

/** What the desktop shell is holding for an update: nothing, a release link, or a downloaded installer */
type UpdatePendingKind = 'none' | 'download' | 'install';

/** What the desktop shell is doing right now, independent of any download percent */
type UpdateActivityKind = 'checking' | 'downloading' | 'installing';

/**
 * The shell's one authoritative update state, same shape as the `update-state` event
 * payload and the `updateState` result. `revision` increases with every transition;
 * consumers apply strictly newer revisions only.
 */
interface UpdateStateSnapshot {
  revision: number;
  pending: UpdatePendingKind;
  activity: UpdateActivityKind | null;
  progress: { downloaded: number; total: number | null; percent: number | null } | null;
}

interface DesktopSource {
  id: string;
  name: string;
  display_id: string;
  thumbnail: { dataUrl: string };
  appIcon: string | null;
}

/** Settings the desktop shell keeps itself, because it needs them before the web app has loaded */
interface DesktopSettings {
  /** Closing the window hides it to the tray instead of quitting */
  keepRunningInBackground: boolean;
  launchAtLogin: boolean;
  /** When started at login, stay in the tray */
  startMinimized: boolean;
  /** The tray's "Mute notifications" */
  notificationsMuted: boolean;
  /** The style of the window buttons; automatic is the platform's own, `system` keeps the window frame */
  windowControls: 'auto' | 'system' | 'windows' | 'kde' | 'mac';
  /** Keeps the app's windows out of screenshots, recordings and screen shares (Windows only) */
  blockScreenCapture: boolean;
  /** Check the `-next` pre-release updater feed too; the shell's background poll reads this */
  includePrereleases: boolean;
  /** What the person lets the app use */
  permissions: DesktopPermissions;
}

type DesktopPermission = 'microphone' | 'camera' | 'location';
type DesktopPermissions = Record<DesktopPermission, 'ask' | 'allow' | 'block'>;

type DesktopSettingsPatch = Partial<Omit<DesktopSettings, 'permissions'>> & {
  permissions?: Partial<DesktopPermissions>;
};

interface DesktopAPI {
  showNotification?: (payload: {
    title: string;
    body: string;
    icon?: string;
    /** The sender's avatar as PNG bytes; Windows and Linux show it in place of the app icon */
    avatar?: Uint8Array;
    silent?: boolean;
    roomUrl?: string;
    /** Groups the notification so `closeNotifications` can take it down */
    tag?: string;
  }) => Promise<boolean>;
  /** Withdraws the notifications shown with `tag`, where the platform allows it */
  closeNotifications?: (tag: string) => Promise<void>;
  onOpenRoom?: (cb: (url: string) => void) => () => void;
  /** Flashes the taskbar entry or bounces the dock icon until the window is focused or `false` */
  requestAttention?: (on: boolean) => void;
  getPendingRoom?: () => Promise<string | null>;
  getAppVersion?: () => Promise<string>;
  setGlobalKey?: (
    id: string,
    code: string | null
  ) => Promise<'active' | 'taken' | 'no-permission' | 'unsupported'>;
  onGlobalKey?: (cb: (id: string, down: boolean) => void) => () => void;
  systemShortcuts?: (codes: Record<string, string>) => Promise<SystemShortcuts | null>;
  onSystemShortcuts?: (cb: (shortcuts: SystemShortcuts) => void) => () => void;
  /** Keeps the display on natively, as the webview's Wake Lock API isn't everywhere */
  setKeepAwake?: (on: boolean) => Promise<void>;
  /** `seesInput` is false when the system only reports the lock screen */
  watchSystemIdle?: (afterMs: number) => Promise<{ seesInput: boolean; away: boolean }>;
  onSystemAway?: (cb: (away: boolean) => void) => () => void;
  getPushToTalkPermission?: () => Promise<boolean>;
  requestPushToTalkPermission?: () => Promise<boolean>;
  getDesktopSources?: (options: {
    types: string[];
    thumbnailSize?: { width: number; height: number };
  }) => Promise<DesktopSource[]>;
  onOpenDesktopPicker?: (cb: () => void) => () => void;
  selectDesktopSource?: (source: Record<string, unknown> | null) => void;
  /** Whether the in-app picker offers sharing system audio */
  screenShareAudioSupported?: () => Promise<boolean>;
  /** Native capture with the in-app picker; undefined when this platform has none */
  startScreenShare?: (
    settings: import('./call/screenShareQuality').ScreenShareSettings
  ) => Promise<import('./bridge/screenCapture').NativeScreenShare | null | undefined>;
  /** Opens the system settings that allow recording the screen (macOS) */
  openScreenCaptureSettings?: () => Promise<void>;
  /**
   * The single `update-state` subscription: every shell transition arrives as one full
   * revisioned snapshot. The bridge registers the listener first, then fetches one
   * snapshot through the same callback (the hook's revision guard orders fetch vs
   * events — whichever is newer wins, the older is dropped whole). Nothing fires
   * after unsubscribe; malformed payloads are ignored, never guessed at.
   */
  onUpdateState?: (cb: (snapshot: UpdateStateSnapshot) => void) => () => void;
  /**
   * Pending kind plus in-flight activity right now. The authoritative reconciliation
   * after a check outcome, an event, or an install attempt settles — those race.
   */
  updateState?: () => Promise<UpdateStateSnapshot>;
  /** Installs the downloaded update and restarts, or opens the release link where the
   *  update cannot install. Rejects when that fails; the shell keeps the update for a retry. */
  installUpdate?: () => Promise<void>;
  /** Asks the update feed now (stable, or with pre-releases the `next` channel) */
  checkForUpdate?: (
    includePrereleases: boolean
  ) => Promise<
    { status: 'upToDate' | 'ready' | 'busy' } | { status: 'available'; version: string }
  >;
  /** How this build receives updates; a Flatpak build is updated by its repository. */
  updateMode?: () => Promise<'flatpak' | 'selfManaged' | 'manual'>;
  /**
   * The single `flatpak-update` subscription, mirroring `onUpdateState`: the bridge
   * registers the listener first, then replays one snapshot through the same callback,
   * and every transition arrives as a full revisioned snapshot. The consumer's revision
   * guard orders fetch vs events on (re)mount; nothing fires after unsubscribe, and
   * malformed payloads are ignored, never guessed at.
   */
  onFlatpakUpdate?: (cb: (snapshot: FlatpakUpdateSnapshot) => void) => () => void;
  /**
   * Where the Flatpak build's own update stands right now, revision included. The
   * authoritative reconciliation after an install attempt settles — shell answer and
   * events race, and both are this same snapshot.
   */
  flatpakUpdateState?: () => Promise<FlatpakUpdateSnapshot>;
  /**
   * Asks the Flatpak repository now, instead of waiting for the portal's own schedule, and
   * resolves with the state that leaves. Rejects when the repository can't be read.
   */
  checkFlatpakUpdate?: () => Promise<FlatpakUpdateSnapshot>;
  /**
   * Begins installing the waiting Flatpak update through the portal, atomically in the
   * shell (a second click is refused). Rejects when nothing may install or another
   * install already runs; the running app stays on the old version until it is quit.
   */
  installFlatpakUpdate?: () => Promise<void>;
  /** Restarts the desktop shell, for when the webview is stuck. */
  restartApp?: () => void;
  /** Saves bytes into the Downloads folder and resolves with the saved path; needs a native command. */
  saveDownload?: (bytes: Uint8Array, filename: string) => Promise<string>;
  /**
   * Downloads a message's file straight into the Downloads folder, without passing it through the
   * page, and resolves with the saved path. `cancelMediaDownload` with `token` stops it.
   */
  saveMedia?: (
    client: { ready: Promise<number> },
    source: unknown,
    filename: string,
    size: number | null,
    token: string,
    onProgress: (progress: { received: number; total: number | null }) => void
  ) => Promise<string>;
  /** Opens the file manager at a saved file, with the file selected. */
  revealFile?: (path: string) => Promise<void>;
  /** The native save dialog for a room key export: the chosen path, or null when cancelled */
  pickKeyFileToSave?: (defaultName: string) => Promise<string | null>;
  /** The native open dialog for a room key file: the chosen path, or null when cancelled */
  pickKeyFileToOpen?: () => Promise<string | null>;
  getSettings?: () => Promise<DesktopSettings>;
  setSettings?: (patch: DesktopSettingsPatch) => Promise<DesktopSettings>;
  /** What the system itself keeps from the app, whatever was chosen in it */
  systemPermissionBlocks?: () => Promise<Record<DesktopPermission, boolean>>;
  /** Opens the page of the system's settings where it is allowed */
  openSystemPermission?: (device: DesktopPermission) => Promise<void>;
  /** Called when the shell changes a setting itself (the tray's mute switch); returns a stopper */
  onSettingsChange?: (cb: (settings: DesktopSettings) => void) => () => void;
  /** Tray icon and tooltip, taskbar overlay and dock badge: unread messages and rooms with a mention */
  setUnreadCount?: (total: number, highlight: number) => void;
  /** The tray menu and tooltip in the app's language, with `{name}` and `{count}` left for the shell */
  setTrayLabels?: (labels: {
    open: string;
    mute: string;
    quit: string;
    unread: string;
    mentions: string;
  }) => void;
  /** Shows the app's log file in the file manager */
  openLogFolder?: () => Promise<void>;
  /** Writes a web console warning or error into the app's log file */
  writeLog?: (error: boolean, line: string) => Promise<void>;
  /** The window and tray icon follow the theme; null restores the bundled icons */
  setAppIcon?: (logoUrl: string | null) => Promise<void>;
  getPlatform?: () => string;
  /** Pasted or copied files, read natively on Linux where WebKitGTK hides them */
  readClipboardFiles?: () => Promise<File[]>;
  /** Files dragged in from the desktop, read natively on Linux where the page gets no File */
  readFilePaths?: (paths: string[]) => Promise<File[]>;
  setTitleBarTheme?: (background: string, foreground: string) => void;
  onFullscreenChange?: (cb: (fullscreen: boolean) => void) => () => void;
  /** Closes the call's window of its own, if the shell has one open */
  hideCallPopout?: () => void;
  /** The call's window is gone, however it went; returns a stopper */
  onCallPopoutClosed?: (cb: () => void) => () => void;
}

/** Triggers the desktop's global shortcuts portal bound, by keybind id */
type SystemShortcuts = Record<string, string>;

type FlatpakUpdateState =
  | { status: 'unavailable' | 'upToDate' | 'available' | 'installed' }
  | { status: 'installing'; percent: number | null }
  | { status: 'failed'; message: string; retryable: boolean };

/**
 * The shell's one authoritative Flatpak update state: a monotonically increasing
 * revision (bumped shell-side together with the fields) and the state at that revision,
 * identical as the `flatpak_update_state` answer and as every `flatpak-update` event.
 */
interface FlatpakUpdateSnapshot {
  revision: number;
  update: FlatpakUpdateState;
}

interface Window {
  desktopAPI?: DesktopAPI;
  /** Set by the shell's initialization script on native Wayland only. */
  __MUDRIX_WAYLAND__?: boolean;
  /**
   * The frame the native Wayland window was created with (same init script):
   * `custom` only for a frameless-capable build started on a custom style,
   * otherwise `system`. Absent on older shells (read as `system`).
   */
  __MUDRIX_WAYLAND_FRAME__?: 'system' | 'custom';
}
