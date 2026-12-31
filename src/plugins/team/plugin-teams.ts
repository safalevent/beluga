import { createHash, randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { NoticeEvent } from '../../core/notify.js';
import type { SyncStore } from '../../net/mesh/account-sync.js';
import { JsonFile, readJson } from '../../net/mesh/files.js';
import type { PluginMsg } from '../../core/team/protocol.js';
import { zipName } from '../pack.js';
import { ProjectClaims, isClaimKey } from './claims.js';
import { type PluginAsk, type PluginEvent, type PluginEventKind, type PluginOffer, type PluginPerson, type PluginShareView, type PluginsTeamState, type SharedEntry, type SharingState, type TeamView, pluginChannel } from './model.js';
import { OWN_PREFIX, type Rec, RecSchema, SharedStore, versionOf } from './shared-store.js';

/**
 * What plugins share with a project's team (docs/plugins.md, "Work with a team"): keys and values
 * that are the same on everyone's computer (shared-store.ts), who is there and what they are at,
 * claims, and notifications. It rides on the project's team (core/team): the same friends, the same
 * links, and what waits for someone who is away waits as a task's change does.
 *
 * - Nothing leaves before you said yes for that plugin on that project, and nothing is taken either.
 *   Only you say it, in Beluga: a plugin can't.
 * - A plugin works alone too: its data is kept here, and goes to the others from your yes on.
 * - What comes from a teammate is data. It is checked for size and shape, and only its plugin reads it.
 *
 * `TeamLine` is this computer's side of the project's team while the network is on (team-part.ts).
 */

export interface LineLink {
  readonly id: string;
  readonly peerId: string;
  readonly projectId: string;
}

export interface TeamLine {
  /** Your id, and every id of yours. */
  readonly self: string;
  readonly mine: ReadonlySet<string>;
  /** This computer among yours. */
  readonly device?: string | undefined;
  /** The project's links to teammates (its repository's team). */
  links(projectId: string): readonly LineLink[];
  linkById(id: string): LineLink | undefined;
  /** Everyone on its team but you. */
  mates(projectId: string): ReadonlyArray<{ readonly peerId: string; readonly name: string }>;
  isLinked(peerId: string): boolean;
  /** Their Beluga knows about plugins that share. */
  can(peerId: string): boolean;
  /** It must arrive: it waits for their computer. `key`: the newest with it replaces one that waits. */
  send(peerId: string, m: PluginMsg, key?: string): void;
  /** Over a live link or not at all. */
  live(peerId: string, m: PluginMsg): void;
  /** A teammate's word of the moment, to your other computers: it came to one of them. */
  toOwn(project: string, from: string, m: PluginMsg): void;
  /** Keep a store in step with your own other computers. */
  readonly account?: { add(store: SyncStore): () => void; changed(name: string, keys?: readonly string[]): void } | undefined;
}

/** A plugin as this part needs it. Undefined: it isn't in Beluga. */
export interface PluginFacts {
  readonly name: string;
  readonly version: string;
  readonly on: boolean;
  /** Its abilities, agreed to. */
  readonly team: boolean;
  readonly notify: boolean;
  /** You turned its notifications off. */
  readonly muted: boolean;
}

export interface PluginTeamsDeps {
  /** Where the yeses and what was heard are kept; undefined: memory only. */
  readonly file: string | undefined;
  /** A plugin's folder for what it shares; undefined: memory only. */
  readonly dirFor: (plugin: string) => string | undefined;
  readonly plugin: (id: string) => PluginFacts | undefined;
  readonly plugins: () => readonly string[];
  readonly project: (id: string) => { readonly name: string } | undefined;
  readonly projects: () => readonly string[];
  readonly self: () => PluginPerson;
  readonly emit: (e: PluginEvent) => void;
  readonly notify: (e: NoticeEvent) => void;
  readonly show: (s: PluginsTeamState) => void;
  /** Send one of your plugins to a teammate, as a zip. */
  readonly give: (plugin: string, peerId: string) => Promise<void>;
  readonly now?: () => number;
}

const Uses = z.array(z.object({ id: z.string().max(40), name: z.string().max(40), version: z.string().max(40) })).max(40);
type Uses = z.infer<typeof Uses>;
/** What one teammate uses on a project, as each of their computers said it last. */
const TheirsSchema = z.object({ name: z.string(), devs: z.record(z.string(), z.object({ at: z.number(), plugins: Uses })) });
/** The same, for one computer of theirs, between your own computers. */
const HaveItem = z.object({ of: z.string().regex(/^[\w-]{32}$/), dev: z.string().regex(/^[\w-]{1,24}$/), name: z.string().max(80), at: z.number().int().min(0), plugins: Uses });

const KeptSchema = z.object({
  v: z.literal(1),
  /** `<plugin> <project>` → your answer. */
  said: z.record(z.string(), z.enum(['on', 'off'])).default({}),
  /** Project → teammate → what they said they use there. */
  theirs: z.record(z.string(), z.record(z.string(), TheirsSchema)).default({}),
  /** Offers put away: `<plugin> <project>`. */
  away: z.array(z.string()).default([]),
  /** Plugins you asked for: `<plugin> <project>` → who, and when. */
  asked: z.record(z.string(), z.object({ peer: z.string(), name: z.string(), at: z.number(), file: z.string(), came: z.boolean().optional() })).default({}),
  asks: z.array(z.object({ id: z.string(), plugin: z.string(), name: z.string(), from: z.string(), who: z.string() })).default([]),
});
type Kept = z.infer<typeof KeptSchema>;

const SEND_AFTER_MS = 120;
/** A frame of changes stops growing here (a frame's limit is 2 MB). */
const FRAME_BYTES = 256 * 1024;
const FRAME_RECS = 500;
/** What waits for someone who is away: past this, their computer catches up by comparing. */
const AWAY_FRAMES = 6;
const MAX_LIVE = 8 * 1024;
/** Where someone is counts this long after they said it last. */
export const HERE_MS = 45_000;
const ASKED_MS = 7 * 86_400_000;
/** A computer of theirs that said nothing for this long is taken for gone. */
const GONE_MS = 90 * 86_400_000;
const LIVE_PER_SECOND = 30;
const TELLS_PER_MINUTE = 10;
const MAX_ASKS = 20;

/** A plugin's id, or one of its screens'. */
export const pluginId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/);
const idOf = (plugin: string, project: string): string => `${plugin} ${project}`;
const newId = (): string => randomBytes(9).toString('base64url');

