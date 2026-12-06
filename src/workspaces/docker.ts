import { execFile } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * A worktree's Docker containers (BLG-1173): the ones started from its folder, so deleting or archiving
 * it takes them away too. A container is the worktree's when Compose started it there (its
 * com.docker.compose.project.working_dir label) or it mounts a folder inside it (`docker run -v $PWD:/app`).
 * Docker that isn't installed or isn't running reads as no containers, quickly: it never holds up a delete.
 */

export interface OpenContainer {
  /** Its short id (12 characters). */
  readonly id: string;
  readonly name: string;
  readonly image: string;
  readonly running: boolean;
  /** The ports it publishes on this Mac. */
  readonly ports: readonly number[];
  /** Its Compose project and service, when Compose started it. */
  readonly project?: string;
  readonly service?: string;
}

/** What `docker inspect` says of a container (only what's read here). */
export interface Inspected {
  readonly Id?: string;
  readonly Name?: string;
  readonly Config?: { readonly Image?: string; readonly Labels?: Readonly<Record<string, string>> | null };
  readonly Mounts?: ReadonlyArray<{ readonly Type?: string; readonly Source?: string }> | null;
  readonly State?: { readonly Running?: boolean };
  readonly NetworkSettings?: { readonly Ports?: Readonly<Record<string, ReadonlyArray<{ readonly HostPort?: string }> | null>> | null };
}

const WORKING_DIR = 'com.docker.compose.project.working_dir';
const PROJECT = 'com.docker.compose.project';
const SERVICE = 'com.docker.compose.service';
/** How long a look may take (Docker Desktop stopped answers at once; a stuck one shouldn't hold a delete). */
const LOOK_MS = 5_000;
const REMOVE_MS = 60_000;

/** Docker Desktop on a Mac names bind mounts from the Mac under /host_mnt. */
const hostPath = (p: string): string => p.replace(/^\/host_mnt(?=\/)/, '');

const inside = (p: string, dir: string): boolean => p === dir || p.startsWith(dir.endsWith('/') ? dir : `${dir}/`);

/** The folder as given and as it really is (/var is /private/var on a Mac). */
export function spellings(dir: string): string[] {
  const out = new Set([path.resolve(dir)]);
  try {
    out.add(realpathSync(dir));
  } catch {
    // Gone already: the given spelling only.
  }
  return [...out];
}

/** The containers that belong to one of a folder's spellings, from `docker inspect`'s JSON. */
export function containersIn(list: readonly Inspected[], dirs: readonly string[]): OpenContainer[] {
  const ours = (p: string | undefined): boolean => Boolean(p) && dirs.some((d) => inside(hostPath(p!), d));
  return list.flatMap((c) => {
    const labels = c.Config?.Labels ?? {};
    const mounted = (c.Mounts ?? []).some((m) => m.Type === 'bind' && ours(m.Source));
    if (!ours(labels[WORKING_DIR]) && !mounted) return [];
    const ports = new Set<number>();
    for (const binds of Object.values(c.NetworkSettings?.Ports ?? {})) for (const b of binds ?? []) if (Number(b.HostPort) > 0) ports.add(Number(b.HostPort));
    const project = labels[PROJECT];
    const service = labels[SERVICE];
    return [
      {
        id: (c.Id ?? '').slice(0, 12),
        name: (c.Name ?? '').replace(/^\//, '') || (c.Id ?? '').slice(0, 12),
        image: c.Config?.Image ?? '',
        running: Boolean(c.State?.Running),
        ports: [...ports].sort((a, b) => a - b),
        ...(project ? { project } : {}),
        ...(service ? { service } : {}),
      },
    ];
  });
}

/**
 * The Compose project name a folder gets by default (its name, lowercased, only [a-z0-9_-]). A project
 * of that name was started from this folder: its volumes, networks and images are its alone.
 */
export const composeName = (dir: string): string => path.basename(dir).toLowerCase().replace(/[^a-z0-9_-]/g, '').replace(/^[^a-z0-9]+/, '');

/** Where Docker's command is: on the PATH, or where Docker Desktop, OrbStack, Colima and Homebrew put it. */
function dockerBin(): string | undefined {
  const home = os.homedir();
  const known = [
    '/usr/local/bin/docker',
    '/opt/homebrew/bin/docker',
    path.join(home, '.docker/bin/docker'),
    path.join(home, '.orbstack/bin/docker'),
    '/Applications/Docker.app/Contents/Resources/bin/docker',
    '/Applications/OrbStack.app/Contents/MacOS/xbin/docker',
    '/usr/bin/docker',
  ];
  const onPath = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean).map((d) => path.join(d, process.platform === 'win32' ? 'docker.exe' : 'docker'));
  return [...onPath, ...known].find((p) => existsSync(p));
}

