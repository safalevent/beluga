/**
 * One bell for every computer (BLG-790), as plain data: a computer's notice shown once through
 * this app (its name on it, Do Not Disturb here silencing it), what it's about tagged with the
 * computer so opening or answering it acts there, and every computer's counts summed for the bell
 * and the Dock. Browser-safe.
 */
import { type AskedBy, askedByOf } from '../shared/asked-by.js';
import { teamOf } from '../factory/sentinel-rule.js';

/** A notice as a screen is asked to show it (the notify capability's argument). */
export interface RawNotice {
  readonly title: string;
  readonly body: string;
  readonly sound: boolean;
  readonly channel?: string;
  readonly approval?: string;
  readonly task?: string;
  readonly [key: string]: unknown;
}

const TAGGED = /^m:([0-9a-f]{16}):([\s\S]*)$/;

/** What a notice is about (a conversation, a request), on computer `machine`. */
export const tagFor = (machine: string, id: string): string => `m:${machine}:${id}`;

/** Which computer a tagged id is on, and the id there (none: this Mac's). */
export function untag(value: string | undefined): { readonly machine?: string; readonly id?: string } {
  if (value === undefined) return {};
  const m = TAGGED.exec(value);
  return m ? { machine: m[1]!, id: m[2]! } : { id: value };
}

/** A computer's notice as this app shows it: its name in the title, what it's about tagged with it. */
export function machineNotice(machine: { readonly id: string; readonly name: string }, raw: RawNotice): RawNotice {
  return {
    ...raw,
    title: `${machine.name} · ${raw.title}`,
    ...(raw.channel !== undefined ? { channel: tagFor(machine.id, raw.channel) } : {}),
    ...(raw.approval !== undefined ? { approval: tagFor(machine.id, raw.approval) } : {}),
    ...(raw.task !== undefined ? { task: tagFor(machine.id, raw.task) } : {}),
  };
}

/** The item a notice is about, for showing it once however many times it comes (a link dialled again replays). */
export const noticeKey = (machine: string, raw: RawNotice): string => [machine, raw.approval ?? raw.task ?? raw.channel ?? '', raw.title, raw.body].join('\u0000');

/** Each item once within `ttlMs`; the oldest forgotten past `max`. */
export class OnceEach {
  private readonly seen = new Map<string, number>();

  constructor(
    private readonly ttlMs = 10 * 60_000,
    private readonly max = 500,
  ) {}

  first(key: string, now = Date.now()): boolean {
    const at = this.seen.get(key);
    if (at !== undefined && now - at < this.ttlMs) return false;
    this.seen.delete(key);
    this.seen.set(key, now);
    while (this.seen.size > this.max) this.seen.delete(this.seen.keys().next().value!);
    return true;
  }
}

interface Mirrorable {
  readonly approvals: readonly { readonly id: string; readonly mirror?: string }[];
  readonly gateway: { readonly tasks: readonly { readonly id: string; readonly mirrored?: true }[] };
  readonly inbox: readonly { readonly ref?: string }[];
}

/**
 * `state` without the friends' requests it only shows for another computer of yours (BLG-1786), so
 * one that shows on several counts once; `here`: this computer's own cards, whose originals go too.
 */
export function withoutMirrors<S extends Mirrorable>(state: S, here: readonly { readonly mirror?: string }[] = []): S {
  const shownHere = new Set(here.flatMap((a) => (a.mirror ? [a.mirror] : [])));
  const out = new Set(state.approvals.filter((a) => a.mirror !== undefined || shownHere.has(a.id)).map((a) => a.id));
  if (!out.size && !state.gateway.tasks.some((t) => t.mirrored)) return state;
  const originals = new Set(state.approvals.flatMap((a) => (out.has(a.id) && 'task' in a && typeof a.task === 'string' ? [a.task] : [])));
  return {
    ...state,
    approvals: state.approvals.filter((a) => !out.has(a.id)),
    // Without its card a request would stand for itself (companion/needs-you.ts), so it goes with it.
    gateway: { ...state.gateway, tasks: state.gateway.tasks.filter((t) => !t.mirrored && !originals.has(t.id)) },
    inbox: state.inbox.filter((n) => n.ref === undefined || !out.has(n.ref)),
  };
}

/** What the bell, the Dock and the menu bar count. */
export interface Counts {
  readonly new: number;
  readonly waiting: number;
  readonly working: number;
}

/** This Mac's counts with every computer's added. */
export function sumCounts(here: Counts, computers: readonly Counts[]): Counts {
  return computers.reduce((a, b) => ({ new: a.new + b.new, waiting: a.waiting + b.waiting, working: a.working + b.working }), here);
}

/**
 * Work another device of yours asked for (BLG-1341): its questions, approvals and notices belong to
 * that device. While the asker is around (linked, or heard lately: `askers`), this computer shows
 * them without ringing: no desktop notification and no count on its own bell or Dock. An asker gone
 * longer is left out of `askers`, so this computer rings after all and nothing waits unseen.
 */
interface AskedWork {
  readonly projects: readonly { readonly workspaces: readonly { readonly id: string; readonly askedBy?: AskedBy }[] }[];
  readonly sentinel?: { readonly items: readonly { readonly id: string; readonly askedBy?: AskedBy }[] };
}

/** An unlocked sentinel on a factory asks as itself (factory/sentinel-rule.ts): its owner is who hears of it. */
function ownerOf(state: AskedWork, by: AskedBy | undefined): AskedBy | undefined {
  const team = teamOf(by?.id);
  if (!by || !team) return by;
  const now = askedByOf(state.sentinel?.items.find((s) => s.id === team.sentinel)?.askedBy);
  return { kind: 'member', id: now?.id ?? team.owner, name: now?.name ?? 'its owner', sentinel: true };
}

/** Who asked for the work a channel (`ws:<id>`) is, if another device did. */
export function askedByOfChannel(state: AskedWork, channel: string | undefined): AskedBy | undefined {
  if (!channel?.startsWith('ws:')) return undefined;
  const id = channel.slice(3);
  for (const p of state.projects) {
    const ws = p.workspaces.find((w) => w.id === id);
    if (ws) return ownerOf(state, askedByOf(ws.askedBy));
  }
  return undefined;
}

/** The asker a channel's notices ring on instead of here: one that's around; undefined: they ring here. */
export function ringsElsewhere(state: AskedWork & { readonly askers: Readonly<Record<string, boolean>> }, channel: string | undefined): AskedBy | undefined {
  const by = askedByOfChannel(state, channel);
  return by && state.askers[by.id] !== undefined ? by : undefined;
}

interface Counted extends AskedWork {
  readonly askers: Readonly<Record<string, boolean>>;
  readonly approvals: readonly { readonly channel?: string }[];
  readonly questions: readonly { readonly channel?: string }[];
  readonly inbox: readonly { readonly channel?: string }[];
}

/** `state` as this computer's own bell and Dock count it: without the work whose asker is around. */
export function withoutAskedElsewhere<S extends Counted>(state: S): S {
  if (!Object.keys(state.askers).length) return state;
  const away = (c: string | undefined): boolean => ringsElsewhere(state, c) === undefined;
  const mine = <T extends { readonly id: string; readonly askedBy?: AskedBy }>(w: T): boolean => away(`ws:${w.id}`);
  const projects = state.projects.map((p) => (p.workspaces.every(mine) ? p : { ...p, workspaces: p.workspaces.filter(mine) }));
  return { ...state, projects, approvals: state.approvals.filter((a) => away(a.channel)), questions: state.questions.filter((q) => away(q.channel)), inbox: state.inbox.filter((n) => away(n.channel)) };
}