/** At most `max` in `ms`, for each key. */
class Pace {
  private readonly seen = new Map<string, number[]>();
  constructor(
    private readonly max: number,
    private readonly ms: number,
    private readonly now: () => number,
  ) {}
  ok(key: string): boolean {
    const from = this.now() - this.ms;
    const recent = (this.seen.get(key) ?? []).filter((t) => t > from);
    const ok = recent.length < this.max;
    this.seen.set(key, ok ? [...recent, this.now()] : recent);
    return ok;
  }
}

export class PluginTeams {
  private line: TeamLine | undefined;
  private kept: Kept;
  private readonly file: JsonFile | undefined;
  private readonly stores = new Map<string, SharedStore>();
  /** Changed keys to send: `<plugin> <project>` → link → keys. */
  private readonly dirty = new Map<string, Map<string, Set<string>>>();
  private timer: NodeJS.Timeout | undefined;
  /** `<plugin> <project>` → person → where they are. Yours: by who said it (a page, a program). */
  private readonly here = new Map<string, Map<string, { readonly data: unknown; readonly until: number }>>();
  private hereTimer: NodeJS.Timeout | undefined;
  private readonly seen = new Set<string>();
  /** Stores your own computers keep in step: name → what it is for. */
  private readonly own = new Map<string, { readonly plugin: string; readonly project: string; readonly off: () => void }>();
  private ownProjects: ReadonlyMap<string, string> = new Map();
  private readonly pace: { readonly live: Pace; readonly tell: Pace; readonly told: Pace };
  private readonly now: () => number;
  private readonly claimsOf: ProjectClaims;
  private shown = '';

  constructor(private readonly deps: PluginTeamsDeps) {
    this.now = deps.now ?? Date.now;
    const read = deps.file ? KeptSchema.safeParse(readJson(deps.file)) : undefined;
    this.kept = read?.success ? read.data : KeptSchema.parse({ v: 1 });
    this.file = deps.file ? new JsonFile(deps.file, () => this.kept, 300) : undefined;
    this.pace = { live: new Pace(LIVE_PER_SECOND, 1000, this.now), tell: new Pace(TELLS_PER_MINUTE, 60_000, this.now), told: new Pace(TELLS_PER_MINUTE * 3, 60_000, this.now) };
    this.claimsOf = new ProjectClaims({
      now: this.now,
      device: () => this.line?.device ?? 'here',
      self: () => this.self(),
      isMe: (id) => this.isMe(id),
      store: (plugin, project) => this.store(plugin, project),
      wrote: (plugin, project, key, via) => this.wrote(plugin, project, key, via),
      others: (plugin, project) => this.users(plugin, project).map((u) => Boolean(this.line?.isLinked(u.peerId))),
    });
  }

  stop(): void {
    clearTimeout(this.timer);
    clearTimeout(this.hereTimer);
    this.detach();
    for (const s of this.stores.values()) s.flush();
    this.file?.flush();
  }

  // ------------------------------------------------------------------ the network

  /** The project teams run now (the network is on). */
  attach(line: TeamLine): void {
    this.line = line;
    for (const s of this.stores.values()) s.adopt(line.self);
    this.publish();
  }

  detach(line?: TeamLine): void {
    if (line && this.line !== line) return;
    for (const o of this.own.values()) o.off();
    this.own.clear();
    this.line = undefined;
    this.here.clear();
    this.publish();
  }

  /** A link formed, or a teammate's computer came online: each says what it shares, and what differs goes over. */
  linkUp(link: LineLink): void {
    this.sayHave(link, true);
    this.publish();
  }

  linkGone(link: LineLink): void {
    const { [link.projectId]: there, ...rest } = this.kept.theirs;
    if (there?.[link.peerId] && !this.line?.mates(link.projectId).some((m) => m.peerId === link.peerId)) {
      const { [link.peerId]: _gone, ...others } = there;
      this.keep({ theirs: { ...rest, [link.projectId]: others } });
    }
    this.publish();
  }

  /** A teammate has another id now. */
  movePeer(from: string, to: string): void {
    const theirs = Object.fromEntries(
      Object.entries(this.kept.theirs).map(([project, by]) => {
        const { [from]: was, ...rest } = by;
        return [project, was && !rest[to] ? { ...rest, [to]: was } : rest];
      }),
    );
    this.keep({ theirs, asks: this.kept.asks.map((a) => (a.from === from ? { ...a, from: to } : a)) });
    this.publish();
  }

  /** The projects your own computers keep in step: project → repository. */
  ownBoards(projects: ReadonlyMap<string, string>): void {
    this.ownProjects = projects;
    this.syncOwn();
  }

  // ------------------------------------------------------------------ your yes

