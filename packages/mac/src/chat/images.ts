import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from 'react';
import { ATTACHMENT_SCHEME } from '@beluga/core/attachment-share.js';
import type { LinkedImage } from '@beluga/shared/attachment-links.js';
import type { Location } from '@beluga/core/store.js';
import type { SocketClient } from '@beluga/ipc/socket-client.js';
import { copyImageBlob, copyPng, KEPT_IMAGE_TYPES, pngOf } from '../lib/copy.js';
import { sourceTag } from '../machines/pane-model.js';
import { PictureBytes } from './picture-bytes.js';

/**
 * Images linked in chat messages, fetched through the core (yours from disk, a friend's through
 * their share) and kept as object URLs for this window. Plus the one open lightbox.
 *
 * Kept small (BLG-367): a message shows a copy no bigger than THUMB_PX (a full-size Retina screenshot
 * decodes to ~24 MB, its thumbnail to ~2), the full picture is read only for the lightbox, and
 * both caches let the oldest go, but never one that's on screen. The files thumbnails were made from
 * stay a while too, as they are on disk (small, and capped: BLG-1775), so opening one big waits for nothing.
 */

type Api = SocketClient['api'];
export type ImageSize = 'thumb' | 'full';

/** A thumbnail's longest side, in pixels: 360 CSS px on a Retina screen, with room to spare. */
export const THUMB_PX = 1024;
/** How many of each the window keeps (beyond those on screen). */
const KEEP = { thumb: 120, full: 4 } as const;

/** The original's size in pixels, for a thumbnail made from it; `bigger`: not known, only that it's bigger. */
export type RealSize = { readonly w: number; readonly h: number } | 'bigger';

interface Entry {
  readonly size: ImageSize;
  readonly url: Promise<string>;
  /** The URL, once it's made. */
  at?: string;
  /** Shown now (by useImage): not let go. */
  users: number;
  /** Not ours to let go (a pasted image's preview, kept by `pending`). */
  readonly borrowed?: boolean;
}

const caches = { thumb: new Map<string, Entry>(), full: new Map<string, Entry>() };

/** What each object URL made here shows: its bytes (Copy puts an original's on the clipboard), and the original's size. */
interface Made {
  readonly entry: Entry;
  readonly blob: Blob;
  readonly real?: RealSize;
}
const made = new Map<string, Made>();

/** The files read for thumbnails, kept as they are on disk for the lightbox. */
const bytes = new PictureBytes();

/** Let the oldest go, past what the window keeps: least recently used first, never one shown or borrowed. */
function trim(size: ImageSize): void {
  const cache = caches[size];
  const kept = (e: Entry): boolean => e.users > 0 || Boolean(e.borrowed);
  let over = cache.size - KEEP[size] - [...cache.values()].filter(kept).length;
  for (const [key, e] of cache) {
    if (over <= 0) break;
    if (kept(e)) continue;
    cache.delete(key);
    if (e.at) letGo(e.at);
    else void e.url.then(letGo, () => undefined);
    over--;
  }
}

function letGo(url: string): void {
  forgetShown(url);
  made.delete(url);
  URL.revokeObjectURL(url);
}

/** Keep the picture `url` shows while it's on screen (it's let go only after the release). */
export function holdUrl(url: string): () => void {
  const e = made.get(url)?.entry;
  if (!e) return () => undefined;
  e.users++;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    e.users--;
    trim(e.size);
  };
}

/** holdUrl, for as long as a component shows `url`. */
export function useHeldUrl(url: string | undefined): void {
  useLayoutEffect(() => (url ? holdUrl(url) : undefined), [url]);
}

/**
 * The URL each picture was last shown with (by size, computer and href), so it shows at once when
 * its message is drawn again (another chat and back) while it's checked for a newer version.
 */
const shown = new Map<string, string>();
const shownKey = (api: Api, image: Pick<ChatImage, 'href'>, size: ImageSize): string => `${size}\0${sourceTag(api)}\0${image.href}`;

function forgetShown(url: string): void {
  for (const [k, u] of shown) if (u === url) shown.delete(k);
}

function toBlob(data: string, mime: string): Blob {
  const bin = atob(data);
  const raw = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) raw[i] = bin.charCodeAt(i);
  return new Blob([raw], { type: mime });
}

