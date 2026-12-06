import { execFile, spawn } from 'node:child_process';
import { existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statfsSync, symlinkSync, writeFileSync } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DECLINED, DEV_DRIVE_MARGIN, type DevDriveMade, type DevDriveMoved, type DevDrivePlan, type Volume } from '../shared/dev-drive.js';
import { formatBytes } from '../shared/format.js';
import { moveToTrash } from './trash.js';

/**
 * Beluga makes a Dev Drive itself (B2-34), as it was first done by hand: a growable virtual disk
 * (diskpart, so it works without Hyper-V), formatted as a ReFS Dev Drive, attached again at every
 * start by a scheduled task. One script, run as administrator: Windows asks once. Then a project
 * moves onto it and keeps its old path (a junction there), so everything that knows it still finds
 * it: Beluga, its Plastic workspace, the editor.
 */

/** Runs PowerShell (not elevated) and gives what it printed. Tests give their own: no disk work there. */
export type Ps = (script: string, timeoutMs?: number) => Promise<string>;

export const powershell: Ps = (script, timeoutMs = 30_000) =>
  new Promise((resolve, reject) =>
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, out, stderr) => (err ? reject(new Error(String(stderr).trim() || err.message)) : resolve(String(out)))),
  );

const quoted = (s: string): string => `'${s.replace(/'/g, "''")}'`;

/** The drives this computer has, and every letter in use. */
export async function readVolumes(ps: Ps = powershell): Promise<{ volumes: Volume[]; letters: string[] }> {
  const out = await ps("ConvertTo-Json -Compress @{ volumes = @(Get-Volume | Where-Object DriveLetter | ForEach-Object { @{ letter = [string]$_.DriveLetter; fileSystem = [string]$_.FileSystem; fixed = ([string]$_.DriveType -eq 'Fixed'); freeBytes = [double]$_.SizeRemaining } }); letters = @((Get-PSDrive -PSProvider FileSystem).Name) }");
  const read = JSON.parse(out) as { volumes?: Volume[]; letters?: string[] };
  return { volumes: read.volumes ?? [], letters: (read.letters ?? []).filter((l) => l.length === 1) };
}

/** The scheduled task that attaches the disk at every start (one per drive that holds one). */
const taskName = (host: string): string => `Beluga Dev Drive (${host[0]})`;

/**
 * The script Windows runs as administrator. It touches the new virtual disk only, never another
 * disk or volume. A failure takes back what it made (the task, the disk, its file) and says why in
 * `result`; a success writes OK there.
 */