  /** Plugins changed (one was turned on, off, reloaded or removed). */
  pluginsChanged(): void {
    this.syncOwn();
    for (const project of new Set(Object.keys(this.kept.said).map((k) => k.split(' ')[1]!))) this.tellHave(project);
    this.publish();
  }

  sharing(plugin: string, project: string): SharingState {
    const said = this.kept.said[idOf(plugin, project)];
    if (!this.line || !this.line.mates(project).length) return said === 'on' ? 'on' : 'none';
    return said ?? 'ask';
  }

  /** Whether it goes to teammates now. */
  private shares(plugin: string, project: string): boolean {
    const p = this.deps.plugin(plugin);
    return Boolean(this.line && p?.on && p.team && this.kept.said[idOf(plugin, project)] === 'on');
  }

  /** You said yes or no: share this plugin's data for a project with its team. */
  share(plugin: string, project: string, yes: boolean): void {
    const p = this.deps.plugin(plugin);
    if (!p) throw new Error(`No plugin is called ${plugin}`);
    if (!this.deps.project(project)) throw new Error('That project isn’t in Beluga');
    this.keep({ said: { ...this.kept.said, [idOf(plugin, project)]: yes ? 'on' : 'off' } });
    if (!yes) this.here.delete(idOf(plugin, project));
    this.tellHave(project);
    this.publish();
    this.peopleChanged(plugin, project);
  }

  /** It is gone from Beluga: so is what you said about it (and its data, when that goes too). */
  forget(plugin: string, withData: boolean): void {
    const about = Object.keys(this.kept.said).filter((k) => k.startsWith(`${plugin} `));
    this.keep({ said: Object.fromEntries(Object.entries(this.kept.said).filter(([k]) => !about.includes(k))) });
    if (withData) this.dropStores(plugin);
    this.syncOwn();
    for (const k of about) this.tellHave(k.split(' ')[1]!);
    this.publish();
  }

  /** What it shared here is deleted. It comes back from teammates while it is shared. */
  dropStores(plugin: string): void {
    for (const k of [...this.stores.keys()]) if (k.startsWith(`${plugin} `)) this.stores.delete(k);
    const dir = this.deps.dirFor(plugin);
    if (dir) rmSync(dir, { recursive: true, force: true });
    // Those who share it hear from this copy as from a new one, and send what they have at once.
    for (const k of Object.keys(this.kept.said)) if (k.startsWith(`${plugin} `)) for (const l of this.line?.links(k.split(' ')[1]!) ?? []) this.sayHave(l, true);
  }

  // ------------------------------------------------------------------ what a plugin asks for

  people(plugin: string, project: string): TeamView {
    const { line } = this;
    const on = this.shares(plugin, project);
    const places = this.places(plugin, project);
    return {
      me: this.self(),
      sharing: this.sharing(plugin, project),
      people: (line?.mates(project) ?? []).map((m) => {
        const version = this.usesOf(project, m.peerId).find((p) => p.id === plugin)?.version;
        const at = on ? places.get(m.peerId) : undefined;
        return { id: m.peerId, name: m.name, online: Boolean(line?.isLinked(m.peerId)) || Boolean(at), ...(version ? { version } : {}), ...(at ? { here: at.data } : {}) };
      }),
    };
  }

  entry(plugin: string, project: string, key: string): SharedEntry | undefined {
    const r = this.store(plugin, project).get(checkKey(key));
    return r && this.asEntry(r);
  }

  entries(plugin: string, project: string, prefix = ''): SharedEntry[] {
    if (prefix.startsWith(OWN_PREFIX)) return [];
    return this.store(plugin, project).list(prefix).map((r) => this.asEntry(r));
  }

  older(plugin: string, project: string, key: string): SharedEntry[] {
    return this.store(plugin, project).older(checkKey(key)).map((r) => this.asEntry(r));
  }

  set(plugin: string, project: string, key: string, value: unknown, o: { readonly base?: string | undefined; readonly via?: string | undefined } = {}): SharedEntry | undefined {
    const r = this.store(plugin, project).set(checkKey(key), value, this.self(), o.base);
    this.wrote(plugin, project, key, o.via);
    return r.v === null ? undefined : this.asEntry(r);
  }

  /** A word of the moment to everyone who has the plugin open there. */
  say(plugin: string, project: string, topic: string, data: unknown, via?: string): void {
    this.liveOut(plugin, project, { what: 'say', topic, data });
    this.event(plugin, project, 'say', { topic, data, by: this.self() }, via);
  }

  /** Where you are in it (null: nowhere). It counts for a while: say it again before it ends. */
  hereNow(plugin: string, project: string, data: unknown, via = ''): void {
    const k = idOf(plugin, project);
    const mine = this.here.get(k) ?? new Map<string, { data: unknown; until: number }>();
    const slot = `me:${via}`;
    const was = mine.get(slot);
    if (data === null || data === undefined) {
      if (!mine.delete(slot)) return;
    } else mine.set(slot, { data, until: this.now() + HERE_MS });
    this.here.set(k, mine);
    // Two pages of yours: the others see the one that spoke last.
    const last = [...mine].filter(([id]) => id.startsWith('me:')).at(-1)?.[1].data;
    if (JSON.stringify(was?.data) === JSON.stringify(data) && last !== data) return;
    this.liveOut(plugin, project, { what: 'here', data: last ?? null });
  }

  claim(plugin: string, project: string, key: string, o: { readonly minutes?: number | undefined; readonly note?: string | undefined; readonly via?: string | undefined }): ReturnType<ProjectClaims['claim']> {
    return this.claimsOf.claim(plugin, project, checkKey(key), o);
  }

  release(plugin: string, project: string, key: string, via?: string): void {
    this.claimsOf.release(plugin, project, checkKey(key), via);
  }