/** The picture no bigger than THUMB_PX on its longest side (as it is, when it's already that small or can't be read), and its own size. */
async function shrink(blob: Blob, px = THUMB_PX): Promise<{ blob: Blob; real?: { w: number; h: number } }> {
  if (blob.type === 'image/svg+xml' || blob.type === 'image/gif') return { blob };
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(blob);
  } catch {
    return { blob };
  }
  const real = { w: bitmap.width, h: bitmap.height };
  try {
    const scale = px / Math.max(bitmap.width, bitmap.height);
    if (scale >= 1) return { blob, real };
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const g = canvas.getContext('2d');
    if (!g) return { blob, real };
    g.imageSmoothingQuality = 'high';
    g.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    // A photo stays a photo (small as JPEG); a screenshot or anything see-through stays PNG.
    const type = blob.type === 'image/jpeg' ? 'image/jpeg' : 'image/png';
    return { blob: (await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.9))) ?? blob, real };
  } finally {
    bitmap.close();
  }
}

function entry(size: ImageSize, key: string): Entry | undefined {
  const e = caches[size].get(key);
  if (!e) return undefined;
  // Used again: newest (Maps keep the order things went in).
  caches[size].delete(key);
  caches[size].set(key, e);
  return e;
}

/**
 * An image a message shows: one sent to the room (an attachment), or a file on this Mac that a
 * message points at by its path (`![](/Users/…/shot.png)`, as Claude shows screenshots).
 */
export type ChatImage = LinkedImage & {
  /** The file's path on this Mac, when the message names one. */
  readonly local?: string;
};

type Loadable = Pick<ChatImage, 'href' | 'owner' | 'file' | 'local'>;

/** Where a file on this Mac is, as Beluga reads it (asked once per path). */
const located = new Map<string, Promise<Location>>();

/** A path on the computer `api` is of (BLG-784): the same path on two computers is two files. */
const pathKey = (api: Api, local: string): string => `${sourceTag(api)}\0${local}`;

function locate(api: Api, local: string): Promise<Location> {
  const k = pathKey(api, local);
  const hit = located.get(k);
  if (hit) return hit;
  const at = api.session.localLocation(local, false);
  located.set(k, at);
  at.catch(() => located.get(k) === at && located.delete(k));
  return at;
}

/**
 * What a picture is kept under. A file on this Mac also says which version it is (its size and when
 * it last changed, a stat, not a read), so one rewritten under the same name is read again (BLG-749);
 * when that can't be told (it's gone), its path alone.
 */
async function keyOf(api: Api, image: Loadable): Promise<{ key: string; at?: Location }> {
  if (!image.local) return { key: image.href };
  const at = await locate(api, image.local);
  try {
    const { size, mtime } = await api.files.version(at);
    return { key: `${pathKey(api, image.href)}\0${mtime}:${size}`, at };
  } catch {
    // Where it is is asked again next time (its folder may have been shared since).
    located.delete(pathKey(api, image.local));
    return { key: pathKey(api, image.href), at };
  }
}

/** A computer from before small previews of friends' pictures takes no such word: asked again the old way. */
export const smallOr = <T>(small: () => PromiseLike<T>, whole: () => PromiseLike<T>): Promise<T> =>
  Promise.resolve(small()).catch((err: unknown) => {
    if (!/^Bad arguments for /.test(err instanceof Error ? err.message : String(err))) throw err;
    return whole();
  });

/**
 * An image sent in a message, for its thumbnail: a friend's comes as a small preview (BLG-1970), kept
 * apart from the original, which is fetched when it's opened. Yours, or one an older Beluga sent
 * whole, is the original: its bytes are kept for the lightbox.
 */
function loadSent(api: Api, image: Loadable): Entry {
  const key = `${image.href}\0thumb`;
  const hit = entry('thumb', key) ?? entry('thumb', image.href);
  if (hit) return hit;
  const of: { real?: PreviewOf } = {};
  const read = smallOr(() => api.attachments.read(image.owner, image.file, { small: true }), () => api.attachments.read(image.owner, image.file)).then((r) => {
    const blob = toBlob(r.data, r.mime);
    if (r.preview) of.real = r.preview.w && r.preview.h ? { w: r.preview.w, h: r.preview.h } : 'unknown';
    else bytes.add(image.href, blob);
    return blob;
  });
  return keep('thumb', key, read, of);
}

function load(api: Api, image: Loadable, size: ImageSize, key: string, at?: Location): Entry {
  if (size === 'thumb' && !image.local) return loadSent(api, image);
  const hit = entry(size, key) ?? (size === 'full' ? fromBytes(key) : undefined);
  if (hit) return hit;
  const read: Promise<Blob> = image.local
    ? (at ? Promise.resolve(at) : locate(api, image.local)).then((loc) => api.files.readImageFile(loc)).then((r) => toBlob(r.data, r.mediaType))
    : api.attachments.read(image.owner, image.file).then((r) => toBlob(r.data, r.mime));
  return keep(size, key, read);
}

