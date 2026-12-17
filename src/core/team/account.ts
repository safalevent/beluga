import { EventEmitter } from 'node:events';
import { z } from 'zod';
import type { BelugaInfo, Feature } from '../../net/mesh/features.js';
import type { ProjectTeam, TeamOffer, TeamState } from './model.js';
import type { Member } from './roster.js';

/**
 * Team-ups follow your account across your computers (BLG-1476). One computer of yours runs your
 * friends network at a time (machines/always-on.ts), and it keeps every team-up of yours: the team
 * files (teams.json, team-roster.json, team-outbox.json) travel with the network like friends and
 * chats do. A team link says which computer has its project and that project's id there.
 *
 * The computer that is you (the hub) speaks for the whole account to friends: it finds teammates
 * for the projects of every computer of yours it can reach, forms the links, keeps the roster and
 * holds the courier's outbox. What a team does inside a project (the board, plans, knocks, .env
 * files) runs on the computer that has it (a satellite): the hub passes a friend's frames for that
 * project to it over your own device link, unread, and sends its frames out as they are. Acks find
 * their way back by frame id, so a frame waits in the friend's outbox until the project's own
 * computer took it, even while that computer is asleep.
 *
 * A project on another computer is keyed `<computer id>:<project id>` on the hub (project ids are a
 * hash of the folder, so two computers often share one); its own computer keys it by its id alone.
 * On disk the hub writes which computer it is, so the next hub reads every key as it meant it.
 */

// ---- project keys

/** A project as the computer `here` keys it: its id alone when it's here (or nothing knows computers). */
export const refOf = (here: string | undefined, machine: string | undefined, projectId: string): string => (!here || !machine || machine === here ? projectId : `${machine}:${projectId}`);

/** Which computer a key is on (`here` for a bare id) and the project's id there. */
export function splitRef(here: string | undefined, ref: string): { readonly machine: string | undefined; readonly projectId: string } {
  const i = ref.indexOf(':');
  return i < 0 ? { machine: here, projectId: ref } : { machine: ref.slice(0, i), projectId: ref.slice(i + 1) };
}

/** A key written by the computer `writer`, as the computer `here` keys it. */
export const rebase = (ref: string, writer: string | undefined, here: string | undefined): string => {
  const { machine, projectId } = splitRef(writer, ref);
  return refOf(here, machine, projectId);
};

export const isHereRef = (ref: string): boolean => !ref.includes(':');

// ---- the relay's frames (on a device link between two computers of yours)

const machineId = z.string().regex(/^[0-9a-f]{16}$/);
const peer = z.string().min(1).max(200);
const projectKey = z.string().min(1).max(120);
const callId = z.number().int().min(0);

export const RelayProject = z.object({ id: projectKey, name: z.string().max(200), key: z.string().min(1).max(400), label: z.string().max(200) });
export type RelayProject = z.infer<typeof RelayProject>;

const RelayLink = z.object({ id: z.string().min(1).max(60), peerId: peer, projectId: projectKey, theirProject: z.string().max(200), since: z.number().int().min(0) });
const RelayMember = z.object({ peerId: peer, name: z.string().max(80), since: z.number().int().min(0), on: z.boolean(), at: z.number().int().min(0), by: z.string().max(80).optional() });
const RelayFriend = z.object({ peerId: peer, name: z.string().max(200), linked: z.boolean(), beluga: z.object({ version: z.string().max(80), can: z.array(z.string().max(80)).max(200) }).optional() });

/** The hello a satellite opens its link with. */
export const TEAM_RELAY_HELLO = JSON.stringify({ t: 'team-relay', v: 1 });

/** Computer → hub. */
export const SatFrame = z.discriminatedUnion('t', [
  z.object({ t: z.literal('team-relay'), v: z.number().int() }),
  z.object({ t: z.literal('projects'), list: z.array(RelayProject).max(200) }),
  z.object({ t: z.literal('out'), to: peer, p: z.unknown() }),
  z.object({ t: z.literal('mail'), id: callId, to: peer, p: z.unknown() }),
  z.object({ t: z.literal('call'), id: callId, op: z.enum(['answer', 'leave', 'remove', 'befriend']), projectId: projectKey, peerId: peer.optional(), yes: z.boolean().optional() }),
]);
export type SatFrame = z.infer<typeof SatFrame>;
export type SatCall = Extract<SatFrame, { t: 'call' }>;