  claims(plugin: string, project: string): ReturnType<ProjectClaims['list']> {
    return this.claimsOf.list(plugin, project);
  }

  /** A notification for one person on the project's team (or for you). */
  tell(plugin: string, project: string, to: string, note: { readonly title: string; readonly body: string; readonly screen?: string | undefined; readonly ref?: string | undefined }): void {
    const me = this.self();
    const p = this.deps.plugin(plugin);
    if (!p) return;
    if (!this.pace.tell.ok(`${plugin} tell`)) throw new Error(`A plugin may send ${TELLS_PER_MINUTE} notifications a minute`);
    if (this.isMe(to)) return this.notice(plugin, note, project);
    const { line } = this;
    if (!this.shares(plugin, project)) throw new Error('This plugin doesn’t share with the team of this project');
    if (!line?.mates(project).some((m) => m.peerId === to)) throw new Error('They aren’t on this project’s team');
    this.passTell(project, { k: 'plug_tell', link: '', plugin, id: newId(), from: line.self, name: me.name.slice(0, 80), to, title: note.title, body: note.body, ...(note.screen ? { screen: note.screen } : {}), ...(note.ref ? { ref: note.ref } : {}) });
  }

  /** A notification for you, from a plugin. */
  notify(plugin: string, note: { readonly title: string; readonly body: string; readonly screen?: string | undefined; readonly ref?: string | undefined }, project?: string): void {
    if (!this.pace.tell.ok(`${plugin} me`)) throw new Error(`A plugin may send ${TELLS_PER_MINUTE} notifications a minute`);
    this.notice(plugin, note, project);
  }

  // ------------------------------------------------------------------ getting a plugin from a teammate

  /** Ask a teammate for the plugin they use on a project. */
  askFor(plugin: string, project: string): string {
    const offer = this.offers().find((o) => o.plugin === plugin && o.project === project);
    const { line } = this;
    const from = offer?.by.find((b) => line?.links(project).some((l) => l.peerId === b.id));
    const link = from && line?.links(project).find((l) => l.peerId === from.id);
    if (!offer || !link || !line) throw new Error('None of your friends on this team can send it now');
    line.send(link.peerId, { k: 'plug_ask', link: link.id, plugin, name: offer.name }, `plug-ask:${link.id}:${plugin}`);
    this.keep({ asked: { ...this.kept.asked, [idOf(plugin, project)]: { peer: link.peerId, name: from.name, at: this.now(), file: zipName(plugin, this.usesOf(project, link.peerId).find((p) => p.id === plugin)?.version ?? offer.version) } } });
    this.publish();
    return from.name;
  }

  /** Put an offer away. */
  notNow(plugin: string, project: string): void {
    this.keep({ away: [...new Set([...this.kept.away, idOf(plugin, project)])].slice(-200) });
    this.publish();
  }

  /** A teammate asked for one of yours: send it, or not. */
  async answerAsk(id: string, yes: boolean): Promise<void> {
    const ask = this.kept.asks.find((a) => a.id === id);
    if (!ask) return;
    if (yes) await this.deps.give(ask.plugin, ask.from);
    this.keep({ asks: this.kept.asks.filter((a) => a.id !== id) });
    this.publish();
  }

  /** Whether you asked this person for this plugin. */
  wanted(plugin: string, from: string): boolean {
    return Object.entries(this.kept.asked).some(([k, a]) => k.startsWith(`${plugin} `) && a.peer === from && a.at > this.now() - ASKED_MS);
  }

  /** Whether a file of theirs is the plugin you asked them for (its zip's name): true once for each time you asked. */
  wantedFile(from: string, name: string): boolean {
    const hit = Object.entries(this.kept.asked).find(([k, a]) => a.file === name && !a.came && a.peer === from && this.wanted(k.split(' ')[0]!, from));
    if (!hit) return false;
    this.keep({ asked: { ...this.kept.asked, [hit[0]]: { ...hit[1], came: true } } });
    return true;
  }

  /** It came. */
  got(plugin: string): void {
    this.keep({ asked: Object.fromEntries(Object.entries(this.kept.asked).filter(([k]) => !k.startsWith(`${plugin} `))) });
    this.publish();
  }

  // ------------------------------------------------------------------ what comes in

  /** Whether this computer is the one for a message (another computer of yours may be the one that shares). */
  takes(m: PluginMsg, project: string): boolean {
    return !('plugin' in m) || this.shares(m.plugin, project);
  }

  receive(from: string, link: LineLink, m: PluginMsg): void {
    const { projectId: project } = link;
    if (m.k === 'plug_have') return this.onHave(from, link, m);
    if (m.k === 'plug_ask') return this.onAsk(from, project, m);
    if (m.k === 'plug_live') return this.onLive(from, project, m);
    if (!this.shares(m.plugin, project)) return;
    const { plugin } = m;
    switch (m.k) {
      case 'plug_digest':
        if (this.store(plugin, project).digest() !== m.hash) this.line?.live(from, { k: 'plug_sums', link: link.id, plugin, keys: Object.fromEntries(this.store(plugin, project).versions()) });
        return;
      case 'plug_sums': {
        const store = this.store(plugin, project);
        const theirs = new Map(Object.entries(m.keys));
        for (const recs of framesOf(store.missingIn(theirs))) this.line?.send(from, { k: 'plug_ops', link: link.id, plugin, recs });
        if (!m.back && store.behind(theirs)) this.line?.live(from, { k: 'plug_sums', link: link.id, plugin, keys: Object.fromEntries(store.versions()), back: true });
        return;
      }
      case 'plug_ops':
        return this.takeRecs(plugin, project, m.recs, from);
      case 'plug_tell':
        return this.onTell(from, project, m);
    }
  }

