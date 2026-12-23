import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { lstat, readdir } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { belugaHome } from '../../../core/home.js';

/**
 * The ids of the Claude in Chrome extensions running on this computer. Each one keeps a socket here
 * (its native messaging host), and says its id when asked `get_bridge_identity`. Nothing else is
 * asked of it, and no Chrome profile is read. Older extensions don't answer: then no id is known.
 */

const ANSWER_MS = 800;
const MAX_BYTES = 64 * 1024;
/** A computer has a few Chrome profiles with the extension, not dozens. */
const KEEP = 16;
const ID = /^[A-Za-z0-9-]{1,64}$/;

const bridgeName = (): string => `claude-mcp-browser-bridge-${os.userInfo().username}`;

export async function localChromeIds(dir = path.join('/tmp', bridgeName())): Promise<readonly string[]> {
  const ids = await Promise.all((await sockets(dir)).map(identityAt));
  return [...new Set(ids.filter((id): id is string => id !== undefined))];
}

/** The sockets, only in a folder that is this user's alone (/tmp is everybody's). */
async function sockets(dir: string): Promise<string[]> {
  if (process.platform === 'win32') return [`\\\\.\\pipe\\${bridgeName()}`];
  try {
    const at = await lstat(dir);
    if (!at.isDirectory() || at.uid !== process.getuid?.() || (at.mode & 0o077) !== 0) return [];
    return (await readdir(dir)).filter((f) => f.endsWith('.sock')).map((f) => path.join(dir, f));
  } catch {
    return []; // no Chrome with the extension has run here
  }
}

/** One question and one answer, each a length (4 bytes, little-endian) and JSON. */
function identityAt(socket: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    let got = Buffer.alloc(0);
    const conn = net.connect(socket);
    const done = (id?: string): void => {
      clearTimeout(timer);
      conn.destroy();
      resolve(id);
    };
    const timer = setTimeout(() => done(), ANSWER_MS);
    conn.on('error', () => done());
    conn.on('close', () => done());
    conn.on('connect', () => {
      const ask = Buffer.from(JSON.stringify({ method: 'get_bridge_identity', params: {} }));
      const size = Buffer.alloc(4);
      size.writeUInt32LE(ask.length);
      conn.write(Buffer.concat([size, ask]));
    });
    conn.on('data', (chunk: Buffer) => {
      got = Buffer.concat([got, chunk]);
      if (got.length > MAX_BYTES) return done();
      if (got.length < 4 || got.length < 4 + got.readUInt32LE(0)) return;
      done(idIn(got.subarray(4, 4 + got.readUInt32LE(0)).toString('utf8')));
    });
  });
}

function idIn(text: string): string | undefined {
  try {
    const id = (JSON.parse(text) as { result?: { bridge_device_id?: unknown } }).result?.bridge_device_id;
    return typeof id === 'string' && ID.test(id) ? id : undefined;
  } catch {
    return undefined;
  }
}

/**
 * This computer's Chromes: those running now first, then those seen here before. A closed Chrome
 * says nothing, and without its id the other computer's Chrome could be taken for this one's.
 */
export class LocalChromes {
  private seen: readonly string[];

  constructor(
    private readonly file: string = path.join(belugaHome(), 'chrome-here.json'),
    private readonly live: () => Promise<readonly string[]> = () => localChromeIds(),
  ) {
    this.seen = load(file);
  }

  async ids(): Promise<readonly string[]> {
    const now = await this.live();
    const all = [...new Set([...now, ...this.seen])].slice(0, KEEP);
    if (now.some((id) => !this.seen.includes(id))) this.save(all);
    this.seen = all;
    return all;
  }

  private save(ids: readonly string[]): void {
    try {
      mkdirSync(path.dirname(this.file), { recursive: true });
      writeFileSync(this.file, `${JSON.stringify(ids)}\n`, { mode: 0o600 });
    } catch {
      // Not saved: they still hold until Beluga quits.
    }
  }
}

function load(file: string): readonly string[] {
  try {
    const parsed = z.array(z.string().regex(ID)).safeParse(JSON.parse(readFileSync(file, 'utf8')));
    return parsed.success ? parsed.data : [];
  } catch {
    return [];
  }
}

let shared: LocalChromes | undefined;
export const localChromes = (): LocalChromes => (shared ??= new LocalChromes());
