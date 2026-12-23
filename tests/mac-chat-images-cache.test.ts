import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The Mac app's alias for the core; only its scheme is used here.
vi.mock('@beluga/core/attachment-share.js', () => ({ ATTACHMENT_SCHEME: 'beluga-attachment://' }));

/** A fake core: every image is a tiny PNG; counts the reads. `versions`: a file's size and time (missing: it can't be told). */
const reads: string[] = [];
const versions = new Map<string, { size: number; mtime: number }>();
const older = {
  session: { localLocation: async (p: string) => ({ owner: '', share: '', path: p }) },
  files: {
    readImageFile: async (at: { path: string }) => (reads.push(at.path), { data: btoa('png'), mediaType: 'image/png' }),
    version: async (at: { path: string }) => {
      const v = versions.get(at.path);
      if (!v) throw new Error('ENOENT');
      return v;
    },
  },
  attachments: { read: async () => ({ data: btoa('png'), mime: 'image/png' }) },
};
/** This Mac's core (BLG-1515): one trip, and no bytes for a version the window already has. */
const api = {
  ...older,
  files: {
    ...older.files,
    localImage: async (p: string, have?: { size: number; mtime: number }) => {
      const v = versions.get(p) ?? { size: 0, mtime: 0 };
      if (have && have.size === v.size && have.mtime === v.mtime) return { same: true, ...v };
      reads.push(p);
      return { ...v, data: btoa('png'), mediaType: 'image/png' };
    },
  },
} as never;
/** Through a variable: the root typecheck can't follow the Mac app's @beluga paths (its own tsc checks the file). */
const MODULE = '../packages/mac/src/chat/images.js';
type Images = { loadImage: (api: never, image: object, size: 'thumb' | 'full') => Promise<string>; holdImage: (api: never, image: object, size: 'thumb' | 'full') => { url: Promise<string>; release: () => void }; holdUrl: (url: string) => () => void; readAhead: (api: never, image: object) => void; sameBytes: (a: string, b: string) => boolean };
const images = (): Promise<Images> => import(MODULE) as Promise<Images>;
const img = (n: number) => ({ href: `local:/shots/${n}.png`, owner: '', file: '', local: `/shots/${n}.png` });

let made = 0;
const revoked = new Set<string>();