  private onHave(from: string, link: LineLink, m: Extract<PluginMsg, { k: 'plug_have' }>): void {
    const { projectId: project } = link;
    if (this.isMe(m.of)) return;
    if (this.learnHave(project, m)) {
      // Someone I know who isn't linked with them hears it from me, and so do your other computers.
      for (const l of this.line?.links(project) ?? []) if (l.peerId !== from && l.peerId !== m.of && this.line!.can(l.peerId)) this.line!.send(l.peerId, { ...m, link: l.id }, `plug-have:${l.id}:${m.of}:${m.dev}`);
      const repo = this.ownProjects.get(project);
      if (repo) this.line?.account?.changed(haveStoreName(repo), [`${m.of}|${m.dev}`]);
    }
    if (m.of !== from) return;
    for (const p of m.plugins) {
      if (!this.shares(p.id, project)) continue;
      // What waited for them is in the comparison.
      this.dirty.get(idOf(p.id, project))?.delete(link.id);
      this.line?.live(from, { k: 'plug_digest', link: link.id, plugin: p.id, hash: this.store(p.id, project).digest() });
      const last = [...(this.places(p.id, project).entries())].filter(([id]) => id.startsWith('me:')).at(-1)?.[1].data;
      if (last !== undefined) this.liveOut(p.id, project, { what: 'here', data: last }, link);
    }
  }

  /** What a teammate's computer said it uses → whether that is news. */
  private learnHave(project: string, m: z.infer<typeof HaveItem>): boolean {
    const there = this.kept.theirs[project] ?? {};
    const was = there[m.of];
    if ((was?.devs[m.dev]?.at ?? -1) >= m.at) return false;
    const before = this.usesOf(project, m.of);
    this.keep({ theirs: { ...this.kept.theirs, [project]: { ...there, [m.of]: { name: m.name, devs: { ...was?.devs, [m.dev]: { at: m.at, plugins: [...m.plugins] } } } } } });
    for (const p of new Set([...before, ...m.plugins].map((x) => x.id))) if (this.shares(p, project)) this.peopleChanged(p, project);
    this.tellOffers(project);
    this.publish();
    return true;
  }

  /** Everything a teammate uses on a project, on any computer of theirs, the newest version of each. */
  private usesOf(project: string, peerId: string): Uses {
    const all = new Map<string, Uses[number]>();
    for (const d of Object.values(this.kept.theirs[project]?.[peerId]?.devs ?? {})) {
      if (d.at < this.now() - GONE_MS) continue;
      for (const p of d.plugins) if (!all.has(p.id) || newerVersion(p.version, all.get(p.id)!.version)) all.set(p.id, p);
    }
    return [...all.values()];
  }

  private takeRecs(plugin: string, project: string, recs: readonly Rec[], from: string | undefined): void {
    const store = this.store(plugin, project);
    const won: Rec[] = [];
    const lost: Rec[] = [];
    for (const r of recs) {
      const t = store.take(r);
      if (t.won) won.push(r);
      if (t.lost) lost.push(t.lost);
      if (!t.won && !t.lost) continue;
      if (isClaimKey(r.k)) this.event(plugin, project, 'claims', {});
      else this.event(plugin, project, 'shared', { key: r.k, by: this.person(r), at: r.at, removed: r.v === null && t.won, ...(t.won ? {} : { older: true }), ...(t.lost ? { kept: true } : {}) });
    }
    // What lost isn't in a comparison (only the newest is): whoever has the winner keeps it too.
    if (lost.length) for (const l of this.line?.links(project) ?? []) if (this.uses(plugin, project, l.peerId)) for (const part of framesOf(lost)) this.line!.send(l.peerId, { k: 'plug_ops', link: l.id, plugin, recs: part });
    if (!won.length) return;
    // Those who aren't linked with whoever sent it hear it from me; so do your other computers.
    this.queue(plugin, project, won.map((r) => r.k), from);
    this.tellOwn(plugin, project, won.map((r) => r.k), from === undefined);
  }

  onLive(from: string, project: string, m: Extract<PluginMsg, { k: 'plug_live' }>, passed = false): void {
    if (!passed) this.line?.toOwn(project, from, m);
    if (!this.shares(m.plugin, project) || this.isMe(m.from) || !this.once(m.id) || JSON.stringify(m.data ?? null).length > MAX_LIVE) return;
    if (!passed) for (const l of this.line?.links(project) ?? []) if (l.peerId !== from && l.peerId !== m.from && this.uses(m.plugin, project, l.peerId)) this.line!.live(l.peerId, { ...m, link: l.id });
    const by: PluginPerson = { id: m.from, name: this.nameOf(project, m.from, m.name) };
    if (m.what === 'say') return this.event(m.plugin, project, 'say', { topic: m.topic ?? '', data: m.data ?? null, by });
    const k = idOf(m.plugin, project);
    const there = this.here.get(k) ?? new Map<string, { data: unknown; until: number }>();
    const was = there.get(m.from);
    if (m.data === null || m.data === undefined) there.delete(m.from);
    else there.set(m.from, { data: m.data, until: this.now() + HERE_MS });
    this.here.set(k, there);
    if (JSON.stringify(was?.data) !== JSON.stringify(there.get(m.from)?.data)) this.peopleChanged(m.plugin, project);
    this.sweep();
  }

