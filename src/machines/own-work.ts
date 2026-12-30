import { z } from 'zod';
import { BlockSchema } from '../core/sentinel/needs.js';
import { pickComputer } from '../core/slack/pick.js';
import { rankIn } from '../shared/whale-places.js';

/**
 * Work that only one of your computers does (BLG-1486). Every computer of yours runs your friends
 * network, so a scheduled sentinel kept on two of them, or a friend's ask that reaches two, must
 * still run once. Your computers tell each other what they have (`own.here`, over the network's own
 * channel between your computers), and two duties (net/mesh/duties.ts) pick one runner among the
 * linked ones, with a quiet takeover when it goes:
 *
 *  - `sentinels`: a scheduled run of a sentinel that more than one linked computer keeps runs on the
 *    duty's holder; one the holder doesn't keep runs on the first of those that do (by address). A
 *    sentinel only one computer keeps runs there, as ever. Run Now runs where you asked.
 *  - `asks`: a friend's ask goes to the computer you used last, so it runs where you are
 *    (BLG-1788); one that names a project goes to the one used last of those that have it. When none
 *    can tell when it was used: the one Run New Work On picks, else the duty's holder
 *    (core/gateway/own-asks.ts passes it there). A Slack mention follows the same rule.
 *
 * Never the friends identity and never message delivery: every computer does those.
 */

export const SENTINELS_DUTY = 'sentinels';
export const ASKS_DUTY = 'asks';
export const HERE_CHANNEL = 'own.here';

const MAX_LIST = 500;
const Hex64 = z.string().regex(/^[0-9a-f]{64}$/);

/** What one computer of yours says it has. */
export const OwnHere = z.object({
  /** Its device key (your device set's), so Run New Work On's pick is found. */
  dev: Hex64.optional(),
  /** Its projects, by name. */
  projects: z.array(z.string().min(1).max(200)).max(MAX_LIST).default([]),
  /** Its sentinels that run on a schedule, by id. */
  sentinels: z.array(z.string().min(1).max(100)).max(MAX_LIST).default([]),
  /** The friends it's linked to now (their peer ids): what it can pass on for the others. */
  linked: z.array(z.string().min(1).max(200)).max(5_000).default([]),
  /** When someone last used its keyboard or mouse (ms, to the minute; none: it can't tell, or an older Beluga). Slack mentions and friends' asks go to the one used last. */
  used: z.number().int().nonnegative().optional(),
  /** Whales with a Slack user of their own that it can hear (core/slack/whales): one of your computers does. None: it can't. */
  talks: z.array(z.string().min(1).max(100)).max(MAX_LIST).optional().catch(undefined),
  /** It shows what waits for you on your other computers (BLG-1786); none: an older Beluga. */
  shows: z.boolean().optional(),
  /** It tells the factory that covers for your computers when it is on (BLG-1810); none: it doesn't, so the factory can't know. */
  covers: z.boolean().optional(),
  /** It follows the order you set for your whales (shared/whale-places.ts); none: an older Beluga, which goes by the duty alone. */
  ordered: z.boolean().optional(),
  /** It has been on for a while: from here on it takes its place in that order. Said, so the one before lets go as this one takes over. */
  takes: z.boolean().optional(),
  /** What it lacks for whales it can't run, for your other screens (core/sentinel/needs.ts). */
  blocks: z.array(BlockSchema).max(200).optional().catch(undefined),
  /** How many of your whales it looked at for that. */
  looked: z.number().int().min(0).optional().catch(undefined),
});
export type OwnHere = z.infer<typeof OwnHere>;

/** Your order for one whale, as this computer stands in it. */
export interface Order {
  readonly ids: readonly string[];
  /** This computer's id in it. */
  readonly dev: string;
  readonly takes: boolean;
}

/** On for this long, a computer takes its place in the order: until then the one that ran them meanwhile goes on, and what it did gets here. */
export const TAKES_AFTER_MS = 60_000;
/** A gap this long between two looks: it slept. */
const SLEPT_MS = 60_000;

/**
 * Whether this computer runs the scheduled sentinel `id` now: `have` says which of your other linked
 * computers keep it too, `holder` holds the sentinels duty (an address, or none known).
 */
