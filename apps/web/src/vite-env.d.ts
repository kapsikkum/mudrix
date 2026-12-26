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

/** The shell's authoritative update state: pending kind, in-flight activity, last progress */
interface UpdateStateSnapshot {
  pending: UpdatePendingKind;
  activity: UpdateActivityKind | null;
  progress: { downloaded: number; total: number | null; percent: number | null } | null;
}

/** Joint update subscription: every channel plus the initial full-state replay */
interface UpdateStateListener {
  /** Full authoritative snapshot, delivered once all channels are live (unless raced) */
  snapshot: (snapshot: UpdateStateSnapshot) => void;
  /** The pending kind changed: landed, taken for an install (`none`), or restored */
  pending: (kind: UpdatePendingKind) => void;
  /** The shell's in-flight phase changed, or null when idle */
  activity: (activity: UpdateActivityKind | null) => void;
  /** How far the update download has come; `percent` is absent while its size is unknown */
  progress: (progress: {
    downloaded: number;
    total: number | null;
    percent: number | null;
  }) => void;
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
   * Joint subscription to pending kind, activity and progress. All channels are started
   * together; once every registration is live, one full snapshot (pending + activity +
   * progress) is delivered — unless an event already raced ahead of it or the caller
   * unsubscribed, in which case the events win and nothing fires after unsubscribe.
   * Every payload is explicit and validated; anything else is ignored, never guessed.
   */
  onUpdateState?: (listener: UpdateStateListener) => () => void;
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
  /** Restarts the desktop shell, for when the webview is stuck. */
  restartApp?: () => void;
  /** Saves bytes into the Downloads folder and resolves with the saved path; needs a native command. */
  saveDownload?: (bytes: Uint8Array, filename: string) => Promise<string>;
  /** Opens the file manager at a saved file, with the file selected. */
  revealFile?: (path: string) => Promise<void>;
  /**
   * Saves several files from one action into a folder the shell asks for once, resolving with
   * their paths; null when the folder dialog was cancelled.
   */
  saveFiles?: (files: { filename: string; data: string }[]) => Promise<string[] | null>;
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

interface Window {
  desktopAPI?: DesktopAPI;
}