/** An original this Mac asked another computer a preview of: its size, or `unknown` from an older computer. */
type PreviewOf = { readonly w: number; readonly h: number } | 'unknown';

/** What another computer shrinks a preview to, on its longest side (machines/previews.ts PREVIEW_PX). */
const REMOTE_PREVIEW_PX = 720;

/** The original's size: as the other computer said it, else as measured (a preview exactly at the limit was bigger). */
function realOf(measured: { w: number; h: number } | undefined, of?: PreviewOf): RealSize | undefined {
  if (of !== 'unknown') return of ?? measured;
  return measured && Math.max(measured.w, measured.h) === REMOTE_PREVIEW_PX ? 'bigger' : measured;
}

/** Kept under `key`: the picture `read` gives, as an object URL (a thumbnail shrunk first). */
function keep(size: ImageSize, key: string, read: Promise<Blob>, of?: PreviewOf | { readonly real?: PreviewOf }): Entry {
  const url = read.then(async (whole) => {
    const small = size === 'thumb' ? await shrink(whole) : { blob: whole };
    // A picture small enough to be its own thumbnail is found there (fromBytes): not kept twice.
    // An image sent in a message keeps its own (loadSent): only it knows an original from a preview.
    const sent = typeof of === 'object' && !('w' in of) ? of : undefined;
    if (!sent && (size === 'full' || small.blob !== whole)) bytes.add(key, whole);
    return publish(e, small.blob, realOf(small.real, sent ? sent.real : (of as PreviewOf | undefined)));
  });
  const e: Entry = { size, url, users: 0 };
  caches[size].set(key, e);
  // A failure isn't kept: the next time it shows, it tries again (the friend may be back).
  url.catch(() => caches[size].get(key) === e && caches[size].delete(key));
  trim(size);
  return e;
}

/** `blob` as the URL of `e`. */
function publish(e: Entry, blob: Blob, real?: RealSize): string {
  const url = URL.createObjectURL(blob);
  e.at = url;
  made.set(url, { entry: e, blob, ...(real ? { real } : {}) });
  return url;
}

/** The original under `key` from bytes this window already read, at once (undefined: it has to be read). */
function fromBytes(key: string): Entry | undefined {
  const thumb = caches.thumb.get(key)?.at;
  const blob = bytes.get(key) ?? (thumb ? made.get(thumb)?.blob : undefined);
  if (!blob) return undefined;
  const at = URL.createObjectURL(blob);
  const e: Entry = { size: 'full', url: Promise.resolve(at), at, users: 0 };
  made.set(at, { entry: e, blob });
  caches.full.set(key, e);
  trim('full');
  return e;
}

/** The version each file on a computer was last read at, and what it's kept under (by pathKey). */
const versions = new Map<string, { readonly size: number; readonly mtime: number; readonly key: string }>();

/** A computer from before files.localImage (BLG-1515) is read the old way. */
const olderComputer = (err: unknown): boolean => /Unknown method files\.localImage/.test(err instanceof Error ? err.message : String(err));

/**
 * A file on this computer, in one trip (BLG-1515): its bytes, or only "same" when the version kept
 * here is still the file's, so a picture that did not change is not read again.
 */
async function loadLocal(api: Api, image: Loadable & { local: string }, size: ImageSize, of?: PreviewOf, offer = true): Promise<Entry> {
  const pk = pathKey(api, image.local);
  const had = versions.get(pk);
  const hit = offer && had ? (entry(size, had.key) ?? (size === 'full' ? fromBytes(had.key) : undefined)) : undefined;
  let r: Awaited<ReturnType<Api['files']['localImage']>>;
  try {
    r = await api.files.localImage(image.local, hit && had ? { size: had.size, mtime: had.mtime } : undefined);
  } catch (err) {
    if (!olderComputer(err)) throw err;
    const { key, at } = await keyOf(api, image);
    return load(api, image, size, key, at);
  }
  const key = `${pk}\0${r.mtime}:${r.size}`;
  versions.set(pk, { size: r.size, mtime: r.mtime, key });
  if (r.same) return entry(size, key) ?? loadLocal(api, image, size, of, false);
  return entry(size, key) ?? keep(size, key, Promise.resolve(toBlob(r.data, r.mediaType)), of);
}

/** The picture's entry in the cache, read (or found) the fastest way it can be. */
function entryOf(api: Api, image: Loadable, size: ImageSize): Promise<Entry> {
  return here(api, image, size).then(({ api: from, image: what, of }) =>
    what.local ? loadLocal(from, { ...what, local: what.local }, size, of) : keyOf(from, what).then(({ key, at }) => load(from, what, size, key, at)),
  );
}

