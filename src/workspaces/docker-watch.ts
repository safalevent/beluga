import type { ChildProcess } from 'node:child_process';
import { readNewest } from '../core/place-file.js';
import { spawn } from '../core/proc.js';
import { type FSWatcher, existsSync, readFileSync, watch } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import type { StepRecord } from '../shared/steps.js';
import { type Inspected, LOOK_MS, allContainers, asOpen, docker, dockerBin, inspectContainers, placedIn, spellings } from './docker.js';
import { type DockerCommand, type DockerKind, dockerCommand } from './docker-commands.js';
import type { DockerLink, DockerPlace, How } from './docker-rules.js';
import { writeJson } from './store.js';

/**
 * Which chat made or uses what in Docker (BLG-1838). One `docker events` for the whole daemon says what
 * is made and what goes, on the engine the docker command uses (its active context: Docker Desktop,
 * OrbStack, Colima or another). Two things tie something to a chat:
 *
 * - Docker's own words: Compose or the Supabase CLI ran in its folder, or it mounts something there.
 * - An agent's command that can make such a thing was running when it was made. Two chats' commands at
 *   once: each gets a `maybe`, which never counts as the maker.
 *
 * What has no link is unknown: nothing here guesses. The links are kept in ~/.beluga/docker.json, by
 * engine, and checked against what Docker has each time the events start.
 *
 * Nothing polls. With Docker stopped, nothing runs: its socket showing up, a change of context or an
 * agent's docker command starts the events again.
 */

export interface DockerThing {
  readonly kind: DockerKind;
  /** A container's or network's full id; a volume's name; an image's name or id. */
  readonly id: string;
  readonly name: string;
  /** Its Compose (or Supabase) project. */
  readonly project?: string;
  /** When it was made. */
  readonly at: number;
  readonly links: readonly DockerLink[];
}

interface Book {
  readonly engines: Readonly<Record<string, readonly DockerThing[]>>;
}

/** One line of `docker events`. */
export interface DockerEvent {
  readonly Type?: string;
  readonly Action?: string;
  readonly Actor?: { readonly ID?: string; readonly Attributes?: Readonly<Record<string, string>> };
}

/** An agent's command, for as long as it can make something. */
interface Running {
  readonly step: string;
  readonly chat: string;
  readonly cwd?: string;
  readonly does: DockerCommand;
  readonly from: number;
  /** Unset: it still runs. */
  readonly until?: number;
}

/** What makes something, or starts it again. */
const MAKES = ['create', 'start', 'pull', 'tag', 'load'];
/** What only changes how a container is doing. */
const STATES = ['die', 'stop', 'oom', 'pause', 'unpause', 'health_status'];
const EVENTS = [...MAKES, ...STATES, 'destroy', 'rename', 'delete'];
/** Events come in bursts (a stack that starts): one look for them all. */
const LOOK_AFTER_MS = 400;
/** Events can come a moment after the command that made them ended. */
const LATE_MS = 3_000;
/** A background command's step ends at once, and it goes on (a pull first, then the containers). */
const BACKGROUND_MS = 10 * 60_000;
const SAVE_MS = 1_000;
/** A socket shows up before its engine answers. */
const TRY_AGAIN_MS = [1_000, 4_000, 15_000];
const MAX_THINGS = 2_000;

export interface DockerWatchOptions {
  readonly file: string;
  /** The chats and worktrees there now. */
  readonly places: () => readonly DockerPlace[];
  readonly now?: () => number;
  /** Every container, each time something about one changed (none: Docker stopped). */
  readonly seen?: (containers: readonly Inspected[]) => void;
}

export class DockerWatch {
  private book: Book;
  private engine = '';
  private child?: ChildProcess;
  private starting?: Promise<void>;
  private stopped = true;
  private commands: readonly Running[] = [];
  private watchers: FSWatcher[] = [];
  private saveTimer?: NodeJS.Timeout;
  private retry?: NodeJS.Timeout;
  private readonly now: () => number;

  constructor(private readonly opts: DockerWatchOptions) {
    this.now = opts.now ?? Date.now;
    this.book = load(opts.file);
  }

  /** What is known of this engine's things that have a link. */
  get things(): readonly DockerThing[] {
    return this.book.engines[this.engine] ?? [];
  }

