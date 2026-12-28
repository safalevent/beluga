import type { SocketClient } from '@beluga/ipc/socket-client.js';
import { showUndo, undoMark } from './undo.js';

/**
 * Undo of what puts chats away, on the computer (`client`) that has them: a settle, a Remind Me
 * Later (the daemon knows where each chat sat: triage.undo) and an archive (workspaces.restore).
 */

export const MOVED = 'Something changed there since, so it stays where it is.';

/** What a settle or a Remind Me Later answered, by the chat's channel. An older Beluga there answers nothing, and can't undo. */
export type PutAway = ReadonlyMap<string, unknown>;

/** Offer Undo for chats you just settled or put off. `then` runs once they are back; `home`: the window's own client, to say what went wrong. */
export function offerPutBack(client: SocketClient, put: PutAway, text: string, opts: { readonly home?: SocketClient; readonly then?: () => void } = {}): void {
  const home = opts.home ?? client;
  const changes = [...put].flatMap(([channel, change]) => (typeof change === 'number' ? [{ channel, change }] : []));
  if (!changes.length) return;
  const undo = async (): Promise<void> => {
    const done = await Promise.allSettled(changes.map((c) => client.api.triage.undo(c.channel, c.change)));
    const failed = done.find((d) => d.status === 'rejected');
    if (failed) say(home, failed.reason, 'error');
    else if (done.some((d) => d.status === 'fulfilled' && d.value === true)) opts.then?.();
    else say(home, MOVED, 'warn');
  };
  showUndo(text, () => void undo(), { bar: true });
}

/** Offer Undo for what you just archived. One chat opens again, as with Restore; several come back without moving you. */
export function offerRestore(client: SocketClient, ids: readonly string[], text: string, since?: number): void {
  const undo = async (): Promise<void> => {
    for (const id of ids) {
      // One that can't come back leaves the others to.
      await client.api.workspaces.restore(id, { undo: true, stay: ids.length > 1 }).catch((err: unknown) => say(client, err, 'error'));
    }
  };
  showUndo(text, () => void undo(), { bar: true, since });
}

/** The bar's words: the one's name, or how many. */
export const archivedWords = (what: string | number): string => `Archived ${typeof what === 'string' ? what : what === 1 ? 'a chat' : `${what} worktrees`}`;

/**
 * Every archive you ask `client` for, from any button or menu, offers Undo once it's done (the
 * daemon's "Archived…" toast carries it). → stop.
 */
export function followArchives(client: SocketClient): () => void {
  const asked = new Map<string, number>();
  const offCalls = client.onCall((method, args, done) => {
    const id = args[0];
    if (method !== 'workspaces.archive' || typeof id !== 'string') return;
    asked.set(id, undoMark());
    const forget = (): void => void asked.delete(id);
    void done.then(forget, forget);
  });
  let last = client.store.getState().toast;
  const offToasts = client.store.subscribe(() => {
    const { toast, projects } = client.store.getState();
    if (toast === last) return;
    last = toast;
    if (toast?.undo?.kind !== 'restore_ws') return;
    const { id } = toast.undo;
    const name = projects.flatMap((p) => p.workspaces).find((w) => w.id === id)?.name;
    offerRestore(client, [id], archivedWords(name ?? 1), asked.get(id));
  });
  return () => {
    offCalls();
    offToasts();
  };
}

const say = (client: SocketClient, what: unknown, level: 'error' | 'warn'): void => client.store.dispatch({ type: 'toast', text: what instanceof Error ? what.message : String(what), level });
