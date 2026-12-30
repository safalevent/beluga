import { attachAtBoot } from '../../shared/dev-drive.js';
import { formatBytes } from '../../shared/format.js';

/**
 * What the assistant is asked when you pick Do It with it in What's a Dev Drive? (BLG-1069): make a
 * Dev Drive and move a project onto it, with you, step by step. Everything Beluga learned about
 * doing it safely is in here: the way that works on every Windows 11 edition, the order that never
 * risks the project, and what to check and say. Pure: the words only.
 */

export interface DevDriveFacts {
  /** The project's name in Beluga, and the folder Beluga (and everything else) knows it by. */
  readonly name: string;
  readonly root: string;
  /** What git tracks, and what else the main folder holds (once measured). */
  readonly trackedBytes: number;
  readonly ignoredBytes?: number;
  /** Free space on the drive the project is on ("C:\\"), and that drive. */
  readonly freeBytes: number;
  readonly drive: string;
  /** Worktrees Beluga made for it (they keep working after the move). */
  readonly worktrees: number;
  /** A Plastic workspace (no git): its tasks are Plastic workspaces, and it is checked with cm. */
  readonly plastic?: boolean;
  /** A Dev Drive that is already there with room ("E:\\"): the move goes there, none is made. */
  readonly devDrive?: string;
}

/** The short line you see in the chat; Your PC gets the whole brief. */
export const devDriveLine = (name: string): string => `Set up a Dev Drive and move ${name} onto it`;