  private onTell(from: string, project: string, m: Extract<PluginMsg, { k: 'plug_tell' }>): void {
    if (!this.once(m.id)) return;
    if (!this.isMe(m.to)) return this.passTell(project, m, from);
    if (!this.pace.told.ok(`${from} ${m.plugin}`)) return;
    const who = this.nameOf(project, m.from, m.name);
    this.notice(m.plugin, { title: m.title, body: m.body, ...(m.screen ? { screen: m.screen } : {}), ...(m.ref ? { ref: m.ref } : {}) }, project, who);
  }

  private passTell(project: string, m: Extract<PluginMsg, { k: 'plug_tell' }>, from?: string): void {
    this.once(m.id);
    const links = (this.line?.links(project) ?? []).filter((l) => l.peerId !== from && l.peerId !== m.from && this.uses(m.plugin, project, l.peerId));
    const direct = links.filter((l) => l.peerId === m.to);
    for (const l of direct.length ? direct : links) this.line!.send(l.peerId, { ...m, link: l.id });
  }

  private onAsk(from: string, project: string, m: Extract<PluginMsg, { k: 'plug_ask' }>): void {
    if (!this.shares(m.plugin, project) || this.kept.asks.some((a) => a.from === from && a.plugin === m.plugin)) return;
    const name = this.deps.plugin(m.plugin)!.name;
    const who = this.nameOf(project, from, 'A teammate');
    const ask: PluginAsk = { id: newId(), plugin: m.plugin, name, from, who };
    this.keep({ asks: [...this.kept.asks, ask].slice(-MAX_ASKS) });
    this.deps.notify({ kind: 'needsYou', title: `${who} would like ${name}`, body: 'Send it from Settings › Plugins.', key: `plugin-ask:${ask.id}` });
    this.publish();
  }

  // ------------------------------------------------------------------ what goes out

  /** A key was written here. */
  private wrote(plugin: string, project: string, key: string, via?: string): void {
    this.queue(plugin, project, [key]);
    this.tellOwn(plugin, project, [key]);
    if (isClaimKey(key)) return this.event(plugin, project, 'claims', {}, via);
    const r = this.store(plugin, project).recsFor([key])[0];
    if (r) this.event(plugin, project, 'shared', { key, by: this.person(r), at: r.at, removed: r.v === null }, via);
  }

  private queue(plugin: string, project: string, keys: readonly string[], except?: string): void {
    if (!this.shares(plugin, project)) return;
    const k = idOf(plugin, project);
    const links = this.dirty.get(k) ?? new Map<string, Set<string>>();
    this.dirty.set(k, links);
    for (const l of this.line!.links(project)) {
      if (l.peerId === except || !this.uses(plugin, project, l.peerId)) continue;
      const set = links.get(l.id) ?? new Set<string>();
      links.set(l.id, set);
      for (const key of keys) set.add(key);
    }
    this.timer ??= setTimeout(() => this.flush(), SEND_AFTER_MS);
    this.timer.unref?.();
  }

  /** Send what changed: once for all the changes of a moment. */
  flush(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
    const { line } = this;
    if (!line) return;
    for (const [k, links] of this.dirty) {
      const [plugin, project] = k.split(' ') as [string, string];
      if (!this.shares(plugin, project)) {
        this.dirty.delete(k);
        continue;
      }
      for (const [id, keys] of links) {
        const link = line.linkById(id);
        if (!link) {
          links.delete(id);
          continue;
        }
        if (!keys.size) continue;
        const frames = framesOf(this.store(plugin, project).recsFor(keys));
        const msg = (recs: Rec[]): PluginMsg => ({ k: 'plug_ops', link: link.id, plugin, recs });
        if (line.isLinked(link.peerId)) {
          for (const recs of frames) line.send(link.peerId, msg(recs));
          links.delete(id);
        } else {
          // Away: these wait for them, the newest in place of the ones before. A lot goes by comparing, once they're back.
          frames.slice(0, AWAY_FRAMES).forEach((recs, i) => line.send(link.peerId, msg(recs), `plug:${link.id}:${plugin}:${i}`));
        }
      }
    }
  }

  private liveOut(plugin: string, project: string, what: { readonly what: 'say' | 'here'; readonly topic?: string; readonly data: unknown }, only?: LineLink): void {
    if (JSON.stringify(what.data ?? null).length > MAX_LIVE) throw new Error(`One word of the moment may have ${MAX_LIVE / 1024} KB. Use beluga.shared for more.`);
    if (!this.shares(plugin, project) || !this.pace.live.ok(plugin)) return;
    const line = this.line!;
    const id = newId();
    this.once(id);
    const m = { k: 'plug_live', plugin, id, from: line.self, name: this.self().name.slice(0, 80), what: what.what, ...(what.topic !== undefined ? { topic: what.topic } : {}), data: z.json().parse(what.data ?? null) } as const;
    for (const l of only ? [only] : line.links(project)) if (this.uses(plugin, project, l.peerId)) line.live(l.peerId, { ...m, link: l.id });
  }

  /** `again`: also when it is what they were told last (their computer just came). */
  private sayHave(link: LineLink, again = false): void {
    const { line } = this;
    if (!line?.can(link.peerId)) return;
    const plugins = this.deps.plugins().flatMap((id) => (this.shares(id, link.projectId) ? [{ id, name: this.deps.plugin(id)!.name.slice(0, 40), version: this.deps.plugin(id)!.version.slice(0, 40) }] : []));
    // Nothing to say, and nothing said before that it takes back.
    if (!plugins.length && !this.sentHave.has(link.id) && !Object.keys(this.kept.said).some((k) => k.endsWith(` ${link.projectId}`))) return;
    const print = JSON.stringify(plugins);
    if (!again && this.sentHave.get(link.id) === print) return;
    this.sentHave.set(link.id, print);
    line.send(link.peerId, { k: 'plug_have', link: link.id, of: line.self, dev: this.dev(), name: this.self().name.slice(0, 80), at: this.now(), plugins: plugins.slice(0, 40) }, `plug-have:${link.id}:${line.self}`);
  }
  private readonly sentHave = new Map<string, string>();

