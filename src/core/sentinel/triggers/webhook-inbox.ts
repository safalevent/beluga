import { randomBytes } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, writeSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { TriggerEvent } from './types.js';

/**
 * Posts a webhook whale accepted and hasn't started a run for yet (docs/sentinel.md §1, webhook):
 * one file each in ~/.beluga/sentinel/posts, readable only by you, on the disk before the post is
 * answered. A crash or a restart starts them then. Full, a post is refused so its sender tries again.
 */

export const POSTS_MAX = 200;
export const POSTS_PER_WHALE = 100;
const BYTES_MAX = 16 * 1024 * 1024;
const KEEP_MS = 7 * 86_400_000;

const SavedPost = z.object({ sentinelId: z.string().regex(/^[\w-]{1,80}$/), at: z.number(), event: z.object({ summary: z.string(), payload: z.unknown() }) });

export interface KeptPost {
  readonly id: string;
  readonly sentinelId: string;
  readonly at: number;
  readonly event: TriggerEvent;
  readonly bytes: number;
}

export class PostInbox {
  private readonly dir: string | undefined;
  private readonly posts = new Map<string, KeptPost>();

  constructor(home: string | null, private readonly now: () => number) {
    this.dir = home ? path.join(home, 'sentinel', 'posts') : undefined;
    this.load();
  }

  /** On the disk when this returns; throws when it is full or can't be written. */
  keep(sentinelId: string, event: TriggerEvent): KeptPost {
    const at = this.now();
    const text = JSON.stringify({ sentinelId, at, event });
    const bytes = Buffer.byteLength(text);
    const all = this.all();
    if (all.length >= POSTS_MAX || all.filter((p) => p.sentinelId === sentinelId).length >= POSTS_PER_WHALE || all.reduce((n, p) => n + p.bytes, bytes) > BYTES_MAX) throw new Error('too many posts wait already');
    const id = `post_${at.toString(36)}_${randomBytes(6).toString('hex')}`;
    if (this.dir) this.write(this.dir, id, text);
    const post: KeptPost = { id, sentinelId, at, event, bytes };
    this.posts.set(id, post);
    return post;
  }

  /** Oldest first. */
  all(): KeptPost[] {
    return [...this.posts.values()];
  }

  /** Their run started (or never will). */
  done(ids: readonly string[]): void {
    for (const id of ids) {
      if (this.posts.delete(id) && this.dir) rmSync(this.fileOf(this.dir, id), { force: true });
    }
  }

  forget(sentinelId: string): void {
    this.done(this.all().filter((p) => p.sentinelId === sentinelId).map((p) => p.id));
  }

  private fileOf = (dir: string, id: string): string => path.join(dir, `${id}.json`);

  private write(dir: string, id: string, text: string): void {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = path.join(dir, `${id}.tmp`);
    try {
      const fd = openSync(tmp, 'wx', 0o600);
      try {
        writeSync(fd, text);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(tmp, this.fileOf(dir, id));
    } catch (err) {
      rmSync(tmp, { force: true });
      throw err;
    }
  }

  private load(): void {
    if (!this.dir || !existsSync(this.dir)) return;
    const found = readdirSync(this.dir).flatMap((name): KeptPost[] => {
      const file = path.join(this.dir!, name);
      const post = name.endsWith('.json') ? readPost(file, name.slice(0, -5)) : undefined;
      if (post && this.now() - post.at < KEEP_MS) return [post];
      rmSync(file, { force: true, recursive: true });
      return [];
    });
    for (const post of found.sort((a, b) => a.at - b.at)) this.posts.set(post.id, post);
  }
}

function readPost(file: string, id: string): KeptPost | undefined {
  try {
    const text = readFileSync(file, 'utf8');
    const { sentinelId, at, event } = SavedPost.parse(JSON.parse(text));
    return { id, sentinelId, at, event, bytes: Buffer.byteLength(text) };
  } catch {
    return undefined;
  }
}