export function runsScheduled(id: string, self: string, holder: string | undefined, have: ReadonlyMap<string, Pick<OwnHere, 'sentinels' | 'dev' | 'ordered' | 'takes'>>, order?: Order): boolean {
  const keep = [...have].filter(([, h]) => h.sentinels.includes(id));
  const others = keep.map(([addr]) => addr);
  if (!others.length) return true;
  // Only when each of them goes by it too: with one that doesn't, two could think it is theirs.
  if (order?.ids.length && keep.every(([, h]) => h.ordered && h.dev)) {
    const all = [{ addr: self, dev: order.dev, takes: order.takes }, ...keep.map(([addr, h]) => ({ addr, dev: h.dev!.slice(0, 16), takes: h.takes === true }))];
    const able = all.some((x) => x.takes) ? all.filter((x) => x.takes) : all;
    return able.sort((a, b) => rankIn(order.ids, a.dev) - rankIn(order.ids, b.dev) || (a.addr < b.addr ? -1 : 1))[0]!.addr === self;
  }
  if (holder === self) return true;
  if (holder !== undefined && others.includes(holder)) return false;
  return [self, ...others].sort()[0] === self;
}

type AskComputer = Pick<OwnHere, 'dev' | 'projects' | 'used'>;

export interface AskPlace {
  readonly self: string;
  /** This computer: its device key, its projects by name, when it was last used. */
  readonly here: AskComputer;
  /** Your other linked computers, by address. */
  readonly siblings: ReadonlyMap<string, AskComputer>;
  /** The asks duty's holder, if one is known. */
  readonly holder?: string | undefined;
  /** The project the ask names. */
  readonly project?: string | undefined;
  /** Run New Work On as synced: a computer's device id, or `here` / `best` (no computer named). */
  readonly runOn?: string | undefined;
}

/** Which computer of yours (its address) a friend's ask goes to: the same answer on every computer that knows the same. */
export function askGoesTo(p: AskPlace): string {
  const others = [...p.siblings].map(([address, h]) => ({ address, projects: h.projects, used: h.used }));
  return pickComputer({ self: { address: p.self, projects: p.here.projects, used: p.here.used }, others, project: p.project, fallback: unusedGoesTo(p) });
}

/** Where it goes when no computer can say when it was used. */
function unusedGoesTo(p: AskPlace): string {
  const all = new Map<string, AskComputer>([[p.self, p.here], ...p.siblings]);
  if (p.project) {
    const having = [...all].filter(([, h]) => h.projects.includes(p.project!)).map(([addr]) => addr);
    if (having.length) return p.holder !== undefined && having.includes(p.holder) ? p.holder : having.sort()[0]!;
  }
  if (p.runOn && /^[0-9a-f]{16}$/.test(p.runOn)) {
    const picked = [...all].find(([, h]) => h.dev?.slice(0, 16) === p.runOn)?.[0];
    if (picked) return picked;
  }
  return p.holder !== undefined && all.has(p.holder) ? p.holder : p.self;
}

/**
 * How lately a computer was used to count as the one in use. What another says of itself is up to
 * about two minutes old (looked at each minute, kept to the minute, said every 15 seconds).
 */
export const IN_USE_MS = 3 * 60_000;

/**
 * Which other computers of yours show what a friend's ask on this one waits for (BLG-1786): those in
 * use now, and those that can't tell. With none known to be in use, all of them. An older Beluga
 * can't show it, so it never counts as the one in use.
 */
export function askShowsOn(here: Pick<OwnHere, 'used'>, siblings: ReadonlyMap<string, Pick<OwnHere, 'used' | 'shows'>>, now: number): string[] {
  const inUse = (h: Pick<OwnHere, 'used'>): boolean => h.used !== undefined && now - h.used < IN_USE_MS;
  const able = [...siblings].filter(([, h]) => h.shows);
  const known = inUse(here) || able.some(([, h]) => inUse(h));
  return able.filter(([, h]) => !known || h.used === undefined || inUse(h)).map(([addr]) => addr);
}

/** What OwnWork needs of this computer's network (net/mesh/mesh.ts, wired in own-work-launch.ts). */
export interface OwnWorkPort {
  /** This computer's address on the network. */
  readonly self: string;
  readonly duties: { offer(duty: string, on?: boolean): void; holder(duty: string): string | undefined };
  send(channel: string, payload: unknown, to?: string): number;
}

export interface OwnWorkOptions {
  readonly port: OwnWorkPort;
  /** What this computer has now. */
  readonly here: () => OwnHere;
  /** Run New Work On as synced (prefs.runOn). */
  readonly runOn: () => string | undefined;
  /** Your order for a whale, by place ids; empty or none: the duty decides. */
  readonly orderOf?: (id: string) => readonly string[];
  /** This computer's id in it. */
  readonly dev?: string;
  readonly now?: () => number;
}

