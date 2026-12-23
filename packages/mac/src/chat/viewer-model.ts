import type { Decoded } from '../components/use-decoded.js';
import { unavailableText } from './images.js';

/** What the full-size viewer has of a picture so far. */
export interface Viewed {
  /** The thumbnail its message shows, when that's loaded. */
  readonly preview: string | undefined;
  /** The original, once it's read and decoded (0 × 0: this window can't draw it). */
  readonly decoded: Decoded | undefined;
  /** The original's bytes are the preview's. */
  readonly same: boolean;
  /** Why the original couldn't be read. */
  readonly error: string | undefined;
  readonly file: string | undefined;
}

/**
 * Which picture the viewer draws (BLG-1775): the preview until the original is decoded, then the
 * original. The preview stays when the original can't be read or drawn (`failed` says why), and when
 * it is the original already (nothing to swap: a GIF would start again).
 */
export function pictureShown({ preview, decoded, same, error, file }: Viewed): { readonly url: string | undefined; readonly original: Decoded | undefined; readonly failed: { readonly text: string; readonly detail: string } | undefined } {
  const broken = Boolean(decoded && !decoded.w && preview && !same);
  const original = broken ? undefined : decoded;
  const failed = error !== undefined ? unavailableText(error, file) : broken ? unavailableText('This picture can’t be drawn') : undefined;
  return { url: original && !same ? original.url : (preview ?? original?.url), original, failed };
}
