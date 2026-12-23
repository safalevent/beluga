import { statSync } from 'node:fs';
import path from 'node:path';
import { mainWritesLines, mayWrite } from '../agent/main-writes.js';
import { git, tryGit } from '../workspaces/git.js';
import { changedFiles } from '../workspaces/land.js';
import type { Workspace } from '../workspaces/types.js';
import type { Store } from './store.js';

/** A main folder as it was: its commit, and its uncommitted files with when each last changed. */
export interface MainState {
  readonly head: string;
  readonly dirty: ReadonlyMap<string, string>;
}

export async function mainState(root: string): Promise<MainState> {
  const head = (await tryGit(root, ['rev-parse', 'HEAD']))?.trim() ?? '';
  const files = changedFiles(await git(root, ['--no-optional-locks', 'status', '--porcelain', '-z', '--untracked-files=all']));
  const stamp = (file: string): string => {
    const at = statSync(path.join(root, file), { throwIfNoEntry: false });
    return at ? `${at.mtimeMs} ${at.size}` : 'gone';
  };
  return { head, dirty: new Map(files.map((f) => [f, stamp(f)])) };
}

/** The files that changed in `root` since `before`, committed or not. Files git ignores aren't seen. */
export async function changedSince(root: string, before: MainState): Promise<string[]> {
  const now = await mainState(root);
  const committed = before.head && now.head !== before.head ? (await git(root, ['--no-optional-locks', 'diff', '--name-only', '--no-renames', '-z', before.head, now.head])).split('\0').filter(Boolean) : [];
  const files = new Set([...before.dirty.keys(), ...now.dirty.keys()].filter((f) => before.dirty.get(f) !== now.dirty.get(f)));
  return [...new Set([...committed, ...files])];
}

export interface MainWritersDeps {
  readonly store: Pick<Store, 'getState' | 'subscribe'>;
  /** The chats that may change something in a main folder (WorkspaceRecord.mainWrites), not archived. */
  readonly chats: () => readonly Workspace[];
  readonly working: (id: string) => boolean;
  /** Its turn changed files it was not approved for (or someone else did meanwhile: nobody can tell them apart). */
  readonly strayed: (chat: Workspace, files: readonly string[]) => void;
}

/**
 * The turns of chats that write in a main folder. While one goes, nothing lands or merges there: a
 * merge sets the folder's uncommitted files aside and back, under the agent's hands. At its end,
 * what changed outside its approved places is said: a command's own changes can't be known before.
 */
export class MainWriters {
  private log: unknown;
  private readonly open = new Map<string, Promise<MainState | undefined>>();
  private readonly closing = new Set<string>();
  private waiting: Array<() => void> = [];
  private readonly unsubscribe: () => void;

  constructor(private readonly deps: MainWritersDeps) {
    this.unsubscribe = deps.store.subscribe(() => {
      const { log } = deps.store.getState();
      if (log === this.log) return;
      this.log = log;
      this.follow();
    });
  }

  stop(): void {
    this.unsubscribe();
    this.release();
  }

  /** The chat writing in main folder `root` now. */
  writer(root: string): Workspace | undefined {
    return this.deps.chats().find((c) => c.projectRoot === root && (this.open.has(c.id) || this.deps.working(c.id)));
  }

  /** Once no chat writes in `root`. `wait`: told the first one it waits for. */
  async free(root: string, wait?: (chat: Workspace) => void): Promise<void> {
    for (let chat = this.writer(root), said = false; chat; chat = this.writer(root), said = true) {
      if (!said) wait?.(chat);
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    }
  }

  private release(): void {
    for (const go of this.waiting.splice(0)) go();
  }

  private follow(): void {
    const working = new Map(this.deps.chats().filter((c) => this.deps.working(c.id)).map((c) => [c.id, c]));
    for (const [id, chat] of working) if (!this.open.has(id)) this.open.set(id, mainState(chat.projectRoot).catch(() => undefined));
    for (const id of this.open.keys()) if (!working.has(id) && !this.closing.has(id)) void this.close(id);
  }

  private async close(id: string): Promise<void> {
    this.closing.add(id);
    try {
      const chat = this.deps.chats().find((c) => c.id === id);
      const before = await this.open.get(id);
      const files = chat && before ? await changedSince(chat.projectRoot, before) : [];
      const stray = chat ? files.filter((f) => !mayWrite(chat.mainWrites!, path.join(chat.projectRoot, f))) : [];
      if (chat && stray.length) this.deps.strayed(chat, stray);
    } catch (err) {
      console.warn(`[main folder] couldn’t check what a chat changed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.closing.delete(id);
      this.open.delete(id);
      this.release();
      this.follow();
    }
  }
}

/** The line in its chat that says what it may change. */
export function mainWritesText(chat: Pick<Workspace, 'projectRoot' | 'mainWrites'>): string {
  const { paths, commands } = mainWritesLines(chat.projectRoot, chat.mainWrites!);
  return `This chat may change these in the main folder: ${paths.join(', ')}.${commands.length ? ` It may run: ${commands.join(' · ')}.` : ''} Archive it to end that.`;
}
