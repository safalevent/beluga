import { useEffect, useRef, useState } from 'react';
import type { Location } from '@beluga/core/store.js';
import type { SocketClient } from '@beluga/ipc/socket-client.js';
import { Icon } from '../Icon.js';
import { imageGone, smallOr } from '../../chat/images.js';
import { useBeluga } from '../../lib/beluga.js';
import { sourceTag } from '../../machines/pane-model.js';
import { resolveImage, srcsetUrl } from './md-paths.js';
import m from './markdown.module.css';

/**
 * Images in a document. Next to the file (`![](assets/flow.svg)`): read through Beluga, with the
 * same rules as opening the file. On the web: only over https. Anything else shows its alt text.
 */

const urls = new Map<string, Promise<string>>();
const KEEP = 64;

const keyOf = (at: Location, version?: string | number): string => `${at.owner}\0${at.share}\0${at.path}${version === undefined ? '' : `\0${version}`}`;

/** An object URL for an image file, read once and kept for a while (the oldest are let go); a new `version` reads it again. */
export function imageUrl(client: SocketClient, at: Location, version?: string | number, small = false): Promise<string> {
  // Whose file: the same path on two of your computers is two files (BLG-784).
  const key = `${sourceTag(client)}\0${small ? 'small' : ''}\0${keyOf(at, version)}`;
  const hit = urls.get(key);
  if (hit) return hit;
  const p = (small ? smallOr(() => client.api.files.readImageFile(at, { small: true }), () => client.api.files.readImageFile(at)) : client.api.files.readImageFile(at)).then(({ mediaType, data }) => {
    const bin = atob(data);
    const bytes = Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
    return URL.createObjectURL(new Blob([bytes], { type: mediaType }));
  });
  urls.set(key, p);
  // A failed read is tried again next time.
  p.catch(() => urls.delete(key));
  if (urls.size > KEEP) {
    const [oldest, url] = urls.entries().next().value!;
    urls.delete(oldest);
    void url.then(URL.revokeObjectURL, () => undefined);
  }
  return p;
}

/** The object URL of an image file once it's read (undefined meanwhile), or the error. `small`: a friend's as a small preview; `again`: a change of it reads a failed one again. */
export function useImageUrl(at: Location | undefined, version?: string | number, small = false, again = 0): { url?: string; error?: string } {
  const { client } = useBeluga();
  const [state, setState] = useState<{ key: string; url?: string; error?: string }>();
  const key = at ? keyOf(at, version) : '';
  // While a newer version loads, the last picture stays (no flash).
  const last = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (!at) return;
    let alive = true;
    setState((was) => (was?.key === key && was.error ? undefined : was));
    imageUrl(client, at, version, small).then(
      (url) => alive && setState({ key, url }),
      (err: unknown) => alive && setState({ key, error: err instanceof Error ? err.message : String(err) }),
    );
    return () => {
      alive = false;
    };
  }, [key, small, again]);
  if (state?.key === key && state.url) last.current = state.url;
  if (state?.key === key) return { ...(state.url ? { url: state.url } : {}), ...(state.error ? { error: state.error } : {}) };
  return version !== undefined && last.current ? { url: last.current } : {};
}

/**
 * Which version of the file is there now (its size and when it last changed, a stat, not a read),
 * asked each time the picture shows, so one rewritten under the same name is read again (BLG-749).
 * Undefined while asking; '' when it can't be told (the picture is then kept by its path alone).
 * A change of `again` (Beluga saw it written) asks again, the last answer kept meanwhile.
 */
export function useFileVersion(at: Location | undefined, again?: unknown): string | undefined {
  const { client } = useBeluga();
  const key = at ? keyOf(at) : '';
  const [state, setState] = useState<{ key: string; version: string }>();
  useEffect(() => {
    if (!at) return;
    let alive = true;
    client.api.files.version(at).then(
      ({ size, mtime }) => alive && setState({ key, version: `${mtime}:${size}` }),
      () => alive && setState({ key, version: '' }),
    );
    return () => {
      alive = false;
    };
  }, [key, again]);
  return state?.key === key ? state.version : undefined;
}

function Missing({ alt, why }: { alt: string; why: string }) {
  return (
    <span className={m.imageMissing} title={why}>
      <Icon name="image" size={12} />
      {alt || 'Image'}
    </span>
  );
}

/** The size the document asks for (`<img width="720">`), as GitHub keeps it; CSS still caps it at the page width. */
export interface ImageSize {
  readonly width?: string | number;
  readonly height?: string | number;
}

/** A local image's object URL (read through Beluga, like opening the file); remote and blocked ones read nothing. */
function useDocImage(src: string, doc: Location) {
  const target = resolveImage(src, doc.path);
  const local = target.kind === 'local' ? { ...doc, path: target.path } : undefined;
  const version = useFileVersion(local);
  return { target, ...useImageUrl(version === undefined ? undefined : local, version || undefined) };
}

interface MdImageProps extends ImageSize {
  readonly src: string;
  readonly alt?: string;
  readonly title?: string;
  readonly doc: Location;
}

export function MdImage({ src, alt = '', title, doc, width, height }: MdImageProps) {
  const { target, url, error } = useDocImage(src, doc);
  const size = { ...(width !== undefined ? { width } : {}), ...(height !== undefined ? { height } : {}) };
  if (target.kind === 'remote') return <img className={m.image} src={target.url} alt={alt} title={title} loading="lazy" decoding="async" referrerPolicy="no-referrer" {...size} />;
  if (target.kind === 'blocked') return <Missing alt={alt} why="Only images next to this file, or on the web over https, are shown" />;
  if (error) return <Missing alt={alt} why={imageGone(error) ? `${target.path} was moved or deleted` : `Can’t show ${target.path}: ${error}`} />;
  if (!url) return <span className={m.imageLoading} role="img" aria-label={alt || 'Loading image'} />;
  return <img className={m.image} src={url} alt={alt} title={title ?? target.path} decoding="async" {...size} />;
}

/**
 * A `<source>` in a `<picture>` (a README's GIF for wide screens, its still for narrow ones). Its
 * `srcset` is read the same way as an image's `src`. Until it's read, or when it can't be shown,
 * it's left out, so the picture's own <img> shows instead of a broken one.
 */
export function MdSource({ srcSet, media, type, doc }: { srcSet: string; media?: string; type?: string; doc: Location }) {
  const { target, url } = useDocImage(srcsetUrl(srcSet), doc);
  const shown = target.kind === 'remote' ? target.url : target.kind === 'local' ? url : undefined;
  if (!shown) return null;
  return <source srcSet={shown} {...(media ? { media } : {})} {...(type ? { type } : {})} />;
}