/** Your other computers' word on what they have, and the two one-runner rules over it. */
export class OwnWork {
  private readonly theirs = new Map<string, OwnHere>();
  private said = '';
  /** When this computer was last used, as it told the others: they all judge by the same times. */
  private saidUsed: number | undefined;

  private onSince: number;
  private lastLook: number;
  /** It takes its place in the order, as it told the others. */
  private takes = false;

  constructor(private readonly opts: OwnWorkOptions) {
    this.onSince = this.lastLook = this.now();
    opts.port.duties.offer(SENTINELS_DUTY);
    opts.port.duties.offer(ASKS_DUTY);
  }

  get self(): string {
    return this.opts.port.self;
  }

  private now(): number {
    return this.opts.now?.() ?? Date.now();
  }

  /** Whether it has been on long enough to take its place; a computer that slept starts again. */
  private look(): void {
    const now = this.now();
    if (now - this.lastLook > SLEPT_MS) this.onSince = now;
    this.lastLook = now;
    this.takes = now - this.onSince >= TAKES_AFTER_MS;
  }

  /** Say what this computer has: to one that just linked (`to`), or to all when it changed (`force`: anyway). */
  announce(to?: string, force = false): void {
    // All hear it as it takes its place, never one alone.
    if (!to) this.look();
    const here: OwnHere = { ...this.opts.here(), ...(this.opts.orderOf ? { ordered: true, takes: this.takes } : {}) };
    const text = JSON.stringify(here);
    if (!to && !force && text === this.said) return;
    if (!to) {
      this.said = text;
      this.saidUsed = here.used;
    }
    this.opts.port.send(HERE_CHANNEL, here, to);
  }

  /** A computer of yours linked (it hears this one at once) or went (what it said goes with it). */
  sibling(addr: string, up: boolean): void {
    if (up) this.announce(addr);
    else this.theirs.delete(addr);
  }

  /** What another computer of yours said on `own.here`. → whether it was that. */
  heard(from: string, channel: string, payload: unknown): boolean {
    if (channel !== HERE_CHANNEL) return false;
    const parsed = OwnHere.safeParse(payload);
    if (parsed.success) this.theirs.set(from, parsed.data);
    return true;
  }

  /** Run the scheduled sentinel `id` here now. */
  scheduledHere(id: string): boolean {
    const ids = this.opts.orderOf?.(id) ?? [];
    const { dev } = this.opts;
    return runsScheduled(id, this.self, this.opts.port.duties.holder(SENTINELS_DUTY), this.theirs, dev ? { ids, dev, takes: this.takes } : undefined);
  }

  /** Hear the whale `id` here now: the same one of your computers that would run it, of those that can hear it. */
  hearsHere(id: string): boolean {
    const ids = this.opts.orderOf?.(id) ?? [];
    const { dev } = this.opts;
    const can = new Map([...this.theirs].map(([addr, h]) => [addr, { ...h, sentinels: h.talks ?? [] }]));
    return runsScheduled(id, this.self, this.opts.port.duties.holder(SENTINELS_DUTY), can, dev ? { ids, dev, takes: this.takes } : undefined);
  }

  /** Where a friend's ask naming `project` goes (an address; this computer's own when here). */
  askTarget(project?: string): string {
    const here = this.opts.here();
    return askGoesTo({ self: this.self, here: { ...here, used: this.saidUsed ?? here.used }, siblings: this.theirs, holder: this.opts.port.duties.holder(ASKS_DUTY), project, runOn: this.opts.runOn() });
  }

  /** The other computers of yours that show what waits for you here, now. */
  askShowsOn(): string[] {
    return askShowsOn(this.opts.here(), this.theirs, Date.now());
  }

  /** Another computer of yours that is linked to `peerId` now and said so. */
  linkedVia(peerId: string): string | undefined {
    for (const [addr, h] of this.theirs) if (h.linked.includes(peerId)) return addr;
    return undefined;
  }

  /** What each of your other linked computers said it has, by address. */
  heardFrom(): ReadonlyMap<string, OwnHere> {
    return this.theirs;
  }

  /** What this computer says it has. */
  here(): OwnHere {
    return this.opts.here();
  }

  /** The computers of yours heard from, by address. */
  siblings(): string[] {
    return [...this.theirs.keys()];
  }
}

const all = new WeakMap<object, OwnWork>();
export const attachOwnWork = (session: object, own: OwnWork | undefined): void => void (own ? all.set(session, own) : all.delete(session));
/** This session's OwnWork while your friends network runs here. */
export const ownWorkOf = (session: object): OwnWork | undefined => all.get(session);
