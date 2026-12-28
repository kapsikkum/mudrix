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
  // `files` first: on Linux (WebKitGTK) an external drag lists file items whose
  // `getAsFile()` is null at drop time, so trusting `items` alone attaches nothing.
  const listed = Array.from(dataTransfer.files ?? []);
  if (listed.length > 0) return listed;
  const items = Array.from(dataTransfer.items ?? []).filter((item) => item.kind === 'file');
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
