import { inflateRawSync } from 'node:zlib';

/**
 * The files in a zip someone sent (a plugin): read whole and checked before a byte is written.
 * It refuses a path that leaves the folder, a link, a file said twice, an encrypted file and a zip
 * that unpacks to more than the limits. Pure: bytes in, files out.
 */

export interface ZipLimits {
  readonly files: number;
  readonly bytes: number;
}

/** Room for a real tool's folder (20 MB with its docs is not rare), not for a disk full. */
export const PLUGIN_ZIP: ZipLimits = { files: 5000, bytes: 200 * 1024 * 1024 };

export interface ZipFile {
  readonly path: string;
  readonly data: Buffer;
  /** It may be run (the owner's x bit, when a Unix made the zip). */
  readonly executable: boolean;
}

const END = 0x06054b50;
const ENTRY = 0x02014b50;
const LOCAL = 0x04034b50;
const S_IFMT = 0o170000;
const S_IFLNK = 0o120000;

/** What a Mac's Finder adds beside the files. */
const isLitter = (p: string): boolean => p.startsWith('__MACOSX/') || /(^|\/)(\.DS_Store|Thumbs\.db)$/.test(p);

/** A Windows device name or a trailing dot or space: no such file can be made there. */
const badOnWindows = (part: string): boolean => /[<>:"|?*\u0000-\u001f]/.test(part) || /[. ]$/.test(part) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part);

function safePath(raw: string): string {
  const parts = raw.split('/');
  if (raw.includes('\\') || raw.startsWith('/') || parts.some((p) => p === '' || p === '.' || p === '..' || badOnWindows(p))) throw new Error(`This zip has a file with an unsafe name: ${JSON.stringify(raw.slice(0, 120))}`);
  return raw;
}

export function readZip(zip: Buffer, limits: ZipLimits = PLUGIN_ZIP): ZipFile[] {
  // The end record is last, before a comment of at most 64 KB.
  let end = -1;
  for (let i = zip.length - 22; i >= 0 && i >= zip.length - 22 - 0xffff; i--) {
    if (zip.readUInt32LE(i) === END) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error('This file is not a zip, or it is cut short');
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  if (count === 0xffff || at === 0xffffffff) throw new Error('This zip is too big');
  const out: ZipFile[] = [];
  const seen = new Set<string>();
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (at + 46 > zip.length || zip.readUInt32LE(at) !== ENTRY) throw new Error('This zip is damaged');
    const flags = zip.readUInt16LE(at + 8);
    const method = zip.readUInt16LE(at + 10);
    const packed = zip.readUInt32LE(at + 20);
    const size = zip.readUInt32LE(at + 24);
    const nameLen = zip.readUInt16LE(at + 28);
    const next = at + 46 + nameLen + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
    const mode = zip.readUInt32LE(at + 38) >>> 16;
    const local = zip.readUInt32LE(at + 42);
    const name = zip.toString('utf8', at + 46, at + 46 + nameLen);
    at = next;
    if (name.endsWith('/')) {
      safePath(name.slice(0, -1));
      continue;
    }
    if (isLitter(name)) continue;
    const path = safePath(name);
    if ((mode & S_IFMT) === S_IFLNK) throw new Error(`This zip has a link (${path}). Links are not allowed.`);
    if (flags & 1) throw new Error('This zip has a password. Unpack it first, then add the folder.');
    // Two names that are one file on a Mac or on Windows.
    const key = path.normalize('NFC').toLowerCase();
    if (seen.has(key)) throw new Error(`This zip has the file ${path} twice`);
    seen.add(key);
    total += size;
    if (out.length >= limits.files || total > limits.bytes) throw new Error(`This zip is too big: at most ${limits.files} files and ${Math.round(limits.bytes / 1024 / 1024)} MB`);
    if (local + 30 > zip.length || zip.readUInt32LE(local) !== LOCAL) throw new Error('This zip is damaged');
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    if (start + packed > zip.length) throw new Error('This zip is cut short');
    const body = zip.subarray(start, start + packed);
    // Never more than it said it is: a zip that lies about a size stops here, not on the disk.
    const data = method === 0 ? Buffer.from(body) : method === 8 ? inflateRawSync(body, { maxOutputLength: Math.max(1, size) }) : undefined;
    if (!data) throw new Error(`This zip packs ${path} in a way Beluga can't read`);
    if (data.length !== size) throw new Error('This zip is damaged');
    out.push({ path, data, executable: (mode & 0o100) !== 0 });
  }
  return out;
}

/** The files under the folder that has `marker`: the zip's root, or the one folder it is all in (a GitHub download). */
export function underMarker(files: readonly ZipFile[], marker: string): ZipFile[] | undefined {
  if (files.some((f) => f.path === marker)) return [...files];
  const tops = new Set(files.map((f) => f.path.split('/')[0]!));
  const [top] = tops;
  if (tops.size !== 1 || !files.some((f) => f.path === `${top}/${marker}`)) return undefined;
  return files.map((f) => ({ ...f, path: f.path.slice(top!.length + 1) }));
}
