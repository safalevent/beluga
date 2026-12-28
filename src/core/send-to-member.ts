import { mkdtempSync, promises as fs, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { insideFolder } from '../agent/policy.js';
import { type ComputerWant, MAX_SENT_BYTES } from '../shared/computer-ask.js';
import { git, tryGit } from '../workspaces/git.js';
import type { Workspace } from '../workspaces/types.js';
import { onOrigin } from './plans/move-git.js';
import type { Session } from './session.js';
import { isNeverSent, isSecretPath } from './shares.js';

/**
 * What an agent on a factory sends to its member's computer (BLG-1747): its branch, to be pushed
 * with their GitHub, or one file. Packed here, by the daemon, from the chat's own folders; that
 * computer reads it again and asks its person (machines/factory-asks.ts).
 */

const MB = Math.round(MAX_SENT_BYTES / (1024 * 1024));

/** The chat's folders: its worktree (its agent's working folder) first. */
function foldersOf(session: Session, channel: string, project?: string): { readonly tree?: Workspace; readonly dirs: readonly string[] } {
  const manager = session.workspaces?.manager;
  const chat = manager?.find(channel.replace(/^ws:/, ''));
  if (!manager || !chat) return { dirs: [] };
  const trees = chat.kind === 'chat' ? manager.liveWorktreesOf(chat) : [chat];
  const named = session.store.getState().projects.find((p) => p.name.toLowerCase() === project?.toLowerCase());
  const tree = (named && trees.find((t) => t.projectId === named.id)) ?? trees[0];
  return { ...(tree?.branch ? { tree } : {}), dirs: [...trees.map((t) => t.path), chat.path] };
}

export async function branchWant(session: Session, channel: string, project?: string): Promise<ComputerWant> {
  const { tree } = foldersOf(session, channel, project);
  if (!tree) throw new Error('This chat has no worktree, so it has no branch to push.');
  const branch = (await git(tree.path, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
  if (branch === 'HEAD') throw new Error('This worktree is on no branch now. Check one out first.');
  const fresh = Number((await git(tree.path, ['rev-list', '--count', `refs/heads/${branch}`, '--not', '--remotes=origin'])).trim());
  if (!fresh) throw new Error(`Origin has all commits of ${branch} already. Commit first: changes not committed don’t go.`);
  const dir = mkdtempSync(path.join(tmpdir(), 'beluga-branch-'));
  try {
    const file = path.join(dir, 'branch.bundle');
    await git(tree.path, ['bundle', 'create', file, `refs/heads/${branch}`, ...(await onOrigin(tree.path, [branch]))], 120_000);
    if (statSync(file).size > MAX_SENT_BYTES) throw new Error(`The new commits of ${branch} are over ${MB} MB, too much to send this way. Ask the user to sign in to GitHub here, or to continue this chat on their computer.`);
    const there = project ?? session.store.getState().projects.find((p) => p.workspaces.some((w) => w.id === tree.id))?.name;
    return { kind: 'branch', branch, bundle: readFileSync(file).toString('base64'), ...(there ? { project: there } : {}) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function fileWant(session: Session, channel: string, asked: { readonly file: string; readonly project?: string; readonly to?: string }): Promise<ComputerWant> {
  const { dirs } = foldersOf(session, channel);
  const real = await fs.realpath(path.resolve(dirs[0] ?? '/', asked.file)).catch(() => undefined);
  if (!real) throw new Error('There is no such file here.');
  const mine = await Promise.all(dirs.map((d) => fs.realpath(d).catch(() => d)));
  if (!mine.some((d) => insideFolder(d, real))) throw new Error('Only a file of this chat’s own folders goes. Copy it to your scratch folder first.');
  if (isSecretPath(real, real) || isNeverSent(real, real)) throw new Error('That file holds a secret, so it is not sent.');
  const info = await fs.stat(real);
  if (!info.isFile()) throw new Error('Only one file goes at a time. Pack a folder into one first.');
  if (info.size > MAX_SENT_BYTES) throw new Error(`It is over ${MB} MB, too much to send this way. The user can open it from this chat instead.`);
  return { kind: 'save', name: path.basename(real), data: (await fs.readFile(real)).toString('base64'), ...(asked.project ? { project: asked.project } : {}), ...(asked.to ? { to: asked.to } : {}) };
}