/** What a computer of yours needs of the hub's team state: its own links and rosters, and what its screens show. */
export const HubState = z.object({
  t: z.literal('state'),
  self: peer,
  friends: z.array(RelayFriend).max(5_000),
  mailAfterMs: z.number().int().min(0).optional(),
  links: z.array(RelayLink).max(2_000),
  rosters: z.record(projectKey, z.array(RelayMember).max(200)),
  // The hub's own view, as it published it for this computer's projects (TeamState's shape, checked there).
  offers: z.array(z.unknown()).max(2_000),
  teams: z.record(projectKey, z.unknown()),
  teamUp: z.record(projectKey, z.unknown()).optional(),
});
export type HubState = z.infer<typeof HubState>;

export const HubFrame = z.discriminatedUnion('t', [
  HubState,
  z.object({ t: z.literal('in'), from: peer, p: z.unknown() }),
  z.object({ t: z.literal('up'), peerId: peer }),
  z.object({ t: z.literal('ret'), id: callId, ok: z.boolean(), value: z.unknown().optional(), error: z.string().max(500).optional() }),
]);
export type HubFrame = z.infer<typeof HubFrame>;

function parse<T>(schema: z.ZodType<T>, text: string): T | undefined {
  try {
    const parsed = schema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

export const isTeamRelayHello = (text: string): boolean => parse(SatFrame, text)?.t === 'team-relay';

/** The link between two computers of yours (a MessageSocket, or a pair in tests). */
export interface RelayPort {
  readonly isOpen: boolean;
  send(text: string): void;
  on(event: 'message', fn: (text: string) => void): unknown;
  once(event: 'close', fn: () => void): unknown;
  close(code?: number, reason?: string): void;
}

const words = (err: unknown): string => (err instanceof Error ? err.message : String(err)).slice(0, 500);

// ---- the hub: the computer that is you

/** What the hub needs of the team service on the computer that is you (service.ts). */
export interface HubHost {
  sendTeam(peerId: string, payload: unknown): boolean;
  mail(peerId: string, payload: unknown): Promise<boolean>;
  /** What one computer of yours should have now. */
  stateFor(machine: string): Omit<HubState, 't'>;
  /** A computer's projects changed (or it came or went). */
  projectsChanged(): void;
  /** An action taken on a computer of yours, for one of its projects. */
  act(machine: string, call: SatCall): Promise<unknown>;
  log?(line: string): void;
}

const MAX_RELAYED = 5_000;

export class TeamHub {
  private readonly sats = new Map<string, { port: RelayPort; sent?: string }>();
  /** Each computer's projects, as it last said (kept while it's away, so matching stays the same). */
  private readonly known = new Map<string, readonly RelayProject[]>();
  /** Frames a computer sent out, by frame id: their acks go back to it. */
  private readonly relayed = new Map<string, string>();

  constructor(private readonly host: HubHost) {}

  /** A computer of yours opened its relay (its hello is read already). An older link of it goes. */
  attach(machine: string, port: RelayPort): void {
    if (!machineId.safeParse(machine).success) return port.close(4001, 'Not a computer of yours');
    const old = this.sats.get(machine);
    this.sats.set(machine, { port });
    old?.port.close(1000, 'A newer link');
    port.on('message', (text) => void this.take(machine, port, text));
    port.once('close', () => {
      if (this.sats.get(machine)?.port === port) this.sats.delete(machine);
    });
    this.push(machine);
  }

  /** Every computer's projects (the hub's own are not here). */
  projects(): ReadonlyArray<RelayProject & { readonly machine: string }> {
    return [...this.known].flatMap(([machine, list]) => list.map((p) => ({ ...p, machine })));
  }

  online(machine: string): boolean {
    return Boolean(this.sats.get(machine)?.port.isOpen);
  }

  /** A friend's frame for a project on that computer: passed on unread. False: it's away (the friend sends it again). */
  forward(machine: string, from: string, payload: unknown): boolean {
    return this.send(machine, { t: 'in', from, p: payload });
  }

  /** An ack for a frame a computer of yours sent: back to it. */
  ack(from: string, frameId: string, payload: unknown): boolean {
    const machine = this.relayed.get(frameId);
    if (!machine) return false;
    this.relayed.delete(frameId);
    this.forward(machine, from, payload);
    return true;
  }

  /** A friend's link came up: the computers flush what waits for them. */
  up(peerId: string): void {
    for (const machine of this.sats.keys()) this.send(machine, { t: 'up', peerId });
  }

  /** Tell each computer (or one) what it should have now; only what changed goes. */
  push(only?: string): void {
    for (const [machine, sat] of this.sats) {
      if (only && machine !== only) continue;
      const text = JSON.stringify({ t: 'state', ...this.host.stateFor(machine) } satisfies HubState);
      if (text === sat.sent || !sat.port.isOpen) continue;
      sat.sent = text;
      sat.port.send(text);
    }
  }

  stop(): void {
    for (const sat of this.sats.values()) sat.port.close(1000, 'Your network moved');
    this.sats.clear();
  }

  private send(machine: string, frame: HubFrame): boolean {
    const port = this.sats.get(machine)?.port;
    if (!port?.isOpen) return false;
    port.send(JSON.stringify(frame));
    return true;
  }

  private async take(machine: string, port: RelayPort, text: string): Promise<void> {
    const frame = parse(SatFrame, text);
    if (!frame || this.sats.get(machine)?.port !== port) return;
    switch (frame.t) {
      case 'projects':
        this.known.set(machine, frame.list);
        return this.host.projectsChanged();
      case 'out': {
        const f = (frame.p as { f?: unknown } | null)?.f;
        if (typeof f === 'string') {
          this.relayed.set(f, machine);
          if (this.relayed.size > MAX_RELAYED) this.relayed.delete(this.relayed.keys().next().value!);
        }
        this.host.sendTeam(frame.to, frame.p);
        return;
      }
      case 'mail': {
        const ok = await this.host.mail(frame.to, frame.p).catch(() => false);
        this.send(machine, { t: 'ret', id: frame.id, ok });
        return;
      }
      case 'call':
        try {
          const value = await this.host.act(machine, frame);
          this.send(machine, { t: 'ret', id: frame.id, ok: true, ...(value === undefined ? {} : { value }) });
        } catch (err) {
          this.send(machine, { t: 'ret', id: frame.id, ok: false, error: words(err) });
        }
        return;
      default:
        return;
    }
  }
}

// ---- a satellite: another computer of yours, with projects of its own

const CALL_MS = 30_000;

/**
 * The team service's mesh on a computer that isn't you on the network now: everything goes through
 * the hub. Friends are who the hub says, linked when the hub is linked to them and this link is up.
 */
export class TeamSatellite extends EventEmitter {
  private port: RelayPort | undefined;
  private state: HubState | undefined;
  private friends = new Map<string, z.infer<typeof RelayFriend>>();
  private list: readonly RelayProject[] | undefined;
  private seq = 0;
  private readonly waiting = new Map<number, { resolve: (v: { ok: boolean; value?: unknown; error?: string }) => void; timer: NodeJS.Timeout }>();

  constructor(
    private selfId: string,
    /** The hub's name, for errors. */
    private readonly hubName: () => string = () => 'The computer that is you',
  ) {
    super();
  }

  get peerId(): string {
    return this.selfId;
  }

  get mailAfterMs(): number | undefined {
    return this.state?.mailAfterMs;
  }

  /** The link to the hub came up (or went: undefined). */
  setPort(port: RelayPort | undefined): void {
    if (port === this.port) return;
    this.port?.close(1000, 'A newer link');
    this.port = port;
    this.settle('The link to it dropped before it answered; try again');
    if (!port) return;
    port.on('message', (text) => this.take(port, text));
    port.once('close', () => {
      if (this.port !== port) return;
      this.port = undefined;
      this.settle('The link to it dropped before it answered; try again');
    });
    if (this.list) port.send(JSON.stringify({ t: 'projects', list: [...this.list] } satisfies SatFrame));
  }

  get live(): boolean {
    return Boolean(this.port?.isOpen);
  }

  // TeamMesh
  isFriend(peerId: string): boolean {
    return this.friends.has(peerId);
  }
  isLinked(peerId: string): boolean {
    return this.live && Boolean(this.friends.get(peerId)?.linked);
  }
  nameFor(peerId: string): string {
    return this.friends.get(peerId)?.name ?? peerId.slice(0, 8);
  }
  belugaOf(peerId: string): BelugaInfo | undefined {
    return this.friends.get(peerId)?.beluga;
  }
  sendTeam(peerId: string, payload: unknown): boolean {
    if (!this.live) return false;
    this.port!.send(JSON.stringify({ t: 'out', to: peerId, p: payload } satisfies SatFrame));
    return this.isLinked(peerId);
  }
  async mail(peerId: string, _t: 'team', payload: unknown): Promise<boolean> {
    const got = await this.ask((id) => ({ t: 'mail', id, to: peerId, p: payload }));
    return got.ok;
  }
  offer(_features: readonly Feature[], _on: boolean): void {
    // The hub says what your Beluga takes.
  }

  /** This computer's GitHub projects, for the hub to match with friends'. */
  projects(list: readonly RelayProject[]): void {
    if (JSON.stringify(list) === JSON.stringify(this.list)) return;
    this.list = list;
    if (this.live) this.port!.send(JSON.stringify({ t: 'projects', list: [...list] } satisfies SatFrame));
  }

  /** An action for one of this computer's projects: it runs on the hub. */
  async call(op: SatCall['op'], projectId: string, peerId?: string, yes?: boolean): Promise<unknown> {
    if (!this.live) throw new Error(`${this.hubName()} keeps your team-ups and can’t be reached right now: try again in a moment`);
    const got = await this.ask((id) => ({ t: 'call', id, op, projectId, ...(peerId ? { peerId } : {}), ...(yes === undefined ? {} : { yes }) }));
    if (!got.ok) throw new Error(got.error ?? 'It didn’t work');
    return got.value;
  }

  /** What the hub said last. */
  get last(): HubState | undefined {
    return this.state;
  }

  private ask(frame: (id: number) => SatFrame): Promise<{ ok: boolean; value?: unknown; error?: string }> {
    if (!this.live) return Promise.resolve({ ok: false, error: `${this.hubName()} can’t be reached right now` });
    const id = ++this.seq;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id);
        resolve({ ok: false, error: `${this.hubName()} didn’t answer in time` });
      }, CALL_MS);
      timer.unref?.();
      this.waiting.set(id, { resolve, timer });
      this.port!.send(JSON.stringify(frame(id)));
    });
  }

  private settle(error: string): void {
    for (const [id, w] of this.waiting) {
      clearTimeout(w.timer);
      w.resolve({ ok: false, error });
      this.waiting.delete(id);
    }
  }

  private take(port: RelayPort, text: string): void {
    if (port !== this.port) return;
    const frame = parse(HubFrame, text);
    if (!frame) return;
    switch (frame.t) {
      case 'state': {
        const before = new Set([...this.friends.values()].filter((f) => f.linked).map((f) => f.peerId));
        this.state = frame;
        this.selfId = frame.self;
        this.friends = new Map(frame.friends.map((f) => [f.peerId, f]));
        this.emit('state', frame);
        // Friends linked since: what waits for them goes now.
        for (const f of frame.friends) if (f.linked && !before.has(f.peerId)) this.emit('link', f.peerId);
        return;
      }
      case 'in':
        this.emit('team', frame.from, frame.p);
        return;
      case 'up':
        this.emit('link', frame.peerId);
        return;
      case 'ret': {
        const w = this.waiting.get(frame.id);
        if (!w) return;
        this.waiting.delete(frame.id);
        clearTimeout(w.timer);
        w.resolve({ ok: frame.ok, ...(frame.value === undefined ? {} : { value: frame.value }), ...(frame.error ? { error: frame.error } : {}) });
        return;
      }
      default:
        return;
    }
  }
}