export function makeScript(plan: Extract<DevDrivePlan, { kind: 'make' }>, result: string): string {
  const mb = Math.floor(plan.sizeBytes / 1024 ** 2);
  return [
    "$ErrorActionPreference = 'Stop'",
    `$vhd = ${quoted(plan.file)}`,
    `$letter = ${quoted(plan.letter)}`,
    `$result = ${quoted(result)}`,
    `$task = ${quoted(taskName(plan.host))}`,
    '$made = $false',
    'try {',
    '  if (Test-Path -LiteralPath $vhd) { throw "$vhd is already there" }',
    '  New-Item -ItemType Directory -Force -Path (Split-Path $vhd) | Out-Null',
    "  $dp = Join-Path $env:TEMP 'beluga-devdrive-make.txt'",
    `  "create vdisk file=\`"$vhd\`" maximum=${mb} type=expandable\`r\`nselect vdisk file=\`"$vhd\`"\`r\`nattach vdisk" | Set-Content -LiteralPath $dp -Encoding ascii`,
    '  $made = $true',
    '  diskpart /s $dp | Out-Null',
    '  if ($LASTEXITCODE -ne 0) { throw "diskpart failed ($LASTEXITCODE)" }',
    '  $disk = Get-DiskImage -ImagePath $vhd | Get-Disk',
    '  Initialize-Disk -Number $disk.Number -PartitionStyle GPT',
    // Formatted before it gets a letter: a raw partition with a letter makes Windows offer to format it, as NTFS (seen on B2-27).
    '  $part = New-Partition -DiskNumber $disk.Number -UseMaximumSize',
    "  $part | Format-Volume -DevDrive -FileSystem ReFS -NewFileSystemLabel 'Beluga Dev Drive' -Confirm:$false -Force | Out-Null",
    '  $part | Set-Partition -NewDriveLetter $letter',
    // An attached virtual disk isn't kept across restarts.
    '  $action = New-ScheduledTaskAction -Execute \'powershell.exe\' -Argument ("-NoProfile -WindowStyle Hidden -Command `"Mount-DiskImage -ImagePath \'{0}\'`"" -f $vhd)',
    "  $principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -RunLevel Highest",
    '  Register-ScheduledTask -TaskName $task -Action $action -Trigger (New-ScheduledTaskTrigger -AtStartup) -Principal $principal -Force | Out-Null',
    // Looked at again after a moment: it has to still be the Dev Drive it was made as.
    '  Start-Sleep -Seconds 3',
    '  if ([string](Get-Volume -DriveLetter $letter).FileSystem -ne \'ReFS\') { throw "Windows formatted ${letter}: as something else" }',
    '  fsutil devdrv query "${letter}:" | Out-Null',
    '  if ($LASTEXITCODE -ne 0) { throw "${letter}: is not a Dev Drive" }',
    "  'OK' | Set-Content -LiteralPath $result -Encoding utf8",
    '} catch {',
    '  $why = $_.Exception.Message',
    '  if ($made) {',
    '    Unregister-ScheduledTask -TaskName $task -Confirm:$false -ErrorAction SilentlyContinue',
    '    Dismount-DiskImage -ImagePath $vhd -ErrorAction SilentlyContinue | Out-Null',
    '    Remove-Item -LiteralPath $vhd -Force -ErrorAction SilentlyContinue',
    '  }',
    '  "FAILED: $why" | Set-Content -LiteralPath $result -Encoding utf8',
    '} finally {',
    '  if ($dp) { Remove-Item -LiteralPath $dp -Force -ErrorAction SilentlyContinue }',
    '}',
    '',
  ].join('\r\n');
}

/**
 * Make the Dev Drive: Windows asks for an administrator once. Declined (the script never ran, so
 * it left no result): nothing was changed, and that is said.
 */
