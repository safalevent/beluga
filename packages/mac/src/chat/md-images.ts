import { baseName, fileUrlToPath, isAbsolutePath } from '../../../../src/shared/os-path.js';
import { parseAttachmentHref } from '../../../../src/shared/attachment-links.js';

/**
 * Images in a chat message's Markdown (`![alt](src)`), as plain data: a file on this Mac named
 * by its path (how Claude shows a screenshot it took), a web image, or something there's no way
 * to show. No DOM here, so it's tested on its own.
 */

export type ImageSource =
  | { readonly kind: 'local'; readonly path: string }
  | { readonly kind: 'video'; readonly path: string }
  | { readonly kind: 'remote'; readonly url: string }
  /** A copy someone's computer serves to the room (an agent's picture, see core/answer-images.ts). */
  | { readonly kind: 'attachment'; readonly href: string; readonly owner: string; readonly file: string }
  | { readonly kind: 'other' };

const IMAGE = /\.(png|jpe?g|gif|webp|svg)$/i;
/** What the app plays (room-files.ts DOC_IMAGE_TYPES). */
const VIDEO = /\.(mp4|m4v|mov|webm)$/i;

const decode = (s: string): string => {
  try {
    return decodeURI(s);
  } catch {
    return s;
  }
};

/** What an image's `src` points at. */
export function imageSource(src: string): ImageSource {
  const raw = src.trim();
  if (/^https:\/\//i.test(raw)) return { kind: 'remote', url: raw };
  const shared = parseAttachmentHref(raw);
  if (shared) return { kind: 'attachment', href: raw, ...shared };
  const path = fileUrlToPath(raw) ?? decode(raw);
  if (!isAbsolutePath(path)) return { kind: 'other' };
  return IMAGE.test(path) ? { kind: 'local', path } : VIDEO.test(path) ? { kind: 'video', path } : { kind: 'other' };
}

/** A local image as the thumbnails and the lightbox take it (a `ChatImage`, see images.ts). */
export interface LocalImage {
  readonly href: string;
  readonly owner: string;
  readonly file: string;
  readonly label: string;
  readonly local: string;
}

const fileName = (path: string): string => baseName(path) || path;

/** One local image as the lightbox and thumbnails know it. */
export const localImage = (path: string, alt: string): LocalImage => ({ href: `local:${path}`, owner: '', file: fileName(path), label: alt.trim() || fileName(path), local: path });

/** A picture another computer serves, as the lightbox and thumbnails know it. */
export interface SharedImage {
  readonly href: string;
  readonly owner: string;
  readonly file: string;
  readonly label: string;
  /** Never a file on this Mac (read through its owner's share). */
  readonly local?: undefined;
}

/** One served picture as the lightbox and thumbnails know it. */
export const sharedImage = (src: { href: string; owner: string; file: string }, alt: string): SharedImage => ({ href: src.href, owner: src.owner, file: src.file, label: alt.trim() || src.file });

/** `![alt](<src> "title")` or `![alt](src "title")`. */
const MD_IMAGE = /!\[([^\]]*)\]\(\s*(?:<([^>\n]+)>|([^\s)]+))(?:\s+"[^"]*")?\s*\)/g;

/** An image's or a link's target, up to its closing: `](<target>` or `](target`. */
const MD_TARGET = /(\]\(\s*)(<[^>\n]+>|[^\s)]+)/g;
/** A target that is a Windows path: from a drive ("C:\") or a network share ("\\server"). */
const WINDOWS_TARGET = /^<?(?:[A-Za-z]:[\\/]|\\\\)/;
const INLINE_CODE = /(`+)(?:[^`\n]*?[^`\n]|[^`\n])\1(?!`)/g;

const keepInLine = (part: string): string =>
  part.replace(MD_TARGET, (whole, open: string, target: string) => (WINDOWS_TARGET.test(target) && target.includes('\\') ? `${open}${target.replace(/\\/g, '\\\\')}` : whole));

/**
 * Markdown whose image and link targets that are Windows paths read as written. Markdown takes "\"
 * before punctuation as an escape, so `![shot](C:\app\.beluga\scratch\a.png)` would name
 * "C:\app.beluga\scratch\a.png", a file that isn't there: each "\" of such a target is doubled, which
 * Markdown reads back as one. Code (fenced or inline) and every other target stay as they are.
 */
export function keepWindowsPaths(text: string): string {
  if (!text.includes('](') || !text.includes('\\')) return text;
  let fence: string | undefined;
  return text
    .split('\n')
    .map((line) => {
      const open = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
      if (open && (!fence || open.startsWith(fence))) {
        fence = fence ? undefined : open;
        return line;
      }
      if (fence || !line.includes('\\')) return line;
      let out = '';
      let last = 0;
      for (const m of line.matchAll(INLINE_CODE)) {
        out += keepInLine(line.slice(last, m.index)) + m[0];
        last = m.index + m[0].length;
      }
      return out + keepInLine(line.slice(last));
    })
    .join('\n');
}

/** Code (fenced or inline) says how to write an image; it doesn't show one. */
const withoutCode = (text: string): string => text.replace(/```[\s\S]*?(```|$)/g, '').replace(/`[^`\n]*`/g, '');

/**
 * The pictures a message shows, in order, once each: the lightbox steps through them. Files on this
 * Mac only with `local` (your own and your agent's messages); served copies always.
 */
export function messageImages(text: string, local = true): Array<LocalImage | SharedImage> {
  const seen = new Set<string>();
  const out: Array<LocalImage | SharedImage> = [];
  for (const m of withoutCode(text).matchAll(MD_IMAGE)) {
    const src = imageSource(m[2] ?? m[3] ?? '');
    if (src.kind === 'local' && local && !seen.has(src.path)) {
      seen.add(src.path);
      out.push(localImage(src.path, m[1] ?? ''));
    } else if (src.kind === 'attachment' && !seen.has(src.href)) {
      seen.add(src.href);
      out.push(sharedImage(src, m[1] ?? ''));
    }
  }
  return out;
}