  /** This computer among yours, for teammates: a name that says nothing. */
  private dev(): string {
    return createHash('sha256').update(`plugin-dev\0${this.line?.device ?? ''}`).digest('base64url').slice(0, 12);
  }

  private tellHave(project: string): void {
    for (const l of this.line?.links(project) ?? []) this.sayHave(l);
  }

  // ------------------------------------------------------------------ your own computers

  private syncOwn(): void {
    const account = this.line?.account;
    const want = new Map<string, { plugin: string; project: string }>();
    // What teammates use there: a word of theirs comes to one computer of yours.
    if (account) for (const [project, repo] of this.ownProjects) want.set(haveStoreName(repo), { plugin: '', project });
    if (account) for (const [project, repo] of this.ownProjects) for (const plugin of this.deps.plugins()) if (this.deps.plugin(plugin)?.on && this.deps.plugin(plugin)!.team) want.set(ownStoreName(plugin, repo), { plugin, project });
    for (const [name, o] of [...this.own]) {
      const w = want.get(name);
      if (w && w.project === o.project) continue;
      o.off();
      this.own.delete(name);
    }
    for (const [name, { plugin, project }] of want) {
      if (this.own.has(name)) continue;
      if (!plugin) {
        const items = (): Array<z.infer<typeof HaveItem>> => Object.entries(this.kept.theirs[project] ?? {}).flatMap(([of, t]) => Object.entries(t.devs).map(([dev, d]) => ({ of, dev, name: t.name, ...d })));
        const off = account!.add({
          name,
          versions: () => new Map(items().map((x) => [`${x.of}|${x.dev}`, String(x.at)])),
          items: (keys) => items().filter((x) => keys.includes(`${x.of}|${x.dev}`)),
          take: (got) => {
            for (const x of got) {
              const r = HaveItem.safeParse(x);
              if (r.success && !this.isMe(r.data.of)) this.learnHave(project, r.data);
            }
          },
        });
        this.own.set(name, { plugin, project, off });
        continue;
      }
      const off = account!.add({
        name,
        versions: () => this.store(plugin, project).versions(),
        items: (keys) => this.store(plugin, project).recsFor(keys),
        take: (items) => this.takeRecs(plugin, project, items.flatMap((x) => { const r = RecSchema.safeParse(x); return r.success ? [r.data] : []; }), undefined),
      });
      this.own.set(name, { plugin, project, off });
    }
  }

  /** `came`: from one of them: they pass it on among themselves. */
  private tellOwn(plugin: string, project: string, keys: readonly string[], came = false): void {
    if (came) return;
    for (const [name, o] of this.own) if (o.plugin === plugin && o.project === project) this.line?.account?.changed(name, keys);
  }

  // ------------------------------------------------------------------ small things

  private store(plugin: string, project: string): SharedStore {
    const k = idOf(plugin, project);
    const had = this.stores.get(k);
    if (had) return had;
    const dir = this.deps.dirFor(plugin);
    const store = new SharedStore(dir ? path.join(dir, `${createHash('sha256').update(project).digest('hex').slice(0, 24)}.json`) : undefined, this.now);
    if (this.line) store.adopt(this.line.self);
    this.stores.set(k, store);
    return store;
  }

  private self(): PluginPerson {
    const me = this.deps.self();
    return { id: this.line?.self ?? '', name: me.name, me: true };
  }

  private isMe(id: string): boolean {
    return id === '' || Boolean(this.line?.mine.has(id)) || id === this.line?.self;
  }

  private person(r: Pick<Rec, 'a' | 'n'>): PluginPerson {
    return this.isMe(r.a) ? this.self() : { id: r.a, name: r.n };
  }

  private asEntry(r: Rec): SharedEntry {
    return { key: r.k, value: r.v, by: this.person(r), at: r.at, version: versionOf(r) };
  }

  private nameOf(project: string, id: string, said: string): string {
    return this.line?.mates(project).find((m) => m.peerId === id)?.name ?? said;
  }

  /** Teammates who use a plugin on a project. */
  private users(plugin: string, project: string): ReadonlyArray<{ readonly peerId: string; readonly name: string }> {
    return (this.line?.mates(project) ?? []).filter((m) => this.uses(plugin, project, m.peerId));
  }

  private uses(plugin: string, project: string, peerId: string): boolean {
    return this.usesOf(project, peerId).some((p) => p.id === plugin);
  }

  private places(plugin: string, project: string): ReadonlyMap<string, { readonly data: unknown; readonly until: number }> {
    const all = this.here.get(idOf(plugin, project));
    if (!all) return new Map();
    for (const [id, h] of all) if (h.until <= this.now()) all.delete(id);
    return all;
  }

  /** Someone who stopped saying where they are leaves by themselves. */
  private sweep(): void {
    if (this.hereTimer) return;
    this.hereTimer = setTimeout(() => {
      this.hereTimer = undefined;
      let left = false;
      for (const [k, all] of this.here) {
        const [plugin, project] = k.split(' ') as [string, string];
        const before = all.size;
        if (this.places(plugin, project).size !== before) this.peopleChanged(plugin, project);
        left ||= all.size > 0;
      }
      if (left) this.sweep();
    }, 5_000);
    this.hereTimer.unref?.();
  }