/**
 * A picture a chat on another computer names by its path there is read from this Mac
 * (machines/copies.ts): in a message, from a small preview that computer makes (BLG-1424), so the
 * whole file does not move; in the lightbox, from a copy of the whole file (BLG-1417). Both are kept
 * here, so they show at once the next time and when the computer is offline. One that can't be
 * made here (an older computer, a format it can't shrink) is read there as before.
 */
async function here<T extends Loadable>(api: Api, image: T, size: ImageSize): Promise<{ api: Api; image: T; of?: PreviewOf }> {
  if (!image.local) return { api, image };
  const { machineOfApi } = await import('../machines/pane-clients.js');
  const on = machineOfApi(api);
  if (!on) return { api, image };
  try {
    if (size === 'full') {
      const copy = await on.home.quietly('machines.download.copy', on.id, image.local);
      return { api: on.home.api, image: { ...image, local: copy.path } };
    }
    const preview = await on.home.call('machines.download.preview', on.id, image.local);
    return { api: on.home.api, image: { ...image, local: preview.path }, of: preview.w && preview.h ? { w: preview.w, h: preview.h } : 'unknown' };
  } catch {
    return { api, image };
  }
}

/**
 * The image's file on this Mac, for Open: a picture a chat on another computer names by its path
 * there is first copied here (the same copy the lightbox shows). Undefined for one that's not a file.
 */
export async function fileHere(api: Api, image: Loadable): Promise<{ client?: SocketClient; path: string } | undefined> {
  if (!image.local) return undefined;
  const { machineOfApi } = await import('../machines/pane-clients.js');
  const on = machineOfApi(api);
  if (!on) return { path: image.local };
  const kept = await on.home.call('machines.download.copy', on.id, image.local);
  if (kept.path === undefined) throw new Error('The picture is still on the other computer, with no copy here'); // only a call with a size limit gives none
  return { client: on.home, path: kept.path };
}

/** The image as a URL this window can show (fetched on first use, then kept a while): `thumb` for a message, `full` for the lightbox. */
export function loadImage(api: Api, image: Loadable, size: ImageSize = 'full'): Promise<string> {
  return entryOf(api, image, size).then((e) => e.url);
}

/** Originals being read ahead of a click, by picture: the lightbox joins the read instead of starting another. */
const ahead = new Map<string, Promise<Entry>>();

/**
 * The button is down on a thumbnail: its original starts coming now, not once the click ends. (Only
 * then, never on hover: a picture on another computer moves whole, BLG-1424.)
 */
export function readAhead(api: Api, image: Loadable): void {
  const k = shownKey(api, image, 'full');
  if (ahead.has(k)) return;
  const read = entryOf(api, image, 'full').finally(() => ahead.delete(k));
  ahead.set(k, read);
  // A failure is the lightbox's to say, if it opens.
  read.catch(() => undefined);
}

/** The original, when showing it needs no read: this window has it, or its bytes, at the version it last saw. */
function fullAtHand(api: Api, image: Loadable): string | undefined {
  const key = image.local ? versions.get(pathKey(api, image.local))?.key : image.href;
  if (key === undefined) return shown.get(shownKey(api, image, 'full'));
  return (entry('full', key) ?? fromBytes(key))?.at;
}

/** The thumbnail a message shows of `image`, if it's loaded, and its original's size when that's known. */
export function previewShown(api: Api, image: Loadable): { readonly url: string; readonly real?: RealSize } | undefined {
  const url = shown.get(shownKey(api, image, 'thumb')) ?? (image.local ? undefined : (caches.thumb.get(`${image.href}\0thumb`) ?? caches.thumb.get(image.href))?.at);
  if (!url) return undefined;
  const real = made.get(url)?.real;
  return { url, ...(real ? { real } : {}) };
}

/** Both URLs show the very same bytes (a small picture, an SVG or a GIF is its own thumbnail). */
export const sameBytes = (a: string, b: string): boolean => a === b || (made.has(a) && made.get(a)?.blob === made.get(b)?.blob);

/** The image, kept until `release` (while it's on screen). */
export function holdImage(api: Api, image: Loadable, size: ImageSize): { url: Promise<string>; release: () => void } {
  let held: Entry | undefined;
  let released = false;
  const read = (size === 'full' ? ahead.get(shownKey(api, image, size)) : undefined) ?? entryOf(api, image, size);
  const url = read.then((e) => {
    if (!released) {
      e.users++;
      held = e;
    }
    return e.url;
  });
  return {
    url,
    release: () => {
      if (released) return;
      released = true;
      if (!held) return;
      held.users--;
      trim(size);
    },
  };
}

