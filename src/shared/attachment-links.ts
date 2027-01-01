import { splitStarters } from './starters.js';
import { ATTACHMENT_SCHEME_PATTERN, attachmentRest } from '../core/attachment-share.js';

/**
 * Images linked in a chat message ("[📎 image 1 (png, 120K)](beluga-attachment:<owner>/<file>)"),
 * for screens that show the pictures themselves. Browser-safe.
 */

export interface LinkedImage {
  readonly href: string;
  /** Who has the file (a peer id). */
  readonly owner: string;
  readonly file: string;
  /** "image 1". */
  readonly label: string;
  /** "png, 120K", when the link says. */
  readonly detail?: string;
}

const LINK = new RegExp(`\\[([^\\]\\n]*)\\]\\((${ATTACHMENT_SCHEME_PATTERN}[^)\\s/]+/[^)\\s/]+)\\)`, 'g');

/** An image link's target as owner and file (undefined for anything else). */
export function parseAttachmentHref(href: string): { owner: string; file: string } | undefined {
  const rest = attachmentRest(href);
  if (rest === undefined) return undefined;
  const at = rest.indexOf('/');
  const owner = rest.slice(0, at);
  const file = rest.slice(at + 1);
  return at > 0 && file && !file.includes('/') ? { owner, file } : undefined;
}

function imageOf(text: string, href: string): LinkedImage | undefined {
  const target = parseAttachmentHref(href);
  if (!target) return undefined;
  const m = /image (\d+)(?: \(([^)]*)\))?/.exec(text);
  return { href, ...target, label: m ? `image ${m[1]}` : 'image', ...(m?.[2] ? { detail: m[2] } : {}) };
}

/**
 * The images a message links to (in order, once each) and its text to show with them: the links
 * that close the message go (the images the box sent without a place in the words: the pictures
 * show below the text), and so do all of them when the message is only images. Every other one
 * stays where it was written, as a short "image N" link (a chip), so the words still read, the
 * first word included: "[image 1] we have this problem" keeps its image 1.
 */
export function splitImages(text: string): { text: string; images: LinkedImage[] } {
  const found = [...text.matchAll(LINK)].flatMap((m) => {
    // "![alt](beluga-attachment:…)" is a picture in the words (an agent's, see answer-images.ts): it stays there.
    if (text[m.index - 1] === '!') return [];
    const image = imageOf(m[1] ?? '', m[2] ?? '');
    return image ? [{ start: m.index, end: m.index + m[0].length, image }] : [];
  });
  if (!found.length) return { text, images: [] };
  const blank = (s: string): boolean => !s.trim();
  // How many links close the message (with only spaces between them).
  let trail = 0;
  while (trail < found.length && blank(text.slice(found[found.length - 1 - trail]!.end, trail ? found[found.length - trail]!.start : text.length))) trail++;
  let out = '';
  let at = 0;
  found.forEach((f, i) => {
    out += text.slice(at, f.start);
    if (i < found.length - trail) out += `[${f.image.label}](${f.image.href})`;
    at = f.end;
  });
  out += text.slice(at);
  const all = found.map((f) => f.image);
  return { text: out.trim(), images: all.filter((img, i) => all.findIndex((x) => x.href === img.href) === i) };
}

/** Where each image link sits in a message (for turning them back into "[image N]" in the box). */
export function imageLinksIn(text: string): Array<LinkedImage & { readonly start: number; readonly end: number }> {
  return [...text.matchAll(LINK)].flatMap((m) => {
    const image = imageOf(m[1] ?? '', m[2] ?? '');
    return image ? [{ ...image, start: m.index, end: m.index + m[0].length }] : [];
  });
}

/** A message with each image link as its words ("📎 image 1"), for a one-line preview of it. */
export const imageLinksAsWords = (text: string): string => {
  let out = '';
  let at = 0;
  for (const link of imageLinksIn(text)) {
    out += `${text.slice(at, link.start)}📎 ${link.label}`;
    at = link.end;
  }
  return out + text.slice(at);
};

/** A message without its image links, on one line: the words a title or a name is made from. */
export const withoutImageLinks = (text: string): string => {
  let out = '';
  let at = 0;
  for (const link of imageLinksIn(text)) {
    out += `${text.slice(at, link.start)} `;
    at = link.end;
  }
  return (out + text.slice(at)).replace(/\s+/g, ' ').trim();
};

/** How long a chat's title made from its first message is. */
export const CHAT_TITLE_MAX = 40;
/** A chat's title when its first message is only images. */
export const IMAGE_CHAT_TITLE = 'Image';

/**
 * A chat's title from its first message (#687): its words, without the image links in it, cut
 * to 40 characters; "Image" when it is only images; else the fallback.
 */
export function chatTitleFrom(message: string, fallback = ''): string {
  // Your own words: not the starter prompts that go with them.
  const words = withoutImageLinks(splitStarters(message).words).slice(0, CHAT_TITLE_MAX).trim();
  if (words) return words;
  return imageLinksIn(message).length ? IMAGE_CHAT_TITLE : fallback;
}

/** An image link cut off at the end of a title ("[📎 image 1 (png, 50K)](klaud-attachment"). */
const CUT_LINK = /\[📎[^\]]*(?:\](?:\([^)]*)?)?$/u;

/**
 * A title saved before #687 was fixed, made right: the image links in it (whole, or cut off at
 * its end) go, and "Image" stays when no words do. Any other title comes back as it was.
 */
export function repairedChatTitle(title: string): string {
  if (!title.includes('[📎')) return title;
  const words = withoutImageLinks(title).replace(CUT_LINK, '').trim();
  const fixed = words || IMAGE_CHAT_TITLE;
  return fixed === title.trim() ? title : fixed;
}
