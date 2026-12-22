import { randomUUID } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { readJson, writeJson } from '../net/mesh/files.js';
import { SentId } from '../shared/bring.js';
import { git } from '../workspaces/git.js';
import { belugaHomeDir } from './shares.js';

/**
 * A project sent from a member's computer to a factory (machines/bring-land.ts), known again on both
 * sides without a git remote and never by its name alone: the sender's computer keeps an id for the
 * folder (`sent-projects.json`), the factory keeps which of its projects came as that id, and from
 * whom (`received-projects.json`). Continue On finds the way back with it (worktree-move.ts).
 */

const SentFile = z.object({ v: z.literal(1), projects: z.array(SentId.extend({ path: z.string() })).max(5000) });
type SentEntry = z.infer<typeof SentFile>['projects'][number];

const Received = z.object({ path: z.string(), project: SentId, by: z.string().min(1), origin: z.string().optional() });
export type Received = z.infer<typeof Received>;
const ReceivedFile = z.object({ v: z.literal(1), projects: z.array(Received).max(5000) });

const sentFile = (): string => path.join(belugaHomeDir(), 'sent-projects.json');
const receivedFile = (): string => path.join(belugaHomeDir(), 'received-projects.json');

const real = (p: string): string => {
  try {
    return realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
};

const sentHere = (): readonly SentEntry[] => {
  const parsed = SentFile.safeParse(readJson(sentFile()));
  return parsed.success ? parsed.data.projects : [];
};

/** The first commit of the history a folder is on (one, though merges may have brought others). */
export const rootCommit = async (root: string, timeoutMs = 10_000): Promise<string | undefined> =>
  (await git(root, ['rev-list', '--first-parent', '--max-parents=0', 'HEAD'], timeoutMs)).trim().split('\n').pop() || undefined;

/**
 * The id this computer keeps for the project at `root`. The folder moved: the same id. Another
 * project now in that folder (it starts at another commit): another id.
 */
export function sentIdOf(root: string, first: string): SentId {
  const at = real(root);
  const all = sentHere();
  const found = all.find((e) => e.path === at && e.root === first) ?? all.find((e) => e.root === first && !existsSync(e.path));
  const entry: SentEntry = { id: found?.id ?? randomUUID(), root: first, path: at };
  if (found?.path !== at) writeJson(sentFile(), { v: 1, projects: [...all.filter((e) => e.id !== entry.id && e.path !== at), entry] });
  return { id: entry.id, root: entry.root };
}

/** The project here that was sent as `sent`: by its id, else (sent from another computer of yours) the same name with the same first commit. */
export async function projectSentAs<P extends { readonly name: string; readonly root: string }>(projects: readonly P[], sent: SentId, name: string): Promise<P | undefined> {
  const at = sentHere().find((e) => e.id === sent.id)?.path;
  const mine = at && projects.find((p) => p.root && real(p.root) === at);
  if (mine) return mine;
  for (const p of projects) if (p.root && p.name.toLowerCase() === name.toLowerCase() && (await rootCommit(p.root).catch(() => undefined)) === sent.root) return p;
  return undefined;
}

const receivedHere = (): readonly Received[] => {
  const parsed = ReceivedFile.safeParse(readJson(receivedFile()));
  return parsed.success ? parsed.data.projects : [];
};

/** On a factory: what the project at `root` came as (undefined: nobody sent it). */
export const receivedAt = (root: string): Received | undefined => {
  const at = real(root);
  return receivedHere().find((r) => r.path === at);
};

/** On a factory: where the project member `by` sends as `id` is. Only their own: nobody updates another member's by naming it. */
export const receivedFrom = (by: string, id: string): Received | undefined => receivedHere().find((r) => r.by === by && r.project.id === id && existsSync(r.path));

export function keepReceived(r: Received): void {
  const at = real(r.path);
  writeJson(receivedFile(), { v: 1, projects: [...receivedHere().filter((x) => x.path !== at && existsSync(x.path) && !(x.by === r.by && x.project.id === r.project.id)), { ...r, path: at }] });
}