function docker(args: readonly string[], ms: number): Promise<{ ok: boolean; out: string }> {
  const bin = dockerBin();
  if (!bin) return Promise.resolve({ ok: false, out: '' });
  return new Promise((resolve) => {
    const child = execFile(bin, [...args], { encoding: 'utf8', timeout: ms, maxBuffer: 64 * 1024 * 1024 }, (err, out) => resolve({ ok: !err, out: out ?? '' }));
    child.stdin?.end();
  });
}

/** A folder's containers now, running or stopped (none when Docker isn't there or doesn't answer). */
export async function worktreeContainers(dir: string): Promise<OpenContainer[]> {
  const ids = await docker(['ps', '-aq', '--no-trunc'], LOOK_MS);
  const list = ids.out.split('\n').map((l) => l.trim()).filter(Boolean);
  if (!ids.ok || !list.length) return [];
  const seen = await docker(['inspect', ...list], LOOK_MS);
  try {
    const parsed = JSON.parse(seen.out || '[]') as unknown;
    return Array.isArray(parsed) ? containersIn(parsed as Inspected[], spellings(dir)) : [];
  } catch {
    return [];
  }
}

/** Ids from a `docker … ls -q` (or empty when it couldn't be asked). */
async function idsOf(args: readonly string[]): Promise<string[]> {
  const r = await docker(args, LOOK_MS);
  return r.ok ? r.out.split('\n').map((l) => l.trim()).filter(Boolean) : [];
}

/** Its own Compose projects among its containers: named after its folder (see composeName), never one shared with another folder. */
export const ownProjects = (found: readonly OpenContainer[], dir: string): string[] => [...new Set(found.flatMap((c) => (c.project && c.project === composeName(dir) ? [c.project] : [])))];

/**
 * Take a worktree's containers away (stopped and removed, with their anonymous volumes). `deleting`:
 * the worktree goes for good, so its own Compose projects' named volumes, networks and built images go
 * too: those of its containers now, and `projects` (what archiving it found before).
 * → how many containers went, and its own projects among them.
 */
export async function removeWorktreeContainers(dir: string, opts: { readonly deleting?: boolean; readonly projects?: readonly string[] } = {}): Promise<{ containers: number; projects: string[] }> {
  const found = await worktreeContainers(dir);
  const projects = ownProjects(found, dir);
  if (found.length) {
    const removed = await docker(['rm', '-f', '-v', ...found.map((c) => c.id)], REMOVE_MS);
    if (!removed.ok) console.warn(`[docker] couldn't remove every container of ${dir}`);
  }
  if (opts.deleting) await dropProjects([...new Set([...projects, ...(opts.projects ?? [])])]);
  return { containers: found.length, projects };
}

/** What Compose made for these projects besides containers: networks, named volumes, built images. */
async function dropProjects(projects: readonly string[]): Promise<void> {
  for (const project of projects) {
    const label = `label=${PROJECT}=${project}`;
    // In use elsewhere, Docker refuses: that's what's wanted, so a refusal is fine.
    const networks = await idsOf(['network', 'ls', '-q', '--filter', label]);
    if (networks.length) await docker(['network', 'rm', ...networks], REMOVE_MS);
    const volumes = await idsOf(['volume', 'ls', '-q', '--filter', label]);
    if (volumes.length) await docker(['volume', 'rm', ...volumes], REMOVE_MS);
    const images = await idsOf(['image', 'ls', '-q', '--filter', label]);
    if (images.length) await docker(['image', 'rm', ...new Set(images)], REMOVE_MS);
  }
}