/** The hub's view for a computer, as its screens take it (checked loosely: it comes from your own computer). */
export const viewFromHub = (s: HubState): Pick<TeamState, 'offers' | 'teams' | 'teamUp'> => ({
  offers: s.offers as TeamOffer[],
  teams: s.teams as Record<string, ProjectTeam>,
  ...(s.teamUp ? { teamUp: s.teamUp as NonNullable<TeamState['teamUp']> } : {}),
});

export const membersFromHub = (list: readonly z.infer<typeof RelayMember>[]): Member[] => list.map((m) => ({ ...m }));

// ---- where a session's satellite comes from (machines/team-relay.ts sets it)

/** This computer's part in your account's team-ups, as the device link gives it. */
export interface TeamRelaySource {
  /** This computer's id among your devices (none: no device set here). */
  here(): string | undefined;
  /** The satellite while another computer of yours is you on the network. */
  satellite(): TeamSatellite | undefined;
  onChange(fn: () => void): () => void;
}

const sources = new WeakMap<object, TeamRelaySource>();
const sourceWatchers = new WeakMap<object, Set<() => void>>();
export const teamRelayOf = (session: object): TeamRelaySource | undefined => sources.get(session);
export function attachTeamRelay(session: object, source: TeamRelaySource | undefined): void {
  if (source) sources.set(session, source);
  else sources.delete(session);
  for (const fn of sourceWatchers.get(session) ?? []) fn();
}
/** Called when the source is attached or goes (its own changes are its onChange). */
export function watchTeamRelay(session: object, fn: () => void): () => void {
  const set = sourceWatchers.get(session) ?? new Set<() => void>();
  sourceWatchers.set(session, set);
  set.add(fn);
  return () => void set.delete(fn);
}