  linksOf(kind: DockerKind, id: string): readonly DockerLink[] {
    return this.things.find((t) => t.kind === kind && t.id === id)?.links ?? [];
  }

  start(): void {
    this.stopped = false;
    this.followContext();
    void this.connect();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.retry);
    clearTimeout(this.lookTimer);
    for (const w of this.watchers) w.close();
    this.watchers = [];
    this.child?.kill();
    this.child = undefined;
    if (this.saveTimer) this.save();
  }

  // ---------------------------------------------------------------- the engine

  /** Follow the engine the docker command uses now. One call at a time; nothing to do while it is followed. */
  connect(tries = 0): Promise<void> {
    this.starting ??= this.open(tries).finally(() => (this.starting = undefined));
    return this.starting;
  }

  private async open(tries: number): Promise<void> {
    const bin = dockerBin();
    if (this.stopped || this.child || !bin) return;
    const host = await docker(['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'], LOOK_MS);
    const engine = process.env.DOCKER_HOST || host.out.trim();
    if (!engine || this.stopped) return;
    this.engine = engine;
    this.followSocket(engine);
    if (!answers(engine)) return;
    const child = spawn(bin, ['events', '--format', '{{json .}}', ...EVENTS.flatMap((e) => ['--filter', `event=${e}`])], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    this.child = child;
    createInterface({ input: child.stdout }).on('line', (line) => {
      const event = parsed(line);
      if (event && this.child === child) void this.heard(event).catch((err: unknown) => console.warn('[docker] an event could not be read:', err));
    });
    const gone = (): void => {
      if (this.child !== child) return;
      this.child = undefined;
      this.opts.seen?.([]);
      // An engine that starts has its socket before it answers. One that stopped has none: its socket is followed.
      if (!this.stopped && tries < TRY_AGAIN_MS.length && answers(engine)) this.later(tries);
    };
    child.on('error', gone);
    child.on('exit', gone);
    await this.reconcile();
  }

  private lookTimer?: NodeJS.Timeout;
  /** Look at every container again soon, for `seen`. */
  lookSoon(ms = LOOK_AFTER_MS): void {
    if (!this.opts.seen || this.stopped || this.lookTimer) return;
    this.lookTimer = setTimeout(() => {
      this.lookTimer = undefined;
      void allContainers().then((all) => all && !this.stopped && this.child && this.opts.seen?.(all));
    }, ms);
    this.lookTimer.unref();
  }

  private later(tries: number): void {
    clearTimeout(this.retry);
    this.retry = setTimeout(() => void this.connect(tries + 1), TRY_AGAIN_MS[tries]);
    this.retry.unref();
  }

  /** `docker context use` writes config.json: the events follow the new engine. */
  private followContext(): void {
    const dir = process.env.DOCKER_CONFIG || path.join(os.homedir(), '.docker');
    let was = contextIn(dir);
    this.follow(dir, (name) => {
      if (name !== null && name !== 'config.json') return;
      const now = contextIn(dir);
      if (now === was) return;
      was = now;
      this.child?.kill();
      this.child = undefined;
      void this.connect();
    });
  }

  /** The socket waited for, and the folders followed for one (two engines can share a folder). */
  private socket?: string;
  private readonly socketDirs = new Set<string>();
  private followSocket(engine: string): void {
    this.socket = socketOf(engine);
    const dir = this.socket && path.dirname(this.socket);
    if (!dir || this.socketDirs.has(dir) || !existsSync(dir)) return;
    this.socketDirs.add(dir);
    this.follow(dir, (name) => {
      const socket = this.socket;
      if (socket && path.dirname(socket) === dir && (name === null || name === path.basename(socket)) && !this.child && existsSync(socket)) void this.connect();
    });
  }

  private follow(dir: string, changed: (name: string | null) => void): void {
    try {
      const w = watch(dir, { persistent: false }, (_e, name) => changed(name));
      w.on('error', () => w.close());
      this.watchers.push(w);
    } catch {
      // No such folder: an agent's docker command still starts the events.
    }
  }

  // ---------------------------------------------------------------- what agents run

  /** A step of an agent: a command that has to do with Docker is remembered while it can make something. */
  noteStep(chat: string, step: Pick<StepRecord, 'id' | 'tool' | 'status' | 'input'>, cwd?: string): void {
    if (step.tool !== 'Bash' || typeof step.input?.command !== 'string') return;
    const now = this.now();
    if (step.status !== 'running' && this.commands.some((c) => c.step === step.id)) {
      const until = now + (step.input.run_in_background === true ? BACKGROUND_MS : LATE_MS);
      this.commands = this.commands.map((c) => (c.step === step.id && c.until === undefined ? { ...c, until } : c));
      return;
    }
    if (this.commands.some((c) => c.step === step.id)) return;
    const does = dockerCommand(step.input.command);
    if (!does) return;
    this.commands = [...this.commands.filter((c) => c.until === undefined || c.until > now), { step: step.id, chat, does, from: now, ...(cwd ? { cwd } : {}), ...(step.status === 'running' ? {} : { until: now + LATE_MS }) }];
    if (this.stopped) return;
    void this.connect().then(() => this.noteUses(chat, does, cwd)).catch(() => undefined);
  }

  /** What a command uses that was there already: containers it names, ports it talks to, its folder's stack. */
  private async noteUses(chat: string, does: DockerCommand, cwd?: string): Promise<void> {
    if (!does.words.size && !does.ports.length && !does.stack) return;
    const dirs = does.stack && cwd ? spellings(cwd) : [];
    for (const c of (await allContainers()) ?? []) {
      const open = asOpen(c);
      const named = does.words.has(open.name) || [...does.words].some((w) => w.length >= 4 && (c.Id ?? '').startsWith(w));
      if (named || open.ports.some((p) => does.ports.includes(p)) || (dirs.length && placedIn(c, dirs) === 'folder')) this.link(thingOf(c), { chat, role: 'uses', how: 'command', at: this.now() });
    }
  }

  /** The chats whose command could have made this now. */
  private makers(kind: DockerKind, name: string): string[] {
    const now = this.now();
    const able = this.commands.filter((c) => c.does.makes.has(kind) && (c.until === undefined || c.until >= now));
    const exact = kind === 'container' ? able.filter((c) => c.does.named.includes(name)) : [];
    // One that gave another name did not make this one.
    const open = kind === 'container' ? able.filter((c) => !c.does.named.length || c.does.stack) : able;
    return [...new Set((exact.length ? exact : open).map((c) => c.chat))];
  }

  // ---------------------------------------------------------------- what Docker says

  async heard(event: DockerEvent): Promise<void> {
    const kind = event.Type as DockerKind;
    const id = event.Actor?.ID ?? '';
    const said = event.Actor?.Attributes ?? {};
    if (!id || !['container', 'volume', 'network', 'image'].includes(kind)) return;
    if (kind === 'container') this.lookSoon();
    if (event.Action === 'destroy' || event.Action === 'delete') return this.forget(kind, id);
    if (event.Action === 'rename') return this.put(this.things.map((t) => (t.kind === kind && t.id === id ? { ...t, name: said.name ?? t.name } : t)));
    if (!MAKES.includes(event.Action ?? '')) return;
    const name = said.name ?? id;
    const makers = this.makers(kind, name);
    if (kind === 'container') {
      const [c] = (await inspectContainers([id])) ?? [];
      if (!c) return;
      if (event.Action === 'start') {
        // Started again by a chat that did not make it: it uses it.
        const made = this.linksOf('container', id).filter((l) => l.role === 'made').map((l) => l.chat);
        for (const chat of makers) if (!made.includes(chat)) this.link(thingOf(c), { chat, role: 'uses', how: makers.length > 1 ? 'maybe' : 'command', at: this.now() });
        return;
      }
      this.placeLinks(c);
      // Made in some chat's folder: that says whose it is, better than whose command was running.
      if (this.linksOf('container', id).some((l) => l.how === 'folder')) return;
      return this.linkMakers(thingOf(c), makers);
    }
    if (event.Action === 'start') return;
    this.linkMakers({ kind, id, name, at: this.now(), links: [] }, makers);
  }

  private linkMakers(thing: DockerThing, chats: readonly string[]): void {
    const how: How = chats.length > 1 ? 'maybe' : 'command';
    for (const chat of chats) this.link(thing, { chat, role: 'made', how, at: this.now() });
  }

  /** Links from what Docker itself says of a container: the folder it was started in, or one it mounts. */
  private placeLinks(c: Inspected): void {
    for (const p of this.opts.places()) {
      const how = p.dir ? placedIn(c, spellings(p.dir)) : undefined;
      if (how) this.link(thingOf(c), { chat: p.id, role: 'made', how, at: Date.parse(c.Created ?? '') || this.now() });
    }
  }

  private link(thing: DockerThing, link: DockerLink): void {
    const had = this.things.find((t) => t.kind === thing.kind && t.id === thing.id);
    const links = had?.links ?? [];
    // Its maker uses it by definition, and one link of each role is enough.
    if (links.some((l) => l.chat === link.chat && (l.role === link.role || l.role === 'made') && l.how !== 'maybe')) return;
    const next: DockerThing = { ...thing, links: [...links.filter((l) => l.chat !== link.chat || (l.role !== link.role && (link.role !== 'made' || link.how === 'maybe'))), link] };
    this.put([...this.things.filter((t) => t !== had), next].slice(-MAX_THINGS));
  }

  private forget(kind: DockerKind, id: string): void {
    const left = this.things.filter((t) => !(t.kind === kind && t.id === id));
    if (left.length !== this.things.length) this.put(left);
  }

  private put(things: readonly DockerThing[]): void {
    this.book = { engines: { ...this.book.engines, [this.engine]: things } };
    this.lookSoon();
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => this.save(), SAVE_MS);
    this.saveTimer.unref();
  }

  private save(): void {
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    try {
      writeJson(this.opts.file, this.book);
    } catch (err) {
      console.warn('[docker] couldn’t save which chat made what:', err);
    }
  }

  /** What went while nobody listened is forgotten, and containers made meanwhile in a chat's folder are linked. */
  private async reconcile(): Promise<void> {
    const [containers, volumes, networks, images] = await Promise.all([allContainers(), list(['volume', 'ls', '--format', '{{.Name}}']), list(['network', 'ls', '--no-trunc', '--format', '{{.ID}}']), list(['image', 'ls', '--no-trunc', '--format', '{{.ID}} {{.Repository}}:{{.Tag}}'])]);
    // No answer is no "nothing there".
    if (!containers || !volumes || !networks || !images) return;
    const there: Record<DockerKind, ReadonlySet<string>> = {
      container: new Set(containers.map((c) => c.Id ?? '')),
      volume: new Set(volumes),
      network: new Set(networks),
      image: new Set(images.flatMap((l) => l.split(' '))),
    };
    const left = this.things.filter((t) => there[t.kind].has(t.id));
    if (left.length !== this.things.length) this.put(left);
    for (const c of containers) this.placeLinks(c);
    this.lookSoon();
  }
}

