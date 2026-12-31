import { readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { isSecretPath } from '../core/shares.js';

/**
 * A plugin's folder as a zip for someone else (what `unzip.ts` reads). Its history, an agent's
 * scratch files, links and private files (.env, keys) stay out.
 */

const LEFT_OUT: ReadonlySet<string> = new Set(['.git', '.beluga', '.DS_Store', '__pycache__']);
const MAX_BYTES = 100 * 1024 * 1024;

const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let i = 0; i < 8; i++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
/** (zlib's own came with a later Node 20.) */
const crc32 = (data: Buffer): number => {
  let c = 0xffffffff;
  for (const b of data) c = CRC[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

/** What a plugin's zip is called. */
export const zipName = (id: string, version: string): string => `${id}-${version.replace(/[^\w.-]+/g, '-')}.zip`;

export function packFolder(dir: string, root: string): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let at = 0;
  let count = 0;
  const add = (rel: string, file: string, executable: boolean): void => {
    const data = readFileSync(file);
    const packed = deflateRawSync(data);
    const name = Buffer.from(`${root}/${rel}`);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4);
    // Names are UTF-8.
    head.writeUInt16LE(0x0800, 6);
    head.writeUInt16LE(8, 8);
    head.writeUInt16LE(0x21, 12);
    head.writeUInt32LE(crc32(data), 14);
    head.writeUInt32LE(packed.length, 18);
    head.writeUInt32LE(data.length, 22);
    head.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    // Made on a system with file modes, so an executable stays one.
    entry.writeUInt16LE((3 << 8) | 20, 4);
    head.copy(entry, 6, 4, 30);
    entry.writeUInt32LE(((0o100000 | (executable ? 0o755 : 0o644)) << 16) >>> 0, 38);
    entry.writeUInt32LE(at, 42);
    parts.push(head, name, packed);
    central.push(entry, name);
    at += 30 + name.length + packed.length;
    count++;
    if (at > MAX_BYTES) throw new Error(`This plugin is too big to send: at most ${MAX_BYTES / 1024 / 1024} MB`);
  };
  const walk = (rel: string): void => {
    for (const f of readdirSync(path.join(dir, rel), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (LEFT_OUT.has(f.name)) continue;
      const next = rel ? `${rel}/${f.name}` : f.name;
      const file = path.join(dir, next);
      if (f.isDirectory()) walk(next);
      else if (f.isFile() && !isSecretPath(file, realpathSync(file))) add(next, file, Boolean(statSync(file).mode & 0o111));
    }
  };
  walk('');
  const list = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(count, 8);
  end.writeUInt16LE(count, 10);
  end.writeUInt32LE(list.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, list, end]);
}
