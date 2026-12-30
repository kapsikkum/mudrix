/**
 * Saves `blob` as `filename`. Where the desktop shell offers `window.desktopAPI.saveDownload`
 * (webview `<a download>` links do nothing there) the bytes go to the Downloads folder and it
 * resolves with the saved path; a browser starts a normal download and it resolves `null`.
 */
export async function saveBlob(blob: Blob, filename: string): Promise<string | null> {
  const saveDownload = window.desktopAPI?.saveDownload;
  if (saveDownload) return saveDownload(new Uint8Array(await blob.arrayBuffer()), filename);
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  // Some browsers only read the blob after the click has returned.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return null;
}
