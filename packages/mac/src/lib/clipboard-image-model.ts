import type { KeyPlatform } from './shortcuts-model.js';

/** The rules of an image pasted in the Linux app (clipboard-image.ts), on plain values. */

/** Whether a paste may be an image the page can't see. Words win: copied cells carry a picture of themselves too. */
export const mayHideImage = (o: { readonly platform: KeyPlatform; readonly inApp: boolean; readonly text: string; readonly files: number }): boolean =>
  o.platform === 'linux' && o.inApp && !o.files && !o.text;

/** An image file's type by its first bytes; undefined when it is none the message box takes. */
export function imageTypeOf(bytes: Uint8Array): string | undefined {
  const head = String.fromCharCode(...bytes.subarray(0, 12));
  if (head.startsWith('\x89PNG')) return 'image/png';
  if (head.startsWith('\xff\xd8\xff')) return 'image/jpeg';
  if (head.startsWith('GIF8')) return 'image/gif';
  if (head.startsWith('RIFF') && head.slice(8) === 'WEBP') return 'image/webp';
  return undefined;
}
