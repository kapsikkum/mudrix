/**
 * Files dragged in from the desktop (Explorer, Finder, a file manager).
 *
 * Tauri replaces the webview's drop target with its own, which turns off `AllowExternalDrop` and
 * with it the `dragenter`/`dragover`/`drop` events a drop zone needs, so windows call
 * `disable_drag_drop_handler()` to give the page those events back. The one exception is the main
 * window on Linux (CEF): it keeps Tauri's handler (the CEF bridge script does not block the DOM
 * events), the CEF runtime reports the dropped files' native paths, and the shell reads them
 * back through `readFilePaths` — the shell, not the page, decides which paths may be read, and
 * folders are filtered out there. The timeline listens to both: the native paths win when they
 * arrive, the DOM files cover backends whose runtime reports no native drop.
 */

const FILES = 'Files';

/** Whether a drag carries files, as opposed to text, a link, or a row dragged inside the app. */
export function hasDraggedFiles(dataTransfer: DataTransfer | null): boolean {
  if (!dataTransfer) return false;
  const { types, items } = dataTransfer;
  for (let i = 0; i < (types?.length ?? 0); i++) {
    if (types[i] === FILES) return true;
  }
  // Some webviews fill `items` but not `types` while the drag is over the window.
  return Array.from(items ?? []).some((item) => item.kind === 'file');
}

/**
 * The files a drop carries, in the shape the picker hands the composer. Folders are left out: the
 * picker cannot choose one either, and attaching it would send an empty file.
 */
export function droppedFiles(dataTransfer: DataTransfer | null): File[] {
  if (!dataTransfer) return [];
  const fileItems = Array.from(dataTransfer.items ?? []).filter((item) => item.kind === 'file');
  // `files` first: on Linux (WebKitGTK) an external drag lists file items whose
  // `getAsFile()` is null at drop time, so trusting `items` alone attaches nothing.
  // The listed files still go through the folder filter: a folder-only drop lists a
  // `File` for the folder, and dropping it would attach an empty file. File items and
  // listed files line up by position, so a directory entry drops its listed file.
  const listed = Array.from(dataTransfer.files ?? []);
  if (listed.length > 0) {
    return listed.filter((_, i) => !fileItems[i]?.webkitGetAsEntry?.()?.isDirectory);
  }
  const items = fileItems;
  // Webviews without files still carry the items themselves.
  if (items.length === 0) return [];
  const files: File[] = [];
  for (const item of items) {
    if (item.webkitGetAsEntry?.()?.isDirectory) continue;
    const file = item.getAsFile();
    if (file) files.push(file);
  }
  return files;
}

export type DomDropDecision = 'emit' | 'hold' | 'ignore';

/**
 * One attachment per drop gesture, whichever source reports it. On the Linux desktop
 * shell the same drop arrives twice: the DOM `drop` event (Chromium hands the page the
 * files) and Tauri's native drag-drop event (the shell reads the files back by path,
 * folders filtered out). Emitting both attaches every file twice.
 *
 * The native source proves itself per drag: its `enter` precedes the drop, so once an
 * enter is seen the DOM files are held — not emitted — until the native drop settles.
 * A native result with files replaces the held DOM files; a native empty result
 * (folder-only, filtered by the shell) discards them; a native failure falls back to
 * the held files. A drag the native source never announces (browser, Windows/macOS,
 * an unpatched Wayland runtime) is DOM-only and emits immediately. A source that
 * reports after the other already emitted the same gesture is ignored.
 */
export interface DropDeduplicator {
  /** Decides a DOM drop: emit it now, hold it for the native drop, or drop a duplicate. */
  domDrop: (files: File[], now?: number) => DomDropDecision;
  nativeEnter: () => void;
  nativeLeave: () => void;
  nativeDrop: () => void;
  /** The native read settled with `files`: what to emit instead, or null for nothing. */
  nativeResolved: (files: File[], now?: number) => File[] | null;
  /** The native read failed: the held DOM files to fall back to, or null for nothing. */
  nativeFailed: (now?: number) => File[] | null;
  reset: () => void;
}

export function createDropDeduplicator(options?: { duplicateWindowMs?: number }): DropDeduplicator {
  const windowMs = options?.duplicateWindowMs ?? 2000;
  let nativeDrag = false;
  let nativePending = false;
  let held: File[] | null = null;
  let lastEmittedAt: number | null = null;

  const recentlyEmitted = (now: number) =>
    lastEmittedAt !== null && now - lastEmittedAt <= windowMs;

  return {
    domDrop: (files, now = Date.now()) => {
      if (files.length === 0) return 'ignore';
      if (nativePending || nativeDrag) {
        held = files;
        return 'hold';
      }
      if (recentlyEmitted(now)) return 'ignore';
      lastEmittedAt = now;
      return 'emit';
    },
    nativeEnter: () => {
      nativeDrag = true;
      nativePending = false;
      held = null;
      lastEmittedAt = null;
    },
    nativeLeave: () => {
      if (nativePending) return;
      nativeDrag = false;
      held = null;
    },
    nativeDrop: () => {
      nativeDrag = false;
      nativePending = true;
    },
    nativeResolved: (files, now = Date.now()) => {
      nativePending = false;
      nativeDrag = false;
      held = null;
      if (files.length === 0 || recentlyEmitted(now)) return null;
      lastEmittedAt = now;
      return files;
    },
    nativeFailed: (now = Date.now()) => {
      nativePending = false;
      nativeDrag = false;
      const fallback = held;
      held = null;
      if (!fallback || fallback.length === 0 || recentlyEmitted(now)) return null;
      lastEmittedAt = now;
      return fallback;
    },
    reset: () => {
      nativeDrag = false;
      nativePending = false;
      held = null;
      lastEmittedAt = null;
    },
  };
}

/**
 * A file dropped where nothing takes it would make the webview follow the file and leave the app
 * (the document counts as a drop target of its own). Refusing those drops keeps the message area
 * the only place a file is attached from, and a miss does nothing at all. Call once, before the
 * app renders.
 */
export function installFileDropGuard(): void {
  window.addEventListener('dragover', (event) => {
    if (hasDraggedFiles(event.dataTransfer)) event.preventDefault();
  });
  window.addEventListener('drop', (event) => {
    if (hasDraggedFiles(event.dataTransfer)) event.preventDefault();
  });
}
