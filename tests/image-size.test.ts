import { describe, expect, it } from 'vitest';
import { createBitmap } from '../src/image/bitmap.js';
import { encodeImage } from '../src/image/shrink.js';
import { sizeInHead } from '../src/image/size.js';

describe('a picture’s size from the start of its file', () => {
  it('reads PNG, JPEG (past its other segments), GIF and WebP', () => {
    expect(sizeInHead(encodeImage(createBitmap(37, 21), 'png'))).toEqual({ w: 37, h: 21 });
    const jpeg = encodeImage(createBitmap(37, 21), 'jpeg');
    expect(sizeInHead(jpeg)).toEqual({ w: 37, h: 21 });
    const notes = Buffer.concat([Buffer.from([0xff, 0xe1, 0x03, 0xea]), Buffer.alloc(1000, 0xff)]);
    expect(sizeInHead(Buffer.concat([jpeg.subarray(0, 2), notes, jpeg.subarray(2)]))).toEqual({ w: 37, h: 21 });
    expect(sizeInHead(Buffer.concat([Buffer.from('GIF89a'), Buffer.from([24, 0, 25, 0]), Buffer.alloc(30)]))).toEqual({ w: 24, h: 25 });
    const webp = Buffer.alloc(40);
    webp.write('RIFF', 0, 'latin1');
    webp.write('WEBPVP8X', 8, 'latin1');
    webp.writeUIntLE(2879, 24, 3);
    webp.writeUIntLE(1799, 27, 3);
    expect(sizeInHead(webp)).toEqual({ w: 2880, h: 1800 });
  });

  it('says nothing for a file that does not tell, or is cut short', () => {
    expect(sizeInHead(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>'))).toBeUndefined();
    expect(sizeInHead(encodeImage(createBitmap(9, 9), 'jpeg').subarray(0, 40))).toBeUndefined();
    expect(sizeInHead(Buffer.alloc(0))).toBeUndefined();
  });
});
