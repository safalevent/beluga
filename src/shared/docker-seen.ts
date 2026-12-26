/** What a project has in Docker, live (BLG-1840): the daemon publishes it, the screens draw it. Never a container's environment: it holds secrets. */
export interface DockerSeen {
  /** Its short id. */
  readonly id: string;
  readonly name: string;
  readonly service?: string;
  /** Its Compose (or Supabase) project. */
  readonly stack?: string;
  readonly image: string;
  readonly state: 'running' | 'restarting' | 'paused' | 'stopped';
  readonly health?: 'starting' | 'healthy' | 'unhealthy';
  readonly ports: readonly number[];
  /** What is wrong, in plain words. */
  readonly trouble?: string;
  /** The chats that made or use it, those that are there now. */
  readonly chats: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  /** Where it came from, when no chat that is there now has it: "from the main folder", "from an archived chat". */
  readonly from?: string;
}

/** By project id; a chat with no project has its own, by its id. */
export type DockerByProject = Readonly<Record<string, readonly DockerSeen[]>>;

interface Ws {
  readonly id: string;
  readonly chat?: string;
  readonly inChat?: string;
}
interface Proj {
  readonly id: string;
  readonly root: string;
  readonly workspaces: readonly Ws[];
}

const NONE: readonly DockerSeen[] = [];

/** A chat's containers, and the others of its project. A chat and the worktrees it works in are one. */
export function dockerFor(seen: DockerByProject | undefined, projects: readonly Proj[], wsId: string): { readonly mine: readonly DockerSeen[]; readonly others: readonly DockerSeen[]; readonly kin: ReadonlySet<string> } {
  const project = projects.find((p) => p.workspaces.some((w) => w.id === wsId));
  const ws = project?.workspaces.find((w) => w.id === wsId);
  const head = ws?.chat ?? ws?.inChat ?? wsId;
  const kin = new Set([wsId, head, ...(project?.workspaces ?? []).filter((w) => w.chat === head || w.inChat === head).map((w) => w.id)]);
  const all = [...(project?.root ? (seen?.[project.id] ?? NONE) : [...kin].flatMap((id) => seen?.[id] ?? NONE))];
  const isMine = (c: DockerSeen): boolean => c.chats.some((x) => kin.has(x.id));
  return { mine: all.filter(isMine), others: all.filter((c) => !isMine(c)), kin };
}

/** Whose it is, for a chat: who else has it, or where it came from. */
export function dockerWhose(c: DockerSeen, kin: ReadonlySet<string>): string | undefined {
  const others = c.chats.filter((x) => !kin.has(x.id)).map((x) => x.name);
  if (!others.length) return c.from;
  const names = others.length > 2 ? `${others.slice(0, 2).join(', ')} and ${others.length - 2} more` : others.join(' and ');
  return c.chats.length > others.length ? `shared with ${names}` : `used by ${names}`;
}

/** Its state in a word or two. */
export const dockerState = (c: DockerSeen): string => (c.state === 'running' && c.health && c.health !== 'healthy' ? (c.health === 'starting' ? 'Starting' : 'Unhealthy') : { running: 'Running', restarting: 'Restarting', paused: 'Paused', stopped: 'Stopped' }[c.state]);
