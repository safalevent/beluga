import { describe, expect, it } from 'vitest';
import { imageTypeOf, mayHideImage } from '../packages/mac/src/lib/clipboard-image-model.js';

/** The Linux app's web view hides a copied image from the page: an empty paste asks the app for it. */
describe('an image pasted in the Linux app', () => {
  const empty = { platform: 'linux', inApp: true, text: '', files: 0 } as const;

  it('asks the app only for an empty paste there', () => {
    expect(mayHideImage(empty)).toBe(true);
    // Words win, and an image the page has is taken as it is (never attached twice).
    expect(mayHideImage({ ...empty, text: 'A1\tB1' })).toBe(false);
    expect(mayHideImage({ ...empty, files: 1 })).toBe(false);
    expect(mayHideImage({ ...empty, platform: 'mac' })).toBe(false);
    expect(mayHideImage({ ...empty, platform: 'windows' })).toBe(false);
    expect(mayHideImage({ ...empty, inApp: false })).toBe(false);
  });

  it('knows the image by its bytes', () => {
    const bytes = (s: string): Uint8Array => Uint8Array.from(s, (c) => c.charCodeAt(0));
    expect(imageTypeOf(bytes('\x89PNG\r\n\x1a\n\0\0\0\r'))).toBe('image/png');
    expect(imageTypeOf(bytes('\xff\xd8\xff\xe0'))).toBe('image/jpeg');
    expect(imageTypeOf(bytes('RIFF\x01\x02\x03\x04WEBPVP8 '))).toBe('image/webp');
    expect(imageTypeOf(bytes('RIFF\x01\x02\x03\x04WAVEfmt '))).toBeUndefined();
    expect(imageTypeOf(new Uint8Array())).toBeUndefined();
  });
});