beforeEach(() => {
  made = 0;
  revoked.clear();
  reads.length = 0;
  versions.clear();
  vi.resetModules();
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:${++made}`);
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation((u: string) => void revoked.add(u));
  // No decoder here: shrink keeps the picture as it is.
  vi.stubGlobal('createImageBitmap', () => Promise.reject(new Error('no decoder')));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('chat images are let go once the window has enough (BLG-367)', () => {
  it('keeps a picture once read, and reads it again only after it was let go', async () => {
    const { loadImage } = await images();
    const a = await loadImage(api, img(1), 'thumb');
    expect(await loadImage(api, img(1), 'thumb')).toBe(a);
    expect(reads).toEqual(['/shots/1.png']);
  });

  it('lets the oldest full-size pictures go past a few, but never one on screen', async () => {
    const { holdImage, loadImage } = await images();
    const shown = holdImage(api, img(0), 'full');
    const first = await shown.url;
    const urls = [];
    for (let n = 1; n <= 10; n++) urls.push(await loadImage(api, img(n), 'full'));
    expect(revoked.has(first)).toBe(false);
    expect(revoked.size).toBe(6);
    expect(revoked.has(urls[0]!)).toBe(true);
    expect(revoked.has(urls[9]!)).toBe(false);
    // Off screen: it goes too, the next time the window has too many.
    shown.release();
    await new Promise((r) => setTimeout(r, 0));
    expect(revoked.has(first)).toBe(true);
  });
});

describe('a picture rewritten under the same name shows the new one (BLG-749)', () => {
  it('reads the file again once its size or time changed, and only then', async () => {
    const { loadImage } = await images();
    versions.set('/shots/1.png', { size: 100, mtime: 1000 });
    const first = await loadImage(api, img(1), 'thumb');
    // Unchanged: shown again from what was kept, not read again.
    expect(await loadImage(api, img(1), 'thumb')).toBe(first);
    expect(reads).toEqual(['/shots/1.png']);
    // Re-taken (an e2e run's screenshot): the next answer showing that path reads it again.
    versions.set('/shots/1.png', { size: 120, mtime: 2000 });
    const second = await loadImage(api, img(1), 'thumb');
    expect(second).not.toBe(first);
    expect(reads).toEqual(['/shots/1.png', '/shots/1.png']);
    expect(await loadImage(api, img(1), 'thumb')).toBe(second);
    expect(reads).toHaveLength(2);
  });
});

describe('a computer from before files.localImage (BLG-1515)', () => {
  it('still shows its pictures, read the old way', async () => {
    const { loadImage } = await images();
    const old = { ...older, files: { ...older.files, localImage: async () => Promise.reject(new Error('Unknown method files.localImage')) } } as never;
    versions.set('/shots/1.png', { size: 100, mtime: 1000 });
    const first = await loadImage(old, img(1), 'thumb');
    expect(await loadImage(old, img(1), 'thumb')).toBe(first);
    expect(reads).toEqual(['/shots/1.png']);
  });
});

describe('a picture opened big (BLG-1775)', () => {
  /** A decoder: every picture is 3000 × 2000, so its thumbnail is another, smaller file. */
  const decoder = (): void => {
    vi.stubGlobal('createImageBitmap', async () => ({ width: 3000, height: 2000, close: () => undefined }));
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => ({ drawImage: () => undefined }), toBlob: (done: (b: Blob) => void) => done(new Blob(['small'])) }) });
  };

  it('comes from the bytes its thumbnail was made from: the file is not read again', async () => {
    decoder();
    const { loadImage, sameBytes } = await images();
    const thumb = await loadImage(api, img(1), 'thumb');
    const full = await loadImage(api, img(1), 'full');
    expect(reads).toEqual(['/shots/1.png']);
    expect(sameBytes(thumb, full)).toBe(false);
    // Rewritten since: the new one is read.
    versions.set('/shots/1.png', { size: 5, mtime: 5 });
    expect(await loadImage(api, img(1), 'full')).not.toBe(full);
    expect(reads).toHaveLength(2);
  });

  it('a picture that is its own thumbnail (small, SVG, GIF) is the same bytes: nothing to swap', async () => {
    const { loadImage, sameBytes } = await images();
    expect(sameBytes(await loadImage(api, img(1), 'thumb'), await loadImage(api, img(1), 'full'))).toBe(true);
    expect(reads).toHaveLength(1);
  });

  it('starts coming when the button goes down, and the viewer joins that read', async () => {
    const { holdImage, readAhead } = await images();
    readAhead(api, img(1));
    readAhead(api, img(1));
    const held = holdImage(api, img(1), 'full');
    await held.url;
    expect(reads).toEqual(['/shots/1.png']);
  });

  it('one on screen is never let go, whoever shows it', async () => {
    const { holdUrl, loadImage } = await images();
    const url = await loadImage(api, img(0), 'full');
    const release = holdUrl(url);
    for (let n = 1; n <= 8; n++) await loadImage(api, img(n), 'full');
    expect(revoked.has(url)).toBe(false);
    release();
    release();
    expect(revoked.has(url)).toBe(true);
  });

  it('a pasted picture, not sent yet, is its own preview and original, and is never let go', async () => {
    const m = (await images()) as Images & { keepPreview: (n: number, b: Blob) => void; pendingImage: (n: number, owner: string, file: string, label: string) => object; previewShown: (api: never, image: object) => { url: string } | undefined };
    m.keepPreview(1, new Blob(['pasted']));
    const pasted = m.pendingImage(1, 'me', 'a.png', 'image 1');
    const url = m.previewShown(api, pasted)?.url;
    expect(url).toBe(await m.loadImage(api, pasted, 'full'));
    for (let n = 1; n <= 8; n++) await m.loadImage(api, img(n), 'full');
    expect(revoked.has(url!)).toBe(false);
  });

  it('keeps the files read up to a cap, the least used going first', async () => {
    const { PictureBytes } = (await import('../packages/mac/src/chat/picture-bytes.js')) as { PictureBytes: new (max: number) => { add: (k: string, b: Blob) => void; get: (k: string) => Blob | undefined } };
    const kept = new PictureBytes(10);
    kept.add('a', new Blob(['1234']));
    kept.add('b', new Blob(['1234']));
    kept.get('a');
    kept.add('c', new Blob(['1234']));
    kept.add('huge', new Blob(['12345678901']));
    expect(['a', 'b', 'c', 'huge'].filter((k) => kept.get(k))).toEqual(['a', 'c']);
  });
});

describe('what the viewer draws (BLG-1775)', () => {
  type Shown = { url?: string; failed?: { text: string } };
  const shownFor = async (v: object): Promise<Shown> => ((await import('../packages/mac/src/chat/viewer-model.js' as string)) as { pictureShown: (v: object) => Shown }).pictureShown({ same: false, ...v });
  const original = { url: 'blob:full', w: 3000, h: 2000 };

  it('a slow original: the preview first, then the original', async () => {
    expect((await shownFor({ preview: 'blob:thumb' })).url).toBe('blob:thumb');
    expect((await shownFor({ preview: 'blob:thumb', decoded: original })).url).toBe('blob:full');
    expect((await shownFor({ preview: 'blob:thumb', decoded: original, same: true })).url).toBe('blob:thumb');
  });

  it('an original that can’t be read or drawn: the preview stays, and it says so', async () => {
    const gone = await shownFor({ preview: 'blob:thumb', error: 'ENOENT' });
    expect([gone.url, gone.failed?.text]).toEqual(['blob:thumb', 'Image not found']);
    const broken = await shownFor({ preview: 'blob:thumb', decoded: { ...original, w: 0, h: 0 } });
    expect([broken.url, broken.failed?.text]).toEqual(['blob:thumb', 'Image unavailable']);
    expect((await shownFor({ error: 'offline' })).url).toBeUndefined();
  });
});
