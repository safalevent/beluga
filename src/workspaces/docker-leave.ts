import path from 'node:path';
import type { DockerChoice, DockerRule, Fate, Leaving } from '../shared/docker-choice.js';
import { runBounded } from './bounded-run.js';
import { type Inspected, REMOVE_MS, allContainers, asOpen, composeName, docker, dropProjects, ownProjects, projectVolumes, spellings } from './docker.js';
import { type DockerLink, type DockerPlace, type LeavingContainer, judge } from './docker-rules.js';
import { cwdsOf } from './proc-cwds.js';

/**
 * What a chat that goes leaves in Docker (BLG-1839): the containers it made or uses, each with what
 * happens to it, and the volumes that are its alone. The dialog shows it, and archiving or deleting does
 * it, so what is not picked follows the very rule the dialog showed. An agent, the phone and Autopilot
 * have no dialog: they get the rule, which never touches a shared container and never a volume.
 */

/** A volume only this chat's containers use. It holds data: deleted only when it is picked by name. */
export interface LeavingVolume {
  readonly name: string;
  /** How it is said: its name, or whose an unnamed one is ("db’s unnamed volume (/var/lib/postgresql/data)"). */
  readonly label: string;
}

export interface LeavingDocker {
  readonly containers: readonly LeavingContainer[];
  readonly volumes: readonly LeavingVolume[];
}

export const NO_DOCKER: LeavingDocker = { containers: [], volumes: [] };

export interface LeaveContext {
  readonly place: DockerPlace;
  readonly others: readonly DockerPlace[];
  /** Folders whose connections count as someone else's use, named: other worktrees and the main folder. */
  readonly folders: ReadonlyArray<{ readonly name: string; readonly dir: string }>;
  readonly links: (id: string) => readonly DockerLink[];
  readonly rule?: DockerRule;
  /** Its own Compose projects that archiving it found before. */
  readonly projects?: readonly string[];
}

/** An unnamed volume's name: Docker's own 64 hex characters. */
const UNNAMED = /^[0-9a-f]{64}$/;

export async function leavingDocker(ctx: LeaveContext): Promise<LeavingDocker> {
  const all = await allContainers();
  if (!all) return NO_DOCKER;
  const near = judge({ ...ctx, containers: all, connected: new Map() });
  if (!near.length && !ctx.projects?.length) return NO_DOCKER;
  // Who talks to them is only asked about when there are some.
  const ports = near.filter((c) => c.standing === 'own' && c.running).flatMap((c) => c.ports);
  const connected = await connectionsTo(ports, ctx);
  const containers = connected.size ? judge({ ...ctx, containers: all, connected }) : near;
  return { containers, volumes: await volumesOf(ctx, all, containers) };
}

async function volumesOf(ctx: LeaveContext, all: readonly Inspected[], containers: readonly LeavingContainer[]): Promise<LeavingVolume[]> {
  const own = new Set(containers.filter((c) => c.standing === 'own').map((c) => c.id));
  const mounts = (c: Inspected): Array<{ name: string; at: string }> => (c.Mounts ?? []).flatMap((m) => (m.Type === 'volume' && m.Name ? [{ name: m.Name, at: m.Destination ?? '' }] : []));
  const isOwn = (c: Inspected): boolean => own.has((c.Id ?? '').slice(0, 12));
  const elsewhere = new Set(all.filter((c) => !isOwn(c)).flatMap(mounts).map((m) => m.name));
  const projects = [...new Set([...(ctx.projects ?? []), ...(ctx.place.dir ? ownProjects(containers, ctx.place.dir) : [])])].filter((p) => ctx.place.dir && p === composeName(ctx.place.dir));
  const named = new Set(await projectVolumes(projects));
  const found = new Map<string, string>();
  for (const c of all.filter(isOwn)) {
    const open = asOpen(c);
    // A named volume it only mounts may be older than the chat: only its own Compose project's are its.
    for (const m of mounts(c)) if (UNNAMED.test(m.name)) found.set(m.name, `${open.service ?? open.name}’s unnamed volume (${m.at})`);
  }
  for (const name of named) found.set(name, name);
  return [...found].filter(([name]) => !elsewhere.has(name)).map(([name, label]) => ({ name, label }));
}

