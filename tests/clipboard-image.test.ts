import { describe, expect, it } from 'vitest';
import { imageTypeOf } from '../packages/mac/src/lib/clipboard-image-model.js';

/** The Linux app's web view hides a copied image from the page: an empty paste asks the app for it. */
describe('an image pasted in the Linux app', () => {

  it('knows the image by its bytes', () => {
    const bytes = (s: string): Uint8Array => Uint8Array.from(s, (c) => c.charCodeAt(0));
    expect(imageTypeOf(bytes('\x89PNG\r\n\x1a\n\0\0\0\r'))).toBe('image/png');
    expect(imageTypeOf(bytes('\xff\xd8\xff\xe0'))).toBe('image/jpeg');
    expect(imageTypeOf(bytes('RIFF\x01\x02\x03\x04WEBPVP8 '))).toBe('image/webp');
    expect(imageTypeOf(bytes('RIFF\x01\x02\x03\x04WAVEfmt '))).toBeUndefined();
    expect(imageTypeOf(new Uint8Array())).toBeUndefined();
  });
});