export async function makeDevDrive(plan: Extract<DevDrivePlan, { kind: 'make' }>, ps: Ps = powershell): Promise<DevDriveMade> {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-devdrive-'));
  const script = path.join(dir, 'make.ps1');
  const result = path.join(dir, 'result.txt');
  try {
    // With a byte order mark: Windows PowerShell reads a script without one in the system's code page.
    writeFileSync(script, `\ufeff${makeScript(plan, result)}`, 'utf8');
    const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', `"${script}"`].map(quoted).join(', ');
    // The wait is yours: as long as the administrator prompt is open, then the format.
    await ps(`try { Start-Process powershell.exe -Verb RunAs -WindowStyle Hidden -Wait -ArgumentList ${args} } catch { }`, 15 * 60_000).catch(() => undefined);
    if (!existsSync(result)) return { ok: false, declined: true, why: DECLINED };
    const said = readFileSync(result, 'utf8').replace(/^\ufeff/, '').trim();
    if (said === 'OK') return { ok: true, drive: `${plan.letter}:\\` };
    return { ok: false, why: `The Dev Drive wasn’t made, and what was started was taken back: ${said.replace(/^FAILED:\s*/, '') || 'Windows didn’t say why'}` };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------- moving a project onto it

/** Every file under `dir` with its size, by its path from there. Folders that are links (junctions) are left out, as the copy leaves them. */
async function filesOf(dir: string, rel = '', into = new Map<string, number>()): Promise<Map<string, number>> {
  for (const e of await readdir(path.join(dir, rel), { withFileTypes: true })) {
    const at = path.join(rel, e.name);
    if (e.isDirectory()) await filesOf(dir, at, into);
    else if (!e.isSymbolicLink() || (await stat(path.join(dir, at)).then((s) => s.isFile(), () => false))) into.set(at, (await stat(path.join(dir, at))).size);
  }
  return into;
}

/** Windows' own copy, which keeps each file's times (exit codes below 8: it worked). */
const robocopy = (from: string, to: string): Promise<void> =>
  new Promise((resolve, reject) => {
    const child = spawn('robocopy', [from, to, '/E', '/COPY:DAT', '/DCOPY:DAT', '/R:1', '/W:1', '/XJ', '/MT:16', '/NFL', '/NDL', '/NJH', '/NJS', '/NP'], { stdio: 'ignore', windowsHide: true });
    child.on('error', reject);
    child.on('exit', (code) => (code !== null && code < 8 ? resolve() : reject(new Error(`Windows couldn’t copy every file (robocopy ${code})`))));
  });

const freeOn = (drive: string): number => {
  const st = statfsSync(drive);
  return st.bavail * st.bsize;
};

export interface MoveDeps {
  readonly copy?: (from: string, to: string) => Promise<void>;
  readonly trash?: (dir: string) => Promise<void>;
  /** Free space on the drive (tests give their own). */
  readonly free?: (drive: string) => number;
}

/** Where a project's old folder waits until the move has worked. */
export const movedAside = (root: string): string => `${root}.beluga-moved`;

/**
 * Move a project's folder onto `drive` ("E:\\"), keeping its path: copied, checked file by file,
 * then swapped for a junction to the copy. Nothing in the project is touched before the copy is
 * checked, and the original is only renamed, then sent to the Recycle Bin. Any failure puts it
 * back as it was and removes the copy.
 */
export async function moveOnto(root: string, drive: string, deps: MoveDeps = {}): Promise<DevDriveMoved> {
  const to = path.join(drive, 'Projects', path.basename(root));
  const aside = movedAside(root);
  if (lstatSync(root).isSymbolicLink()) throw new Error(`${root} is a link to another folder already.`);
  if (existsSync(to)) throw new Error(`${to} is already there. Move or rename it, then try again.`);
  if (existsSync(aside)) throw new Error(`${aside} is left from an earlier move. Delete it, then try again.`);
  const undoCopy = (): void => rmSync(to, { recursive: true, force: true });
  const files = await filesOf(root);
  const bytes = [...files.values()].reduce((n, size) => n + size, 0);
  const free = (deps.free ?? freeOn)(drive);
  if (bytes + DEV_DRIVE_MARGIN > free) throw new Error(`${drive} has ${formatBytes(free)} free. ${path.basename(root)} needs ${formatBytes(bytes + DEV_DRIVE_MARGIN)}. Nothing was changed.`);
  try {
    await (deps.copy ?? robocopy)(root, to);
    // Every file, each the same size.
    const copied = await filesOf(to);
    if (copied.size !== files.size || ![...files].every(([rel, size]) => copied.get(rel) === size)) throw new Error('The copy isn’t the same as the project');
  } catch (err) {
    undoCopy();
    throw new Error(`${err instanceof Error ? err.message : String(err)}. Nothing was changed.`);
  }
  try {
    renameSync(root, aside);
  } catch {
    undoCopy();
    throw new Error(`Something has ${path.basename(root)} open (its editor, the engine, a terminal or an agent). Close it and try again. Nothing was changed.`);
  }
  try {
    // A junction: no administrator needed, and everything that knows the old path still finds the project.
    symlinkSync(to, root, 'junction');
    if (readdirSync(root).length !== readdirSync(to).length) throw new Error('the link doesn’t open the project');
  } catch (err) {
    rmSync(root, { force: true });
    renameSync(aside, root);
    undoCopy();
    throw new Error(`The project couldn’t be linked from its old place (${err instanceof Error ? err.message : String(err)}). Nothing was changed.`);
  }
  return (deps.trash ?? moveToTrash)(aside).then(
    () => ({ to }),
    () => ({ to, leftover: aside }),
  );
}
