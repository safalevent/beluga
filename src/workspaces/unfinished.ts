import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/**
 * Task folders being made, kept on disk until their record is saved (B22-71): a Beluga stopped in
 * between (a move cut short, a quit during a create) leaves a folder, and a Plastic workspace or git
 * worktree on the task's branch, that no record knows. The next start removes each one listed, but
 * never a git worktree: takeHalfMade picks that one up again when its plan or task goes on.
 */
export class UnfinishedFolders {
  private dirs: Set<string>;

  constructor(private readonly file: string) {
    this.dirs = new Set(read(file));
  }

  start(dir: string): void {
    if (this.dirs.has(dir)) return;
    this.dirs.add(dir);
    this.write();
  }

  done(dir: string): void {
    if (this.dirs.delete(dir)) this.write();
  }

  /**
   * Once a run: each listed folder no record has and nothing is making now goes (`remove` takes its
   * workspace or worktree away too). → the folders removed.
   */
  async sweep(known: (dir: string) => boolean, making: (dir: string) => boolean, remove: (dir: string) => Promise<void>): Promise<string[]> {
    const gone: string[] = [];
    for (const dir of [...this.dirs]) {
      if (making(dir)) continue;
      if (!known(dir) && existsSync(dir)) {
        try {
          await remove(dir);
          gone.push(dir);
        } catch (err) {
          console.warn(`[workspaces] couldn't remove the unfinished task folder ${dir}:`, err);
          continue;
        }
      }
      this.done(dir);
    }
    return gone;
  }

  private write(): void {
    try {
      mkdirSync(path.dirname(this.file), { recursive: true });
      writeFileSync(this.file, JSON.stringify([...this.dirs]));
    } catch {
      // Unwritable home: a stop mid-create leaves its folder, as before.
    }
  }
}

function read(file: string): string[] {
  try {
    const list = JSON.parse(readFileSync(file, 'utf8')) as unknown;
    return Array.isArray(list) ? list.filter((d): d is string => typeof d === 'string') : [];
  } catch {
    return [];
  }
}
