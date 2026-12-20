import { createHash } from 'node:crypto';
import { rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { carriable } from './carried.js';
import { type CmRunner, cmPaths } from './plastic.js';
import { type PendingFile, inside, pendingFiles } from './plastic-tasks.js';

/**
 * Pending work that travels between workspaces through the Plastic server (docs/plastic.md, Sharing):
 * a shelve of the task's own paths, made in the sender's folder and applied in the receiver's as
 * pending changes. The sender's folder keeps its pending list and every file's content: nothing is
 * undone there, and what the add and the shelve turned goes back with `cm undocheckout --keepchanges`.
 * A shelve is on the server where teammates see it, so it is deleted once applied, on a failure or
 * a cancel, and at the next start when a crash left it (found by this Beluga's mark in its comment).
 */

/** This Beluga's mark in its shelves' comments: the computer and its home, hashed, so another computer of the same Plastic user never deletes one. No brackets (cm's `like` reads them as a set). */
export const shelveMark = (home: string): string => `beluga-shelve:${createHash('sha256').update(`${os.hostname()}\n${home}`).digest('hex').slice(0, 12)}`;

/** A task's pending work, shelved. */
export interface Shelved {
  /** sh:<id> on the server; none when nothing was left to shelve. */
  readonly id?: number;
  /** What it holds, for the receiver's checks (a move: its old path gone, its new one there). */
  readonly files: readonly { readonly path: string; readonly gone: boolean }[];
  /** Pending paths that stayed: secrets and `.beluga`. */
  readonly left: readonly string[];
}

/** cm's status lines by their path part (a move's: "100% <from> <to>"), each with its codes ("CH", "CO+CP"). */
export async function rawStatus(cm: CmRunner, dir: string): Promise<Map<string, string>> {
  const lines = new Map<string, string>();
  for (const l of (await cm(dir, ['status', '--machinereadable', '--all'])).split(/\r?\n/)) {
    const m = /^([A-Z]{2}(?:\+[A-Z]{2})*) (.+) (?:True|False) .+$/.exec(l);
    if (m) lines.set(m[2]!, m[1]!);
  }
  return lines;
}

const isDir = (abs: string): boolean => {
  try {
    return statSync(abs).isDirectory();
  } catch {
    return false;
  }
};

/**
 * Shelve `files` (a task's own pending files in the workspace at `dir`) with `comment`. Only named
 * files go, never a folder (a shelve takes a folder whole), a secret or `.beluga` (→ `left`). A new
 * file is added first (`cm add`), its new folders with it.
 */
export async function shelveFiles(cm: CmRunner, dir: string, files: readonly PendingFile[], comment: string): Promise<Shelved> {
  const abs = (rel: string): string => path.join(dir, ...rel.split('/'));
  const going = files.filter((f) => carriable(f.path) && (f.state === 'deleted' || !isDir(abs(f.path))));
  const left = files.filter((f) => !carriable(f.path)).map((f) => f.path);
  if (!going.length) return { files: [], left };
  const before = await rawStatus(cm, dir);
  let id = 0;
  try {
    const fresh = going.filter((f) => f.state === 'untracked');
    if (fresh.length) {
      const list = cmPaths(fresh.map((f) => abs(f.path)));
      await cm(dir, ['add', ...list.args], list.input);
    }
    const list = cmPaths(going.map((f) => abs(f.path)));
    // --all: changed, moved and deleted files without a checkout; --dependencies: a new file's new folder.
    const out = await cm(dir, ['shelveset', 'create', ...list.args, '--all', '--dependencies', `-c=${comment}`, '--summaryformat'], list.input);
    id = Number(/\bsh:(\d+)/.exec(out)?.[1] ?? 0);
    if (!id) throw new Error(`cm made no shelve (${out.trim().slice(0, 200)})`);
  } finally {
    try {
      await putBack(cm, dir, before);
    } catch (err) {
      // The files' states didn't go back (their content did not change): said, instead of handing a shelve on.
      if (id) await dropShelve(cm, dir, id);
      throw err;
    }
  }
  return { id, left, files: going.flatMap((f) => [...(f.from ? [{ path: f.from, gone: true }] : []), { path: f.path, gone: f.state === 'deleted' }]) };
}

/** What the add and the shelve turned (a new file added, a changed one checked out, a deleted one marked) goes back as it was, its content untouched. */
export async function putBack(cm: CmRunner, dir: string, before: ReadonlyMap<string, string>): Promise<void> {
  const turned = [...(await rawStatus(cm, dir))].filter(([p, codes]) => !/^\d+% /.test(p) && before.has(p) && before.get(p) !== codes).map(([p]) => p);
  if (!turned.length) return;
  const list = cmPaths(turned);
  await cm(dir, ['undocheckout', ...list.args, '--keepchanges'], list.input);
}

/**
 * Lay shelve `id` in the workspace at `dir` as pending changes, nothing checked out (so no lock is
 * taken). Throws cm's words (no access, a clash). With `holds` (the shelve's paths, none of them
 * pending in `dir` now), a failed apply first takes back what it laid of them: cm undo, a new file
 * deleted. Any other pending file is never touched.
 */
export async function applyShelve(cm: CmRunner, dir: string, id: number, holds?: readonly string[]): Promise<void> {
  const before = holds && new Set((await pendingFiles(cm, dir)).map((f) => f.path));
  try {
    await cm(dir, ['shelveset', 'apply', `sh:${id}`, '--dontcheckout']);
  } catch (err) {
    if (before) {
      await takeBack(cm, dir, before, new Set(holds)).catch((e: unknown) => console.warn(`[plastic] a failed apply of sh:${id} left files in ${dir}: ${e instanceof Error ? e.message : String(e)}`));
    }
    throw err;
  }
}

/** A failed apply's files in `dir` (pending now, not in `before`, one of `holds`) back to what Plastic has. */
async function takeBack(cm: CmRunner, dir: string, before: ReadonlySet<string>, holds: ReadonlySet<string>): Promise<void> {
  const laid = (await pendingFiles(cm, dir)).filter((f) => !before.has(f.path) && (holds.has(f.path) || (f.from !== undefined && holds.has(f.from))));
  const undo = laid.filter((f) => f.state !== 'untracked').map((f) => path.join(dir, ...f.path.split('/')));
  if (undo.length) {
    const list = cmPaths(undo);
    await cm(dir, ['undo', ...list.args], list.input);
  }
  // A file Plastic doesn't have stays on disk after cm undo (private): it was the apply's, so it goes.
  for (const f of laid.filter((x) => x.state === 'untracked' || x.state === 'added')) {
    const at = inside(dir, f.path);
    if (at) rmSync(at, { recursive: true, force: true });
  }
}

/** Delete shelve `id` (run in a workspace of its repository). One that can't go now is found by its mark at the next start. */
export async function dropShelve(cm: CmRunner, dir: string, id: number): Promise<void> {
  await cm(dir, ['shelveset', 'delete', `sh:${id}`]).catch((err: unknown) => console.warn(`[plastic] shelve sh:${id} not deleted: ${err instanceof Error ? err.message : String(err)}`));
}

/** Shelves of yours with this Beluga's `mark` that a crash left, deleted. → their ids. */
export async function dropLeftShelves(cm: CmRunner, dir: string, mark: string): Promise<number[]> {
  const out = await cm(dir, ['find', 'shelve', `where owner='me' and comment like '%${mark}%'`, '--format={shelveid}', '--nototal']);
  const ids = out.split(/\s+/).map(Number).filter((n) => Number.isInteger(n) && n > 0);
  for (const id of ids) await dropShelve(cm, dir, id);
  return ids;
}

/** A changeset's GUID: the same on every replica, where its number is not. */
export const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Changeset `cs`'s GUID, to send beside its number (undefined when cm can't say). */
export async function changesetGuid(cm: CmRunner, dir: string, cs: number): Promise<string | undefined> {
  const out = await cm(dir, ['find', 'changeset', `where changesetid=${cs}`, '--format={guid}', '--nototal']).catch(() => '');
  return out.split(/\s+/).find((s) => GUID.test(s));
}

/** The changeset a package names, as this server numbers it: by its GUID first, its number only when the package has none. A GUID this server doesn't have is never taken by number. */
export async function changesetHere(cm: CmRunner, dir: string, at: { readonly cs: number; readonly guid?: string | undefined }): Promise<number> {
  if (at.guid === undefined) return at.cs;
  if (!GUID.test(at.guid)) throw new Error('That changeset’s GUID isn’t one');
  const n = Number((await cm(dir, ['find', 'changeset', `where guid='${at.guid}'`, '--format={changesetid}', '--nototal'])).trim().split(/\s+/)[0] || NaN);
  if (!Number.isInteger(n)) throw new Error(`Changeset ${at.guid} (cs:${at.cs} where it comes from) isn’t on this Plastic server yet: let the repository replicate or sync here, then try again`);
  return n;
}