  /** → false when this one came already, another way. */
  private once(id: string): boolean {
    if (this.seen.has(id)) return false;
    this.seen.add(id);
    if (this.seen.size > 2_000) this.seen.delete(this.seen.values().next().value!);
    return true;
  }

  /** Who is there, or what they are at, is another than its pages know. */
  private peopleChanged(plugin: string, project: string): void {
    const k = idOf(plugin, project);
    const { sharing, people } = this.people(plugin, project);
    const now = JSON.stringify([sharing, people]);
    if (this.knownPeople.get(k) === now) return;
    this.knownPeople.set(k, now);
    this.event(plugin, project, 'people', {});
  }
  private readonly knownPeople = new Map<string, string>();

  private event(plugin: string, project: string, kind: PluginEventKind, data: unknown, via?: string): void {
    if (this.deps.plugin(plugin)?.on) this.deps.emit({ plugin, project, kind, data, ...(via ? { via } : {}) });
  }

  private notice(plugin: string, note: { readonly title: string; readonly body: string; readonly screen?: string | undefined; readonly ref?: string | undefined }, project?: string, who?: string): void {
    const p = this.deps.plugin(plugin);
    if (!p?.on || p.muted) return;
    // Whose words these are is always said: a plugin's, and from whom.
    this.deps.notify({ kind: 'people', title: note.title, body: [note.body, `${who ? `${who}, in ` : ''}${p.name}`].filter(Boolean).join(' · '), channel: pluginChannel({ plugin, ...(note.screen ? { screen: note.screen } : {}), ...(project ? { project } : {}), ...(note.ref ? { ref: note.ref } : {}) }) });
  }

  private offers(): PluginOffer[] {
    return this.deps.projects().flatMap((project) => {
      const mates = this.line?.mates(project) ?? [];
      const near = new Set(this.line?.links(project).map((l) => l.peerId));
      const byPlugin = new Map<string, { name: string; version: string; by: Array<{ id: string; name: string }> }>();
      for (const m of mates)
        for (const p of this.usesOf(project, m.peerId)) {
          const had = byPlugin.get(p.id);
          if (!had) byPlugin.set(p.id, { name: p.name, version: p.version, by: [{ id: m.peerId, name: m.name }] });
          else byPlugin.set(p.id, { ...had, ...(newerVersion(p.version, had.version) ? { name: p.name, version: p.version } : {}), by: [...had.by, { id: m.peerId, name: m.name }] });
        }
      return [...byPlugin].flatMap(([plugin, o]): PluginOffer[] => {
        const mine = this.deps.plugin(plugin);
        if (this.kept.away.includes(idOf(plugin, project)) || (mine && !newerVersion(o.version, mine.version))) return [];
        const asked = this.kept.asked[idOf(plugin, project)];
        return [{ plugin, name: o.name, version: o.version, project, by: [...o.by].sort((x, y) => Number(near.has(y.id)) - Number(near.has(x.id))), ...(mine ? { have: mine.version } : {}), ...(asked && asked.at > this.now() - ASKED_MS ? { asked: asked.name } : {}) }];
      });
    });
  }

  /** Said once for a plugin you don't have. */
  private tellOffers(project: string): void {
    for (const o of this.offers()) {
      if (o.project !== project || o.have) continue;
      this.deps.notify({ kind: 'people', title: `${o.by[0]!.name} uses the plugin ${o.name} on ${this.deps.project(project)?.name ?? 'your project'}`, body: 'Get it in Settings › Plugins to work in it together.', key: `plugin-offer:${o.plugin}:${project}` });
    }
  }

  private keep(change: Partial<Kept>): void {
    this.kept = { ...this.kept, ...change };
    this.file?.changed();
  }

  /** What Beluga's own screens show about it. */
  publish(): void {
    const shares = this.deps.projects().flatMap((project) =>
      this.deps.plugins().flatMap((plugin): PluginShareView[] => {
        const p = this.deps.plugin(plugin);
        const state = this.sharing(plugin, project);
        if (!p?.on || !p.team || state === 'none') return [];
        return [{ plugin, project, state, people: (this.line?.mates(project) ?? []).map((m) => m.name), using: this.users(plugin, project).map((m) => m.name) }];
      }),
    );
    for (const x of shares) this.peopleChanged(x.plugin, x.project);
    const state: PluginsTeamState = { shares, offers: this.offers(), asks: this.kept.asks };
    const text = JSON.stringify(state);
    if (text === this.shown) return;
    this.shown = text;
    this.deps.show(state);
  }
}

/** A key a plugin may use. */
function checkKey(key: string): string {
  if (key.startsWith(OWN_PREFIX)) throw new Error(`A key can’t start with “${OWN_PREFIX}”`);
  return key;
}

const ownStoreName = (plugin: string, repo: string): string => `plugin-${createHash('sha256').update(`${plugin}\0${repo}`).digest('hex').slice(0, 32)}`;

const haveStoreName = (repo: string): string => `plugin-have-${createHash('sha256').update(repo).digest('hex').slice(0, 24)}`;

/** Changes in frames that each fit. */
export function framesOf(recs: readonly Rec[]): Rec[][] {
  const out: Rec[][] = [];
  let size = Infinity;
  for (const r of recs) {
    const bytes = JSON.stringify(r).length;
    if (size + bytes > FRAME_BYTES || out.at(-1)!.length >= FRAME_RECS) {
      out.push([]);
      size = 0;
    }
    out.at(-1)!.push(r);
    size += bytes;
  }
  return out;
}

/** 1.10.0 after 1.9.3; words after the numbers don't count. */
export function newerVersion(a: string, b: string): boolean {
  const parts = (v: string): number[] => v.split(/[^\d]+/).filter(Boolean).slice(0, 4).map(Number);
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}
