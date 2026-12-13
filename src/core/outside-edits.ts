/**
 * Edits outside the shared folders (BLG-1244). A request that reaches only your shared folders (a
 * friend's, an external agent's below Full trust) used to be refused there, so all Claude could say
 * was "share the folder". Now you're asked: Allow once, Always for that folder, or Deny. Always is
 * one requester and one folder (the git repository the file is in, else its own folder), until
 * Beluga quits, as Always for a project is: one click never gives a friend lasting write access.
 */
import { existsSync } from 'node:fs';
import path from 'node:path';
import { insideFolder } from '../agent/policy.js';
import { realOf } from './shares.js';

/** The folder an Always covers: the nearest folder above the file with a .git, else the file's own folder. */
export function editFolderOf(file: string, exists: (p: string) => boolean = existsSync): string {
  const start = path.dirname(path.resolve(file));
  for (let dir = start; ; dir = path.dirname(dir)) {
    if (exists(path.join(dir, '.git'))) return dir;
    if (path.dirname(dir) === dir) return start;
  }
}

/** The card's title: who wants it, which file, and where. */
export function outsideEditTitle(wants: string, file: string, folder: string): string {
  return `${wants} edit ${path.basename(file)} in ${folderName(folder)}, outside your shared folders`;
}

/** The folder as the card names it, and its Always button: "Always allow for <name>". */
export const folderName = (folder: string): string => path.basename(folder) || folder;

/** The folders each requester may edit in without asking again (this run of Beluga only). */
export class OutsideGrants {
  private readonly granted = new Map<string, readonly string[]>();

  allows(requester: string, file: string): boolean {
    const real = realOf(path.resolve(file));
    return (this.granted.get(requester) ?? []).some((folder) => insideFolder(folder, real));
  }

  grant(requester: string, folder: string): void {
    const real = realOf(path.resolve(folder));
    const had = this.granted.get(requester) ?? [];
    if (!had.includes(real)) this.granted.set(requester, [...had, real]);
  }
}
