import { PNG } from 'pngjs';
import jpeg from 'jpeg-js';
import { describe, expect, it } from 'vitest';
import { decodeImage, detectFormat, isImagePath, sanitizeSvg } from '../src/image/decode.js';

function png(w: number, h: number, rgba: [number, number, number, number]): Buffer {
  const img = new PNG({ width: w, height: h });
  for (let i = 0; i < img.data.length; i += 4) img.data.set(rgba, i);
  return PNG.sync.write(img);
}

describe('image engine', () => {
  it('recognizes image files by name and by bytes', () => {
    expect(isImagePath('a/b/Photo.JPG')).toBe(true);
    expect(isImagePath('notes.md')).toBe(false);
    expect(detectFormat(png(1, 1, [0, 0, 0, 255]))).toBe('png');
    expect(detectFormat(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBe('svg');
    expect(detectFormat(Buffer.from('hello'))).toBeUndefined();
  });

  it('decodes PNG, JPEG and SVG to RGBA', () => {
    const p = decodeImage(png(3, 2, [255, 0, 0, 255]));
    expect([p.width, p.height, p.data[0], p.data[3]]).toEqual([3, 2, 255, 255]);

    const raw = { width: 4, height: 4, data: Buffer.alloc(64, 200) };
    const j = decodeImage(jpeg.encode(raw, 90).data);
    expect([j.width, j.height]).toEqual([4, 4]);

    const s = decodeImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="5"><rect width="10" height="5" fill="#00ff00"/></svg>'));
    expect(s.width / s.height).toBeCloseTo(2);
    expect(s.data[1]).toBe(255);
  });

  it('rejects non-images with a friendly message', () => {
    expect(() => decodeImage(Buffer.from('just text'))).toThrow(/PNG, JPEG, GIF or SVG/);
  });
});

describe('untrusted images', () => {
  it('rejects a PNG that claims huge dimensions before inflating anything', () => {
    const tiny = png(1, 1, [0, 0, 0, 255]);
    tiny.writeUInt32BE(20000, 16);
    tiny.writeUInt32BE(20000, 20);
    const started = Date.now();
    expect(() => decodeImage(tiny)).toThrow(/too large/);
    expect(Date.now() - started).toBeLessThan(500);
  });

  it('rasterizes even extreme SVG aspect ratios at a bounded size', () => {
    const started = Date.now();
    expect(() => decodeImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="20000"><rect width="1" height="20000" fill="red"/></svg>'))).toThrow(/too thin/);
    const tall = decodeImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="100" height="20000"><rect width="100" height="20000" fill="red"/></svg>'));
    expect(Math.max(tall.width, tall.height)).toBeLessThanOrEqual(800);
    // A backstop, the size above being the real check: unshrunk (800 × 160,000 px) takes far longer.
    // Loaded CI runners took 5.8 s for this (macOS, PR #273), so the budget is generous.
    expect(Date.now() - started).toBeLessThan(15_000);
  });

  it('strips references to local files from SVGs, keeping #ids and data: URLs', () => {
    expect(sanitizeSvg('<image href="/etc/secret.png"/>')).toBe('<image href=""/>');
    expect(sanitizeSvg("<image xlink:href='file:///Users/me/a.png'/>")).toBe("<image xlink:href=''/>");
    expect(sanitizeSvg('<use href="#dot"/>')).toBe('<use href="#dot"/>');
    expect(sanitizeSvg('<image href="data:image/png;base64,AAAA"/>')).toBe('<image href="data:image/png;base64,AAAA"/>');
  });

  it('keeps at most 800px on the longest side after decoding', () => {
    const big = decodeImage(png(1600, 400, [1, 2, 3, 255]));
    expect([big.width, big.height]).toEqual([800, 200]);
  });
});