const thingOf = (c: Inspected): DockerThing => {
  const open = asOpen(c);
  return { kind: 'container', id: c.Id ?? '', name: open.name, at: Date.parse(c.Created ?? '') || 0, links: [], ...(open.project ? { project: open.project } : {}) };
};

async function list(args: readonly string[]): Promise<string[] | undefined> {
  const r = await docker(args, LOOK_MS);
  return r.ok ? r.out.split('\n').map((l) => l.trim()).filter(Boolean) : undefined;
}

function parsed(line: string): DockerEvent | undefined {
  try {
    return JSON.parse(line) as DockerEvent;
  } catch {
    return undefined;
  }
}

function load(file: string): Book {
  try {
    const raw = JSON.parse(readNewest(file)) as Partial<Book>;
    const engines = Object.entries(raw.engines ?? {}).filter(([, things]) => Array.isArray(things) && things.every((t) => typeof t?.id === 'string' && Array.isArray(t.links)));
    return { engines: Object.fromEntries(engines) };
  } catch {
    return { engines: {} };
  }
}

const socketOf = (engine: string): string | undefined => (engine.startsWith('unix://') ? engine.slice('unix://'.length) : undefined);
/** A local engine with no socket is stopped. Another kind (tcp, ssh, a Windows pipe) can only be asked. */
const answers = (engine: string): boolean => existsSync(socketOf(engine) ?? process.execPath);

function contextIn(dir: string): string {
  try {
    return (JSON.parse(readFileSync(path.join(dir, 'config.json'), 'utf8')) as { currentContext?: string }).currentContext ?? '';
  } catch {
    return '';
  }
}
