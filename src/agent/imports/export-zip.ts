import { constants } from 'node:buffer';
import { type FileHandle, open } from 'node:fs/promises';
import { promisify } from 'node:util';
import { inflateRaw } from 'node:zlib';
import { ExportError } from './messages.js';

/**
 * Reads a few files out of an export's zip, the same on macOS, Windows and Linux (BLG-1967: Windows
 * ships no unzip). An export can be many GB of images around its conversations, so only the zip's
 * list and the files asked for are read, never the whole zip; one over 4 GB (zip64) works too.
 */

const inflate = promisify(inflateRaw);

/** The most one conversations file may hold: it is parsed as one string. */
export const MAX_EXPORT_BYTES = Math.min(512 * 1024 * 1024, constants.MAX_STRING_LENGTH);
/** The most a zip's list of files may take. */
const MAX_LIST_BYTES = 128 * 1024 * 1024;

const END = 0x06054b50;
const END64 = 0x06064b50;
const END64_LOCATOR = 0x07064b50;
const ENTRY = 0x02014b50;
const LOCAL = 0x04034b50;
/** The end record, and the longest comment that can follow it. */
const END_BYTES = 22;
const MAX_COMMENT = 0xffff;
const LOCATOR_BYTES = 20;
/** A size or offset that is in the zip64 field instead. */
const IN_ZIP64 = 0xffffffff;

const TOO_BIG = 'That export is too big to read';
const broken = (): ExportError => new ExportError('That zip couldn’t be opened. It may be damaged or not fully downloaded.');

interface ZipEntry {
  readonly name: string;
  readonly encrypted: boolean;
  readonly method: number;
  readonly packed: number;
  readonly size: number;
  /** Where its local header is. */
  readonly at: number;
}

async function readAt(fh: FileHandle, at: number, length: number): Promise<Buffer> {
  const out = Buffer.alloc(length);
  let done = 0;
  while (done < length) {
    const { bytesRead } = await fh.read(out, done, length - done, at + done);
    if (!bytesRead) throw broken();
    done += bytesRead;
  }
  return out;
}

/** Where the zip's list of files is. */
async function listPlace(fh: FileHandle, fileSize: number): Promise<{ at: number; bytes: number }> {
  const tailAt = Math.max(0, fileSize - END_BYTES - MAX_COMMENT - LOCATOR_BYTES);
  const tail = await readAt(fh, tailAt, fileSize - tailAt);
  let end = tail.length - END_BYTES;
  while (end >= 0 && tail.readUInt32LE(end) !== END) end--;
  if (end < 0) throw broken();
  const locator = end - LOCATOR_BYTES;
  if (locator >= 0 && tail.readUInt32LE(locator) === END64_LOCATOR) {
    const end64 = await readAt(fh, Number(tail.readBigUInt64LE(locator + 8)), 56);
    if (end64.readUInt32LE(0) !== END64) throw broken();
    return { bytes: Number(end64.readBigUInt64LE(40)), at: Number(end64.readBigUInt64LE(48)) };
  }
  return { bytes: tail.readUInt32LE(end + 12), at: tail.readUInt32LE(end + 16) };
}

/** An entry's sizes and place, from its zip64 field where the plain ones have no room for them. */
function zip64Values(extra: Buffer, plain: readonly number[]): number[] {
  if (!plain.includes(IN_ZIP64)) return [...plain];
  for (let i = 0; i + 4 <= extra.length; i += 4 + extra.readUInt16LE(i + 2)) {
    if (extra.readUInt16LE(i) !== 1) continue;
    let at = i + 4;
    // Only the values that didn't fit are there, in this order.
    return plain.map((v) => {
      if (v !== IN_ZIP64) return v;
      at += 8;
      return Number(extra.readBigUInt64LE(at - 8));
    });
  }
  return [...plain];
}

function parseList(list: Buffer): ZipEntry[] {
  const out: ZipEntry[] = [];
  let at = 0;
  while (at + 46 <= list.length && list.readUInt32LE(at) === ENTRY) {
    const nameEnd = at + 46 + list.readUInt16LE(at + 28);
    const extraEnd = nameEnd + list.readUInt16LE(at + 30);
    const [size, packed, local] = zip64Values(list.subarray(nameEnd, extraEnd), [list.readUInt32LE(at + 24), list.readUInt32LE(at + 20), list.readUInt32LE(at + 42)]);
    out.push({
      // Some Windows tools write `\` between folders.
      name: list.toString('utf8', at + 46, nameEnd).replace(/\\/g, '/'),
      encrypted: (list.readUInt16LE(at + 8) & 1) !== 0,
      method: list.readUInt16LE(at + 10),
      packed: packed!,
      size: size!,
      at: local!,
    });
    at = extraEnd + list.readUInt16LE(at + 32);
  }
  return out;
}

async function entryText(fh: FileHandle, entry: ZipEntry): Promise<string> {
  if (entry.encrypted) throw new ExportError('That zip has a password. Unzip it first, then add its conversations file.');
  if (entry.size > MAX_EXPORT_BYTES || entry.packed > MAX_EXPORT_BYTES) throw new ExportError(TOO_BIG);
  const head = await readAt(fh, entry.at, 30);
  if (head.readUInt32LE(0) !== LOCAL) throw broken();
  const body = await readAt(fh, entry.at + 30 + head.readUInt16LE(26) + head.readUInt16LE(28), entry.packed);
  if (entry.method !== 0 && entry.method !== 8) throw new ExportError('That zip is packed in a way Beluga can’t read. Unzip it first, then add its conversations file.');
  // Never more than it said it is.
  const data = entry.method === 0 ? body : await inflate(body, { maxOutputLength: Math.max(1, entry.size) });
  if (data.length !== entry.size) throw broken();
  return data.toString('utf8');
}

/** The text of the files `pick` chooses from the zip's names, in the order it gives them. */
export async function readZipTexts(file: string, pick: (names: readonly string[]) => readonly string[]): Promise<string[]> {
  let fh: FileHandle | undefined;
  try {
    fh = await open(file, 'r');
    const { at, bytes } = await listPlace(fh, (await fh.stat()).size);
    if (bytes > MAX_LIST_BYTES) throw new ExportError(TOO_BIG);
    const entries = new Map(parseList(await readAt(fh, at, bytes)).map((e) => [e.name, e]));
    const out: string[] = [];
    for (const name of pick([...entries.keys()])) out.push(await entryText(fh, entries.get(name)!));
    return out;
  } catch (err) {
    // A number out of range or bytes that don't unpack: the zip is damaged.
    throw err instanceof ExportError ? err : broken();
  } finally {
    await fh?.close();
  }
}
