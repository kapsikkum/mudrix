import { downloadBlob } from '@/util/dom';

/**
 * Saves `blob` as `filename`. Where the desktop shell offers `window.desktopAPI.saveDownload`
 * (webview `<a download>` links do nothing there) the bytes go to the Downloads folder and it
 * resolves with the saved path; a browser starts a normal download and it resolves `null`.
 */
export async function saveBlob(blob: Blob, filename: string): Promise<string | null> {
  const saveDownload = window.desktopAPI?.saveDownload;
  if (saveDownload) return saveDownload(new Uint8Array(await blob.arrayBuffer()), filename);
  downloadBlob(blob, filename);
  return null;
}
