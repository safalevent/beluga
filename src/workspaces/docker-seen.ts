import type { DockerByProject, DockerSeen } from '../shared/docker-seen.js';
import { type Inspected, asOpen, placedIn, spellings } from './docker.js';
import type { DockerLink } from './docker-rules.js';

/** Docker ends these on purpose: 0, Ctrl+C, and `docker stop` (SIGKILL after its wait, or SIGTERM). */
const ENDED_ON_PURPOSE = new Set([0, 130, 137, 143]);
/** Restarted this many times, and up for less than this: it still crashes. */
const CRASHES = 3;
export const SETTLED_MS = 60_000;

/** It came up again a moment ago after crashing: worth another look once it had time to settle. */
export const unsettled = (c: Inspected, now: number): boolean => Boolean(c.State?.Running) && (c.RestartCount ?? 0) >= CRASHES && now - Date.parse(c.State?.StartedAt ?? '') < SETTLED_MS;

/** What is wrong with a container, in plain words. */
export function troubleOf(c: Inspected, now: number): string | undefined {
  const s = c.State ?? {};
  const said = s.Error ?? '';
  const port = /(?:Bind for \S*?:|listen tcp\S* \S*?:)(\d+)/.exec(said)?.[1];
  if (!s.Running && /port is already allocated|address already in use/i.test(said)) return port ? `Port ${port} is already taken` : 'A port it needs is already taken';
  if (s.OOMKilled) return 'It ran out of memory';
  if (s.Status === 'restarting' || unsettled(c, now)) return `It keeps crashing (exit code ${s.ExitCode ?? 0}, ${c.RestartCount ?? 0} restarts)`;
  if (s.Running) return s.Health?.Status === 'unhealthy' ? 'Its health check fails' : undefined;
  if (said) return 'Docker could not start it';
  return s.Status === 'exited' && !ENDED_ON_PURPOSE.has(s.ExitCode ?? 0) ? `It stopped with an error (exit code ${s.ExitCode})` : undefined;
}

/** A project, or a chat with none, as this looks for its containers. */
export interface SeenPlace {
  readonly key: string;
  readonly main?: string;
  /** Where its worktrees are made: a deleted one's containers are still its. */
  readonly worktrees?: string;
  readonly chats: ReadonlyArray<{ readonly id: string; readonly name: string; readonly dir?: string; readonly archived: boolean }>;
}

export function seenByProject(containers: readonly Inspected[], places: readonly SeenPlace[], links: (id: string) => readonly DockerLink[], now: number): DockerByProject {
  const out: Record<string, DockerSeen[]> = {};
  // Each folder's spellings are read from the disk: once, not per container.
  const known = places.map((p) => ({ ...p, mains: p.main ? spellings(p.main) : [], under: p.worktrees ? spellings(p.worktrees) : [], chats: p.chats.map((c) => ({ ...c, dirs: c.dir ? spellings(c.dir) : [] })) }));
  for (const c of containers) {
    const ties = new Set(links(c.Id ?? '').filter((l) => l.how !== 'maybe').map((l) => l.chat));
    for (const p of known) {
      const its = p.chats.filter((x) => ties.has(x.id) || placedIn(c, x.dirs));
      const main = placedIn(c, p.mains);
      if (!its.length && !main && !placedIn(c, p.under)) continue;
      const live = its.filter((x) => !x.archived);
      const from = main ? 'from the main folder' : its.length ? 'from an archived chat' : 'from a deleted chat';
      out[p.key] = [...(out[p.key] ?? []), row(c, now, live, from)];
    }
  }
  const byName = (a: DockerSeen, b: DockerSeen): number => (a.stack ?? '').localeCompare(b.stack ?? '') || (a.service ?? a.name).localeCompare(b.service ?? b.name);
  return Object.fromEntries(Object.entries(out).map(([k, rows]) => [k, [...rows].sort(byName)]));
}

function row(c: Inspected, now: number, live: ReadonlyArray<{ readonly id: string; readonly name: string }>, from: string): DockerSeen {
  const open = asOpen(c);
  const status = c.State?.Status;
  const health = c.State?.Running ? c.State.Health?.Status : undefined;
  const trouble = troubleOf(c, now);
  return {
    id: open.id,
    name: open.name,
    image: open.image,
    state: status === 'restarting' || status === 'paused' ? status : open.running ? 'running' : 'stopped',
    ports: open.ports,
    chats: live.map(({ id, name }) => ({ id, name })),
    ...(live.length ? {} : { from }),
    ...(open.service ? { service: open.service } : {}),
    ...(open.project ? { stack: open.project } : {}),
    ...(health === 'starting' || health === 'healthy' || health === 'unhealthy' ? { health } : {}),
    ...(trouble ? { trouble } : {}),
  };
}
