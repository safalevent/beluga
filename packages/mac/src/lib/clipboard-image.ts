import { inApp } from './boot.js';
import { imageTypeOf, mayHideImage } from './clipboard-image-model.js';
import { keyPlatform } from './shortcuts-model.js';

/**
 * Paste an image in the Linux app. Its web view (WebKitGTK) fires the paste event with nothing in
 * it when an image was copied: no items, no types. So on an empty paste the app is asked for the
 * image (src-tauri/src/clipboard_read.rs). A Mac, Windows and a browser give the page the image itself.
 */

/**
 * The image behind an empty paste. Undefined at once when the paste isn't one (the caller goes on
 * as before); else a promise of the image, or of undefined when the clipboard has none.
 */
export function hiddenImage(e: { readonly clipboardData: DataTransfer; preventDefault(): void }): Promise<File | undefined> | undefined {
  const data = e.clipboardData;
  const files = [...data.items].filter((i) => i.kind === 'file').length;
  if (!mayHideImage({ platform: keyPlatform(), inApp: inApp(), text: data.getData('text/plain'), files })) return undefined;
  // Nothing for the web view to paste: it needn't read the clipboard again while the image is on its way.
  if (!data.types.length) e.preventDefault();
  return readImage();
}

async function readImage(): Promise<File | undefined> {
  const { invoke } = await import('@tauri-apps/api/core');
  const bytes = new Uint8Array(await invoke<ArrayBuffer>('read_clipboard_image'));
  const type = imageTypeOf(bytes);
  return type ? new File([bytes], `image.${type.slice('image/'.length)}`, { type }) : undefined;
}
