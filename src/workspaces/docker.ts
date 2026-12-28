import { existsSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runBounded } from './bounded-run.js';

/**
 * A worktree's Docker containers (BLG-1173): the ones started from its folder, so deleting or archiving
 * it takes them away too. A container is the worktree's when Compose started it there (its
 * com.docker.compose.project.working_dir label), the Supabase CLI did (com.supabase.cli.workdir), or it
 * mounts a folder inside it (`docker run -v $PWD:/app`). Who else uses one, and what happens to it when
 * its chat goes, is docker-rules.ts; which chat's command made it is docker-watch.ts.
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
  /** When it was made (ISO). */
  readonly Created?: string;
  readonly Config?: { readonly Image?: string; readonly Labels?: Readonly<Record<string, string>> | null };
  readonly Mounts?: ReadonlyArray<{ readonly Type?: string; readonly Source?: string; readonly Name?: string; readonly Destination?: string }> | null;
  readonly RestartCount?: number;
  readonly State?: { readonly Running?: boolean; readonly Status?: string; readonly ExitCode?: number; readonly OOMKilled?: boolean; readonly Error?: string; readonly StartedAt?: string; readonly Health?: { readonly Status?: string } };
  readonly NetworkSettings?: { readonly Ports?: Readonly<Record<string, ReadonlyArray<{ readonly HostPort?: string }> | null>> | null };
}

const WORKING_DIR = 'com.docker.compose.project.working_dir';
const PROJECT = 'com.docker.compose.project';
const SERVICE = 'com.docker.compose.service';
/** The folder `supabase start` ran in: its containers have no Compose folder label. */
const SUPABASE_DIR = 'com.supabase.cli.workdir';
/** How long a look may take (Docker Desktop stopped answers at once; a stuck one shouldn't hold a delete). */
export const LOOK_MS = 5_000;
export const REMOVE_MS = 60_000;

/** Docker Desktop on a Mac names bind mounts from the Mac under /host_mnt. */
const hostPath = (p: string): string => p.replace(/^\/host_mnt(?=\/)/, '');

/** By the computer's own rules for paths: `\` and any letter case on Windows. */
const inside = (p: string, dir: string): boolean => {
  if (!path.isAbsolute(p)) return false;
  const rel = path.relative(dir, p);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
};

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

/** How a container is known to belong to a folder: started from it, or it mounts something in it. */
export function placedIn(c: Inspected, dirs: readonly string[]): 'folder' | 'mount' | undefined {
  const ours = (p: string | undefined): boolean => Boolean(p) && dirs.some((d) => inside(hostPath(p!), d));
  const labels = c.Config?.Labels ?? {};
  if (ours(labels[WORKING_DIR]) || ours(labels[SUPABASE_DIR])) return 'folder';
  return (c.Mounts ?? []).some((m) => m.Type === 'bind' && ours(m.Source)) ? 'mount' : undefined;
}

/** A container as the screens show it. */
export function asOpen(c: Inspected): OpenContainer {
  const labels = c.Config?.Labels ?? {};
  const ports = new Set<number>();
  for (const binds of Object.values(c.NetworkSettings?.Ports ?? {})) for (const b of binds ?? []) if (Number(b.HostPort) > 0) ports.add(Number(b.HostPort));
  const project = labels[PROJECT];
  const service = labels[SERVICE];
  return {
    id: (c.Id ?? '').slice(0, 12),
    name: (c.Name ?? '').replace(/^\//, '') || (c.Id ?? '').slice(0, 12),
    image: c.Config?.Image ?? '',
    running: Boolean(c.State?.Running),
    ports: [...ports].sort((a, b) => a - b),
    ...(project ? { project } : {}),
    ...(service ? { service } : {}),
  };
}

/** The containers that belong to one of a folder's spellings, from `docker inspect`'s JSON. */
export function containersIn(list: readonly Inspected[], dirs: readonly string[]): OpenContainer[] {
  return list.filter((c) => placedIn(c, dirs)).map(asOpen);
}

/**
 * The Compose project name a folder gets by default (its name, lowercased, only [a-z0-9_-]). A project
 * of that name was started from this folder: its volumes, networks and images are its alone.
 */
export const composeName = (dir: string): string => path.basename(dir).toLowerCase().replace(/[^a-z0-9_-]/g, '').replace(/^[^a-z0-9]+/, '');

/** Where Docker's command is: on the PATH, or where Docker Desktop, OrbStack, Colima and Homebrew put it. */
export function dockerBin(): string | undefined {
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

export function docker(args: readonly string[], ms: number): Promise<{ ok: boolean; out: string }> {
  const bin = dockerBin();
  if (!bin) return Promise.resolve({ ok: false, out: '' });
  // Docker Desktop half-started can hold a call open past any signal: answer by the deadline anyway.
  return runBounded(bin, args, ms);
}

/** Every container now, running or stopped. Undefined: Docker isn't there or didn't answer. */
export async function allContainers(): Promise<Inspected[] | undefined> {
  const ids = await docker(['ps', '-aq', '--no-trunc'], LOOK_MS);
  if (!ids.ok) return undefined;
  const list = ids.out.split('\n').map((l) => l.trim()).filter(Boolean);
  if (!list.length) return [];
  return inspectContainers(list);
}

/** `docker inspect` of these. One that went meanwhile makes it exit with an error, and the others still count. */
export async function inspectContainers(ids: readonly string[]): Promise<Inspected[] | undefined> {
  const seen = await docker(['container', 'inspect', ...ids], LOOK_MS);
  try {
    const parsed = JSON.parse(seen.out || 'null') as unknown;
    return Array.isArray(parsed) ? (parsed as Inspected[]) : undefined;
  } catch {
    return undefined;
  }
}

/** A folder's containers now, running or stopped (none when Docker isn't there or doesn't answer). */
export async function worktreeContainers(dir: string): Promise<OpenContainer[]> {
  return containersIn((await allContainers()) ?? [], spellings(dir));
}

/** Ids from a `docker … ls -q` (or empty when it couldn't be asked). */
async function idsOf(args: readonly string[]): Promise<string[]> {
  const r = await docker(args, LOOK_MS);
  return r.ok ? r.out.split('\n').map((l) => l.trim()).filter(Boolean) : [];
}

/** Its own Compose projects among its containers: named after its folder (see composeName), never one shared with another folder. */
export const ownProjects = (found: readonly OpenContainer[], dir: string): string[] => [...new Set(found.flatMap((c) => (c.project && c.project === composeName(dir) ? [c.project] : [])))];

/**
 * The networks and built images of these Compose projects. Never their volumes: those hold data and go
 * only when they are picked by name. In use elsewhere, Docker refuses: that's what's wanted.
 */
export async function dropProjects(projects: readonly string[]): Promise<void> {
  for (const project of projects) {
    const label = `label=${PROJECT}=${project}`;
    const networks = await idsOf(['network', 'ls', '-q', '--filter', label]);
    if (networks.length) await docker(['network', 'rm', ...networks], REMOVE_MS);
    const images = await idsOf(['image', 'ls', '-q', '--filter', label]);
    if (images.length) await docker(['image', 'rm', ...new Set(images)], REMOVE_MS);
  }
}

/** The named volumes Compose made for these projects, also when none of their containers are left. */
export async function projectVolumes(projects: readonly string[]): Promise<string[]> {
  const found = await Promise.all(projects.map((p) => idsOf(['volume', 'ls', '-q', '--filter', `label=${PROJECT}=${p}`])));
  return [...new Set(found.flat())];
}