/** Whether a failed read means the file is gone (an agent deleted or moved it since it linked it). */
export const imageGone = (error: string): boolean => /ENOENT|no such file|is not there|is gone/i.test(error);

/**
 * What a picture that can't show says in its place: never the raw error for a missing file. Missing
 * doesn't mean moved (BLG-1299): an agent may have named it by a wrong path, so it says what it knows.
 */
export const unavailableText = (error: string, file?: string): { text: string; detail: string } =>
  imageGone(error)
    ? { text: 'Image not found', detail: `Nothing is at ${file ?? 'this path'}. The path may be wrong, or the file was moved or deleted.` }
    : { text: 'Image unavailable', detail: error };

export type ImageState ={ readonly status: 'loading' } | { readonly status: 'ready'; readonly url: string } | { readonly status: 'error'; readonly error: string };

/** The image while it's on screen (kept that long): `thumb` in a message, `full` in the lightbox. */
export function useImage(api: Api, image: ChatImage, size: ImageSize = 'thumb', again = 0): ImageState {
  const was = (): ImageState => {
    const url = size === 'full' ? fullAtHand(api, image) : shown.get(shownKey(api, image, size));
    return url ? { status: 'ready', url } : { status: 'loading' };
  };
  const [state, setState] = useState<ImageState>(was);
  useEffect(() => {
    let alive = true;
    setState(was());
    const held = holdImage(api, image, size);
    held.url.then(
      (url) => {
        if (!alive) return;
        shown.set(shownKey(api, image, size), url);
        setState((now) => (now.status === 'ready' && now.url === url ? now : { status: 'ready', url }));
      },
      (err: unknown) => alive && setState({ status: 'error', error: err instanceof Error ? err.message : String(err) }),
    );
    return () => {
      alive = false;
      held.release();
    };
  }, [api, image.href, size, again]);
  // What's drawn meanwhile (from before, or not checked yet) is held too.
  useHeldUrl(state.status === 'ready' ? state.url : undefined);
  return state;
}

// ---- pictures of images pasted into the box, by chip number (kept while the draft is)

const pending = new Map<number, string>();

/** Remember what a pasted image looks like (its chip may outlive the box that took it). */
export function keepPreview(n: number, file: Blob): void {
  pending.set(n, URL.createObjectURL(file));
}

export const previewOf = (n: number): string | undefined => pending.get(n);

/**
 * A pasted image as the lightbox shows it, before it's sent (`file`: the name Beluga saved it
 * under, so Open finds it): its picture is the one kept here, nothing to fetch.
 */
export function pendingImage(n: number, owner: string, file: string, label: string): ChatImage | undefined {
  const url = pending.get(n);
  if (!url) return undefined;
  const href = `${ATTACHMENT_SCHEME}${owner}/${file}`;
  for (const size of ['thumb', 'full'] as const) if (!caches[size].has(href)) caches[size].set(href, { size, url: Promise.resolve(url), at: url, users: 0, borrowed: true });
  return { href, owner, file, label };
}

// ---- the lightbox: one per window, opened from any message

interface Lightbox {
  readonly images: readonly ChatImage[];
  readonly index: number;
  /**
   * The computer the images are of: the client of the page that opened them. The lightbox draws at
   * the window's root, where useApi() is this Mac's, so a picture a chat on another computer names
   * by its path there is read from that computer, not looked for on this Mac.
   */
  readonly from?: SocketClient;
}

let open: Lightbox | undefined;
const listeners = new Set<() => void>();
const emit = (): void => listeners.forEach((l) => l());

export function openLightbox(images: readonly ChatImage[], index = 0, from?: SocketClient): void {
  open = { images, index: Math.max(0, Math.min(index, images.length - 1)), ...(from ? { from } : {}) };
  emit();
}

export function closeLightbox(): void {
  open = undefined;
  emit();
}

/** Show the next (1) or previous (-1) image of the same message. */
export function stepLightbox(delta: number): void {
  if (!open || open.images.length < 2) return;
  open = { ...open, index: (open.index + delta + open.images.length) % open.images.length };
  emit();
}

export function useLightbox(): Lightbox | undefined {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    () => open,
  );
}

/** Put the image on the clipboard in its own format (PNG, JPEG…); anything else (SVG) as PNG. */
export async function copyImage(url: string): Promise<void> {
  const original = made.get(url)?.blob;
  if (original && KEPT_IMAGE_TYPES.has(original.type)) await copyImageBlob(original);
  else await copyPng(pngOf(url));
}
