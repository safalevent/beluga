import path from 'node:path';

/** Where a worktree on a drive of its own can keep its archive (Windows): beside that drive's workspaces folder. */
export interface DriveArchives {
  readonly dir: string;
  /** "E:\\" */
  readonly drive: string;
}

/**
 * The archives folder of a worktree's own drive; undefined when it's on the drive Beluga's archives
 * (`main`) are on, or off Windows. Kept there, an archive on a Dev Drive is a clone: no copy between
 * drives, and no space of its own.
 */
export function driveArchives(worktree: string, main: string, platform: NodeJS.Platform = process.platform): DriveArchives | undefined {
  if (platform !== 'win32') return undefined;
  const root = (p: string): string => path.win32.parse(path.win32.resolve(p)).root;
  const drive = root(worktree);
  if (!/^[a-z]:\\$/i.test(drive) || drive.toLowerCase() === root(main).toLowerCase()) return undefined;
  return { dir: path.win32.join(drive, '.beluga', 'archives'), drive };
}
