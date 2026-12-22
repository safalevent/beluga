import { decodeImage, detectFormat } from '../image/decode.js';
import { encodeImage } from '../image/shrink.js';
import { type AnswerPicture, MAX_PICTURES, MAX_PICTURES_CHARS, MAX_PICTURE_BYTES } from '../shared/computer-ask.js';

/**
 * The pictures of a tool's answer as they go to a factory (BLG-1718): only kinds a model reads, judged
 * by their bytes, a big one made smaller, a few of them per answer. Pure but for the work of it.
 */

/** Past this it isn't even read. */
const MAX_READ_CHARS = 28 * 1024 * 1024;
/** Longest side and JPEG quality to try, the best first. Models scale pictures to about 1568 themselves. */
const SMALLER = [[1568, 80], [1200, 60]] as const;

/** What a picture is by its first bytes, never by what its server called it. */
function mimeOf(bytes: Buffer): AnswerPicture['mime'] | undefined {
  if (bytes.subarray(0, 4).toString('latin1') === 'RIFF' && bytes.subarray(8, 12).toString('latin1') === 'WEBP') return 'image/webp';
  const format = detectFormat(bytes);
  return format && format !== 'svg' ? `image/${format}` : undefined;
}

function smaller(bytes: Buffer): Buffer | undefined {
  for (const [side, quality] of SMALLER) {
    try {
      const made = encodeImage(decodeImage(bytes, '', side), 'jpeg', quality);
      if (made.length <= MAX_PICTURE_BYTES) return made;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/** The picture ready to send after those in `before`, or why it stays (for the text in its place). */
export function pictureToSend(data: string, before: readonly AnswerPicture[]): AnswerPicture | string {
  if (before.length >= MAX_PICTURES) return `at most ${MAX_PICTURES} are sent`;
  if (data.length > MAX_READ_CHARS) return 'too big';
  const bytes = Buffer.from(data, 'base64');
  const mime = mimeOf(bytes);
  if (!mime) return 'not a PNG, JPEG, GIF or WebP';
  const fits = bytes.length <= MAX_PICTURE_BYTES;
  const kept = fits ? bytes : smaller(bytes);
  if (!kept) return 'too big';
  const picture: AnswerPicture = { mime: fits ? mime : 'image/jpeg', data: kept.toString('base64') };
  return [...before, picture].reduce((sum, p) => sum + p.data.length, 0) > MAX_PICTURES_CHARS ? 'too big with the others' : picture;
}
