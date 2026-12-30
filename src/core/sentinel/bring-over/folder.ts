import { constants, promises as fs } from 'node:fs';
import path from 'node:path';
import { isSecretPath } from '../../shares.js';

/**
 * One picked folder, read with care: names are listed, and a file is opened only by name, inside this
 * folder and through no link. What is a secret by its name or its place is never opened.
 */

/** Names listed in one folder, at most. */
const LISTED = 1_000;
/** All that is read of one folder, at most. */
const READ_ALL = 4 * 1024 * 1024;

export interface Entry {
  readonly name: string;
  readonly is: 'file' | 'folder' | 'link' | 'other';
}

/** Names that say keys, sign-ins or conversations are in there, beside what isSecretPath knows. */
const PRIVATE_NAME = /(?:^|[^a-z])(?:auth|oauth|tokens?|secrets?|credentials?|passwords?|passwd|cookies?|sessions?|api[-_ ]?keys?|private[-_ ]?keys?|wallet|pairing)(?:$|[^a-z])|\.(?:sqlite3?|db|jsonl|kdbx|key)(?:$|[-.])/i;
export const namesPrivate = (name: string): boolean => PRIVATE_NAME.test(name) || isSecretPath(name);

export class BotFolder {
  private left = READ_ALL;

  private constructor(readonly root: string) {}

  /** `dir` as it really is. One that keeps secrets is refused. */
  static async open(dir: string): Promise<BotFolder> {
    if (!path.isAbsolute(dir)) throw new Error('Pick a folder');
    const root = await fs.realpath(dir).catch(() => undefined);
    if (!root || !(await fs.stat(root)).isDirectory()) throw new Error('That folder isn’t there any more');
    if (isSecretPath(root, root)) throw new Error('That folder keeps secrets, so Beluga doesn’t open it');
    return new BotFolder(root);
  }

  /** What is in one of its folders ('' is itself), by name. A folder that can't be listed is empty. */
  async list(rel: string): Promise<readonly Entry[]> {
    const real = await this.inside(rel);
    if (!real) return [];
    const all = await fs.readdir(real, { withFileTypes: true }).catch(() => []);
    return all
      .map((e): Entry => ({ name: e.name, is: e.isSymbolicLink() ? 'link' : e.isDirectory() ? 'folder' : e.isFile() ? 'file' : 'other' }))
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, LISTED);
  }

  /** A text in it, `most` bytes at most. Undefined: a secret, a link, not a text, or not there. */
  async read(rel: string, most: number): Promise<{ readonly text: string; readonly cut: boolean } | undefined> {
    if (rel.split('/').some(namesPrivate)) return undefined;
    const real = await this.inside(rel);
    if (!real) return undefined;
    // Never through a link put there since, and never waiting on a pipe.
    const file = await fs.open(real, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)).catch(() => undefined);
    if (!file) return undefined;
    try {
      const stat = await file.stat();
      const size = Math.min(stat.size, most, this.left);
      if (!stat.isFile() || size <= 0 || (await this.inside(rel)) !== real) return undefined;
      const { buffer, bytesRead } = await file.read(Buffer.alloc(size), 0, size, 0);
      this.left -= bytesRead;
      const bytes = buffer.subarray(0, bytesRead);
      if (bytes.includes(0)) return undefined;
      const cut = stat.size > bytesRead;
      // A letter cut in the middle at the end is dropped, not shown broken.
      return { text: new TextDecoder('utf-8').decode(bytes, { stream: cut }), cut };
    } catch {
      return undefined;
    } finally {
      await file.close().catch(() => undefined);
    }
  }

  /** Where it really is, when no part of the way is a link and nothing on it is a secret. */
  private async inside(rel: string): Promise<string | undefined> {
    const at = path.join(this.root, ...rel.split('/').filter(Boolean));
    const real = await fs.realpath(at).catch(() => undefined);
    return real === at && (rel === '' || real.startsWith(this.root + path.sep)) && !isSecretPath(at, real) ? real : undefined;
  }
}