/** Who has a connection open to these ports of this computer, by the folder they work in. Windows can't tell. */
async function connectionsTo(ports: readonly number[], ctx: LeaveContext): Promise<Map<number, string[]>> {
  const out = new Map<number, string[]>();
  if (!ports.length || process.platform === 'win32') return out;
  const seen = await runBounded('lsof', ['-nP', '-iTCP', '-sTCP:ESTABLISHED', '-Fpn'], 5_000);
  const pids = clientsOf(seen.out, new Set(ports));
  const cwds = await cwdsOf([...pids.keys()]);
  const mine = ctx.place.dir ? spellings(ctx.place.dir) : [];
  const within = (cwd: string, dir: string): boolean => cwd === dir || cwd.startsWith(dir + path.sep);
  const folders = ctx.folders.flatMap((f) => spellings(f.dir).map((dir) => ({ name: f.name, dir }))).sort((a, b) => b.dir.length - a.dir.length);
  for (const [pid, to] of pids) {
    const cwd = cwds.get(pid);
    if (!cwd || mine.some((d) => within(cwd, d))) continue;
    const who = folders.find((f) => within(cwd, f.dir));
    if (who) for (const port of to) out.set(port, [...(out.get(port) ?? []), who.name]);
  }
  return out;
}

/** lsof -Fpn of established connections → the processes connected to one of these ports here, with which. */
export function clientsOf(out: string, ports: ReadonlySet<number>): Map<number, number[]> {
  const found = new Map<number, number[]>();
  let pid = 0;
  for (const line of out.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1));
    const to = /->(?:127\.0\.0\.1|\[::1\]):(\d+)$/.exec(line);
    const port = Number(to?.[1]);
    if (line.startsWith('n') && pid && ports.has(port)) found.set(pid, [...new Set([...(found.get(pid) ?? []), port])]);
  }
  return found;
}

export interface Settled {
  /** How many were stopped or removed. */
  readonly containers: number;
  /** Its own Compose projects, for when an archived one is deleted. */
  readonly projects: readonly string[];
}

/** What happens to each container: the person's pick, else the rule. Only ever one that is this chat's or that it uses. */
export function fates(containers: readonly LeavingContainer[], leaving: Leaving, choice?: DockerChoice): ReadonlyArray<{ readonly container: LeavingContainer; readonly fate: Fate }> {
  return containers.map((container) => ({ container, fate: choice?.containers[container.id] ?? container.fate[leaving] }));
}

/** Do it. What Docker refuses is logged and left. */
export async function settleDocker(ctx: LeaveContext, leaving: Leaving, choice?: DockerChoice): Promise<Settled> {
  const now = await leavingDocker(ctx);
  const plan = fates(now.containers, leaving, choice);
  const ids = (fate: Fate): string[] => plan.filter((p) => p.fate === fate).map((p) => p.container.id);
  const stop = plan.filter((p) => p.fate === 'stop' && p.container.running).map((p) => p.container.id);
  const remove = ids('remove');
  const run = async (args: readonly string[], what: string): Promise<void> => {
    const done = await docker(args, REMOVE_MS);
    if (!done.ok) console.warn(`[docker] couldn't ${what} for ${ctx.place.name}`);
  };
  if (stop.length) await run(['stop', ...stop], 'stop every container');
  // Without -v: an unnamed volume holds data too, and goes only when it is picked.
  if (remove.length) await run(['rm', '-f', ...remove], 'remove every container');
  const projects = [...new Set([...(ctx.projects ?? []), ...(ctx.place.dir ? ownProjects(now.containers, ctx.place.dir) : [])])];
  if (leaving === 'delete') {
    const offered = new Set(now.volumes.map((v) => v.name));
    const volumes = (choice?.volumes ?? []).filter((v) => offered.has(v));
    // One a kept container still mounts, Docker refuses: right.
    if (volumes.length) await run(['volume', 'rm', ...volumes], 'delete every volume');
    const kept = new Set(plan.filter((p) => p.fate !== 'remove').map((p) => p.container.project));
    await dropProjects(projects.filter((p) => !kept.has(p)));
  }
  return { containers: stop.length + remove.length, projects };
}
