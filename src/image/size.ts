import { open } from 'node:fs/promises';

/** Enough of a file to hold its size: a JPEG's comes after its color profile and its camera's notes. */
const HEAD_BYTES = 256 * 1024;

export interface PixelSize {
  readonly w: number;
  readonly h: number;
}

/** A JPEG's size, from the first frame header (SOF) after its other segments. */
function jpegSize(b: Buffer): PixelSize | undefined {
  for (let at = 2; at + 9 <= b.length; ) {
    if (b[at] !== 0xff) return undefined;
    const kind = b[at + 1]!;
    if (kind === 0xff) {
      at++;
      continue;
    }
    // SOF0 to SOF15, without the three that aren't frames (DHT, JPG, DAC).
    if (kind >= 0xc0 && kind <= 0xcf && kind !== 0xc4 && kind !== 0xc8 && kind !== 0xcc) return { w: b.readUInt16BE(at + 7), h: b.readUInt16BE(at + 5) };
    at += 2 + b.readUInt16BE(at + 2);
  }
  return undefined;
}

function webpSize(b: Buffer): PixelSize | undefined {
  const kind = b.toString('latin1', 12, 16);
  if (kind === 'VP8X') return { w: b.readUIntLE(24, 3) + 1, h: b.readUIntLE(27, 3) + 1 };
  if (kind === 'VP8 ') return { w: b.readUInt16LE(26) & 0x3fff, h: b.readUInt16LE(28) & 0x3fff };
  if (kind !== 'VP8L') return undefined;
  const bits = b.readUInt32LE(21);
  return { w: (bits & 0x3fff) + 1, h: ((bits >>> 14) & 0x3fff) + 1 };
}

/** A picture's size in pixels from the start of its file, nothing decoded; undefined when it doesn't say (SVG, HEIC, damaged). */
export function sizeInHead(b: Buffer): PixelSize | undefined {
  if (b.length < 30) return undefined;
  const kind = b.toString('latin1', 0, 4);
  let size: PixelSize | undefined;
  if (kind === '\x89PNG') size = { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
  else if (kind === 'GIF8') size = { w: b.readUInt16LE(6), h: b.readUInt16LE(8) };
  else if (b[0] === 0xff && b[1] === 0xd8) size = jpegSize(b);
  else if (kind === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') size = webpSize(b);
  return size?.w && size.h ? size : undefined;
}

/** sizeInHead of the file `file`; undefined too when it can't be read (what reads it next says why). */
export async function sizeInFile(file: string): Promise<PixelSize | undefined> {
  try {
    const handle = await open(file, 'r');
    try {
      const { buffer, bytesRead } = await handle.read(Buffer.alloc(HEAD_BYTES), 0, HEAD_BYTES, 0);
      return sizeInHead(buffer.subarray(0, bytesRead));
    } finally {
      await handle.close();
    }
  } catch {
    return undefined;
  }
}