export function devDriveBrief(f: DevDriveFacts): string {
  const size = f.trackedBytes + (f.ignoredBytes ?? 0);
  const sizeWords = f.plastic ? (f.trackedBytes ? `about ${formatBytes(f.trackedBytes)}` : 'not measured yet: measure the folder first') : f.ignoredBytes !== undefined ? `about ${formatBytes(size)} (${formatBytes(f.trackedBytes)} tracked by git, ${formatBytes(f.ignoredBytes)} more it ignores)` : `at least ${formatBytes(f.trackedBytes)} (what git tracks; what it ignores isn't measured yet: measure the folder first)`;
  return [
    `I want worktrees of my project ${f.name} to be instant in Beluga. Please set up a Windows Dev Drive and move the project onto it, with me, one step at a time.`,
    '',
    '## Why',
    `Beluga makes a ${f.plastic ? 'Plastic workspace' : 'worktree'} per task. On a normal drive (NTFS) each one is a whole new copy of ${f.name}. A Dev Drive is formatted with ReFS, where Windows' own file copy shares the blocks two copies have in common (block cloning), so Beluga's worktrees become instant and take almost no space. Beluga notices by itself once the project's real folder is on a Dev Drive: nothing to set in Beluga afterwards.`,
    '',
    '## What we know',
    `- The project: ${f.root} (${sizeWords}). Beluga has ${f.worktrees} worktree${f.worktrees === 1 ? '' : 's'} of it, which keep working after the move.`,
    // 0: not measured (a Plastic project has no git weight), so not said.
    ...(f.freeBytes ? [`- Free on ${f.drive}: ${formatBytes(f.freeBytes)}.`] : []),
    ...(f.devDrive ? [`- There is a Dev Drive already: ${f.devDrive.slice(0, 2)}, with room for the project. Use it: don't make another.`] : []),
    '',
    '## Rules (these protect my project and my disks)',
    '- Tell me in one or two plain sentences what each step does before you run it, and wait for my go-ahead before steps 2, 3 and 5.',
    '- Never format, partition or change any disk or volume other than the new virtual disk this makes. Never use `clean` in diskpart.',
    `- Never delete, move or change anything inside ${f.root} until the copy has been checked. The original is only ever renamed (on its own drive) and later sent to the Recycle Bin, never deleted outright.`,
    '- If any step fails, put everything back the way it was before the step, then tell me what happened.',
    '- Administrator rights: run only the commands that need them elevated (one elevated PowerShell for step 2), so Windows asks me once.',
    '',
    '## Steps',
    `1. **Check.** Windows 11 22H2 or later with build 22621.2338+ (\`[System.Environment]::OSVersion\` and the UBR in \`HKLM:\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\`); Windows 10 has no Dev Drives, so stop there and tell me. Measure the project folder (with \`robocopy /L\` or \`Get-ChildItem -Recurse\`) and check the drive has room for a copy of it plus 10 GB (the Dev Drive is a file on the same disk, so the copy needs the space until the original is in the Recycle Bin and I empty it). Ask me to close anything that has the project open (its game engine, editor, terminals in it) and to make sure no Beluga agent is working in it or in a worktree of it (${f.plastic ? 'its workspace is what their check-ins start from' : 'their commits land in its `.git`'}).`,
    f.devDrive ? `2. **Use the Dev Drive ${f.devDrive.slice(0, 2)}.** Check with \`fsutil devdrv query ${f.devDrive.slice(0, 2)}\` that it is a trusted Dev Drive and has room for the copy. Skip step 3 if it's mounted at startup already.` : `2. **Make the Dev Drive** (elevated). Do not use New-VHD: it needs Hyper-V, which Windows 11 Home doesn't have. Use diskpart with a script file: \`create vdisk file="${f.drive}Beluga\\DevDrive.vhdx" maximum=<MB> type=expandable\`, \`select vdisk file=...\`, \`attach vdisk\`, \`convert gpt\`, \`create partition primary\`, \`assign\`. Make it at least 50 GB (Windows' minimum for a Dev Drive) and about three times the project, but not more than the free space minus 10 GB; it's expandable, so it only takes what's written. Then \`Format-Volume -DriveLetter <letter> -DevDrive -NewFileSystemLabel "Beluga Dev Drive"\`. If there's already a Beluga Dev Drive (that file exists and is mounted), use it instead of making another.`,
    '3. **Keep it after restarts** (elevated). Windows attaches a VHDX again at boot only when it was attached with the at-boot flag, which diskpart and Mount-DiskImage don\'t set. A startup task that only mounts it is seconds late: whoever signs in fast finds no drive. So register a scheduled task that runs the script below at startup as SYSTEM (as `powershell.exe -NoProfile -WindowStyle Hidden -EncodedCommand <the script, UTF-16LE in base64>`, never a script file others could change). It attaches the disk with that flag, and does nothing when Windows has attached it already. Never detach a disk in use for this: the task takes over at the next restart. Check with `fsutil devdrv query <letter>:` that it is a trusted Dev Drive.',
    ['```powershell', attachAtBoot('<the .vhdx>'), '```'].join('\n'),
    `4. **Copy the project.** \`robocopy "${f.root}" "<letter>:\\Projects\\${f.name}" /E /COPY:DAT /DCOPY:DAT /R:1 /W:1 /XJ /MT:16\` (exit codes below 8 mean it worked). Then check the copy against the original, file by file: the same relative paths, the same sizes, the same modification times. Any difference: stop, delete the copy, tell me.`,
    `5. **Swap it in.** Rename the original folder to \`${f.root}.beluga-moved\` (if Windows refuses because something has files open, delete the copy and ask me to close it), then make a directory junction at the old path pointing to the copy: \`New-Item -ItemType Junction -Path "${f.root}" -Target "<letter>:\\Projects\\${f.name}"\` (no administrator rights needed). Everything that knows the old path keeps working: Beluga, its worktrees, my editor, the engine's recent projects. Check \`${f.plastic ? `cm status --header "${f.root}"` : `git -C "${f.root}" status`}\` works and shows the same as before. If it doesn't: remove the junction, rename the original back, delete the copy.`,
    `6. **Tidy up.** Only once all that worked: send \`${f.root}.beluga-moved\` to the Recycle Bin (\`Microsoft.VisualBasic.FileIO.FileSystem.DeleteDirectory\` with SendToRecycleBin). Tell me how much space emptying the Recycle Bin will give back.`,
    '',
    '## At the end',
    `Tell me in a few plain sentences what changed: where ${f.name} really is now, that it's still where I knew it (the junction), that Beluga's next worktree of it will be an instant copy, and how to undo it if I ever want to. Keep it friendly: I may not know what ReFS or a junction is.`,
  ].join('\n');
}
