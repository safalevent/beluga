import { chmodSync, cpSync, existsSync, realpathSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { expandFolder } from '../core/share-tools.js';
import { isSecretPath } from '../core/shares.js';
import { isFolder, pictureOf, windowCss } from './files.js';
import { PluginHost } from './host.js';
import { packFolder, zipName } from './pack.js';
import { MANIFEST_FILE, type Manifest, abilitiesOf, isInside, readManifest } from './manifest.js';
import type { PluginKept, PluginProblem, PluginStatus, PluginView, PluginsState } from './model.js';
import { PluginPrograms } from './programs.js';
import { guideFiles, starterFiles } from './starter.js';
import { readZip, underMarker } from './unzip.js';

/**
 * Your plugins (docs/plugins.md): which there are, where each one's folder is, what you let it do,
 * and turning them on, off and over. A plugin is its folder: `reload` reads it again and everything
 * that draws it follows. Turning one on, and any new thing it wants to do, is yours alone: an agent
 * can add and reload one, never say yes for you.
 */

const EntrySchema = z.object({
  id: z.string(),
  dir: z.string(),
  source: z.enum(['folder', 'zip', 'example']),
  on: z.boolean(),
  /** What you agreed to (manifest.ts, abilitiesOf). */
  allowed: z.array(z.string()),
  /** The chat that changes it. */
  chat: z.string().optional(),
  /** Its notifications are off. */
  muted: z.boolean().optional(),
});
type Entry = z.infer<typeof EntrySchema>;
const FileSchema = z.object({ v: z.literal(1), paused: z.boolean().default(false), items: z.array(EntrySchema) });

const MAX_PROBLEMS = 20;
/** What a copy of a plugin leaves behind: its history and an agent's scratch files (and what was installed in a folder; a zip brings what it needs). */
const NOT_COPIED: ReadonlySet<string> = new Set(['.git', '.beluga']);
/** What one plugin may keep (`beluga.storage`), as JSON. */
const MAX_STORE = 5 * 1024 * 1024;
const MAX_ZIP = 100 * 1024 * 1024;

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

interface Live {
  readonly rev: number;
  readonly manifest?: Manifest;
  readonly icon?: string;
  readonly icons: Readonly<Record<string, string>>;
  readonly broken?: true;
  readonly key?: string;
  readonly base?: string;
}

export interface PluginsDeps {
  /** ~/.beluga/plugins. */
  readonly home: string;
  /** Where plugins made in Beluga go: a folder of yours, so you can open and share them. */
  readonly mine: string;
  /** The folder of the example that comes with Beluga: listed, and off until you turn it on. */
  readonly example?: string;
  readonly show: (state: PluginsState) => void;
  readonly project: (id: string) => { readonly name: string; readonly root: string } | undefined;
  /** Its line to Beluga's tools (external/plugin-line.ts): an address and a token for a program; ends with its programs, or with it. */
  readonly line?: {
    open(plugin: string, project?: string): Promise<{ readonly url: string; readonly token: string } | undefined>;
    closeTokens(plugin: string): void;
    drop(plugin: string): void;
    call(plugin: string, tool: string, args: Record<string, unknown>): Promise<unknown>;
  };
  /** Its data for teams (plugins/team): its programs' way to it, and what goes when its data does, or it does. */
  readonly team?: {
    open(plugin: string, project?: string): Promise<{ readonly url: string; readonly token: string } | undefined>;
    closeTokens(plugin: string): void;
    drop(plugin: string): void;
    forget(plugin: string, withData: boolean): void;
  };
  /** Where programs find a `beluga` command. */
  readonly bin?: string;
  readonly now?: () => number;
}

export class Plugins {
  private entries: readonly Entry[] = [];
  private paused = false;
  private readonly live = new Map<string, Live>();
  private readonly problems = new Map<string, readonly PluginProblem[]>();
  private readonly host = new PluginHost();
  private readonly programs: PluginPrograms;
  private readonly now: () => number;
  private readonly file: string;

  constructor(private readonly deps: PluginsDeps) {
    this.now = deps.now ?? Date.now;
    this.file = path.join(deps.home, 'plugins.json');
    this.programs = new PluginPrograms(
      () => this.show(),
      (plugin, from, text) => this.note(plugin, from, text),
      deps.bin,
    );
  }

  async start(): Promise<void> {
    if (existsSync(this.file)) {
      try {
        const kept = FileSchema.parse(JSON.parse(readFileSync(this.file, 'utf8')));
        this.entries = kept.items;
        this.paused = kept.paused;
      } catch (err) {
        // Kept beside, never written over: it is what you agreed to.
        renameSync(this.file, `${this.file}.unread-${this.now()}`);
        console.warn(`plugins.json couldn't be read, so no plugin is on: ${errorText(err)}`);
      }
    }
    this.entries = this.withExample(this.entries);
    for (const e of this.entries) await this.read(e);
    this.show();
  }

  stop(): void {
    this.programs.close();
    this.host.close();
  }

  state(): PluginsState {
    return { paused: this.paused, items: this.entries.map((e) => this.view(e)) };
  }

  /** Add a plugin's folder (read where it is) or its zip (unpacked into Beluga's own). It starts off. → its id. */
  async add(from: string): Promise<{ readonly id: string; readonly updated: boolean }> {
    const at = path.resolve(expandFolder(from));
    if (!existsSync(at)) throw new Error(`${at} isn't there`);
    return statSync(at).isDirectory() ? this.addFolder(at) : this.addZip(at);
  }

  private async addFolder(dir: string): Promise<{ readonly id: string; readonly updated: boolean }> {
    const manifest = manifestIn(dir);
    // Its files are served to its pages: never a folder of keys, or Beluga's own.
    if (isSecretPath(dir, realpathSync(dir))) throw new Error('That folder is private, so a plugin can’t be read from it. Put the plugin in a folder of its own.');
    return this.keep(manifest, dir, 'folder');
  }

  private async addZip(file: string): Promise<{ readonly id: string; readonly updated: boolean }> {
    if (statSync(file).size > MAX_ZIP) throw new Error(`This zip is too big: at most ${MAX_ZIP / 1024 / 1024} MB`);
    const files = underMarker(readZip(readFileSync(file)), MANIFEST_FILE);
    if (!files) throw new Error(`This zip has no ${MANIFEST_FILE}, so it is not a Beluga plugin`);
    const text = files.find((f) => f.path === MANIFEST_FILE)!.data.toString('utf8');
    const read = readManifest(text);
    if (!read.ok) throw new Error(read.problems.join('\n'));
    const { id } = read.manifest;
    const was = this.entries.find((e) => e.id === id);
    if (was?.source === 'folder') throw new Error(`${read.manifest.name} is here already, read from ${was.dir}. Remove it first to use the zip.`);
    const dir = path.join(this.deps.home, 'installed', id);
    const fresh = `${dir}.new`;
    rmSync(fresh, { recursive: true, force: true });
    for (const f of files) {
      const to = path.join(fresh, ...f.path.split('/'));
      mkdirSync(path.dirname(to), { recursive: true });
      writeFileSync(to, f.data);
      if (f.executable && process.platform !== 'win32') chmodSync(to, 0o755);
    }
    // The old one goes only once the new one is whole (its programs first: Windows keeps a folder in use).
    this.programs.stop(id);
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    renameSync(fresh, dir);
    return this.keep(read.manifest, dir, 'zip');
  }

  private async keep(manifest: Manifest, dir: string, source: Entry['source']): Promise<{ readonly id: string; readonly updated: boolean }> {
    // Yours takes the place of the example, never the other way round.
    const example = this.entries.find((e) => e.id === manifest.id && e.source === 'example');
    if (example?.on) throw new Error(`${this.live.get(example.id)?.manifest?.name ?? example.id}, which comes with Beluga, has this id too. Turn it off first.`);
    if (example) this.forget(manifest.id);
    const was = this.entries.find((e) => e.id === manifest.id);
    if (was && was.dir !== dir) throw new Error(`Another plugin with the id "${manifest.id}" is here already (${was.dir}). Remove it first.`);
    if (!was) this.save([...this.entries, { id: manifest.id, dir, source, on: false, allowed: [] }]);
    // Another zip in its place is other code, maybe from someone else: it waits for a yes of its own.
    else if (source === 'zip') {
      this.save(this.entries.map((e) => (e.id === manifest.id ? { ...e, on: false, allowed: [] } : e)));
      this.deps.line?.drop(manifest.id);
    }
    await this.reload(manifest.id);
    return { id: manifest.id, updated: Boolean(was) };
  }

  /** A new plugin that works, in a folder of yours (`parent`, or Beluga's place for them): to change from there. Added, and off. */
  async create(parent: string | undefined, name: string): Promise<{ readonly id: string; readonly dir: string }> {
    const id = idFrom(name);
    if (!id) throw new Error('Give it a name with letters or digits');
    if (this.entries.some((e) => e.id === id)) throw new Error(`A plugin called ${id} is here already`);
    const dir = path.join(parent ? path.resolve(expandFolder(parent)) : this.deps.mine, id);
    if (existsSync(dir)) throw new Error(`${dir} is there already`);
    writeAll(dir, starterFiles(id, name.trim()));
    await this.addFolder(dir);
    return { id, dir };
  }

  /**
   * A copy of yours to change, of one from a zip or of the example, with what it kept. It is the same
   * code you said yes to, so it takes the other's place: on when that was, which is turned off.
   */
  async copy(id: string): Promise<{ readonly id: string; readonly dir: string }> {
    const from = this.need(id);
    const manifest = manifestIn(from.dir);
    const free = (n: number): string => {
      const next = `${idFrom(`my ${manifest.id}`).slice(0, 36)}${n > 1 ? `-${n}` : ''}`;
      // Not one that is gone either, whose data you kept.
      return this.entries.some((e) => e.id === next) || existsSync(path.join(this.deps.mine, next)) || existsSync(this.dataDir(next)) ? free(n + 1) : next;
    };
    const made = free(1);
    const dir = path.join(this.deps.mine, made);
    cpSync(from.dir, dir, { recursive: true, filter: (p) => !NOT_COPIED.has(path.basename(p)) && !(from.source === 'folder' && path.basename(p) === 'node_modules') });
    const file = path.join(dir, MANIFEST_FILE);
    const raw = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) as Record<string, unknown>;
    writeFileSync(file, `${JSON.stringify({ ...raw, id: made, name: `My ${manifest.name}`.slice(0, 40).trim() }, null, 2)}\n`);
    writeAll(dir, Object.fromEntries(Object.entries(guideFiles()).filter(([rel]) => !existsSync(path.join(dir, rel)))));
    if (existsSync(this.dataDir(id))) cpSync(this.dataDir(id), this.dataDir(made), { recursive: true });
    const wasOn = this.statusOf(from) === 'on';
    await this.addFolder(dir);
    if (wasOn) {
      await this.allow(made, from.allowed);
      await this.turnOff(id);
    }
    return { id: made, dir };
  }

  /** The chat that changes it: the same one the next time. */
  keepChat(id: string, chat: string): void {
    const e = this.need(id);
    this.save(this.entries.map((x) => (x === e ? { ...e, chat } : x)));
    this.show();
  }

  /** Its notifications, off or on. */
  mute(id: string, on: boolean): void {
    const e = this.need(id);
    this.save(this.entries.map((x) => (x === e ? { ...e, muted: on || undefined } : x)));
    this.show();
  }

  /** Read the folder again: pages, styles, places and programs are the new ones at once. */
  async reload(id: string): Promise<PluginView> {
    const e = this.need(id);
    this.programs.stop(id);
    this.deps.line?.closeTokens(id);
    this.deps.team?.closeTokens(id);
    this.problems.delete(id);
    await this.read(e);
    this.show();
    return this.view(e);
  }

  /** Turn it on, agreeing to what it can do: the list you saw. One that changed meanwhile asks again. */
  async allow(id: string, abilities: readonly string[]): Promise<void> {
    const e = this.need(id);
    const manifest = this.live.get(id)?.manifest;
    if (!manifest) throw new Error('This plugin can’t be read, so it can’t be turned on');
    const wants = abilitiesOf(manifest);
    if (wants.some((a) => !abilities.includes(a))) throw new Error('This plugin changed what it can do. Look again.');
    await this.change({ ...e, on: true, allowed: wants });
  }

  async turnOff(id: string): Promise<void> {
    const e = this.need(id);
    await this.change({ ...e, on: false });
  }

  /** The window couldn't start with this mod: it's turned off, and says why. */
  async modFailed(id: string, why: string): Promise<void> {
    await this.turnOff(id);
    this.note(id, 'mod', why);
  }

  /** All of them off, or back as they were. */
  async pause(on: boolean): Promise<void> {
    this.paused = on;
    this.save(this.entries);
    if (on) {
      for (const e of this.entries) {
        this.programs.stop(e.id);
        this.deps.line?.drop(e.id);
      }
    }
    for (const e of this.entries) await this.read(e);
    this.show();
  }

  /** Take it out of Beluga. Your folder stays, and one from a zip goes. What it kept stays for the next time, unless you say it goes too. */
  async remove(id: string, withData = false): Promise<void> {
    const e = this.need(id);
    if (e.source === 'example') throw new Error('This one comes with Beluga. Turn it off instead.');
    this.forget(id);
    if (e.source === 'zip') rmSync(e.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    // Your yes goes with it, data or not: what comes under this id later asks anew.
    this.deps.team?.forget(id, withData);
    if (withData) this.dropData(id);
    // One of yours was in the example's place.
    const all = this.withExample(this.entries);
    const back = all.filter((x) => !this.entries.some((e) => e.id === x.id));
    this.entries = all;
    for (const x of back) await this.read(x);
    this.show();
  }

  private forget(id: string): void {
    this.programs.stop(id);
    this.deps.line?.drop(id);
    this.unserve(id);
    this.live.delete(id);
    this.problems.delete(id);
    this.save(this.entries.filter((x) => x.id !== id));
    this.windowFile();
  }

  /** The example that comes with this Beluga, where it is now (an update moves it); one with your own plugin's id stays out. */
  private withExample(entries: readonly Entry[]): readonly Entry[] {
    const dir = this.deps.example;
    let id: string | undefined;
    try {
      id = dir && manifestIn(dir).id;
    } catch {
      // This build has none.
    }
    const kept = entries.flatMap((e) => (e.source !== 'example' ? [e] : id === e.id ? [{ ...e, dir: dir! }] : []));
    return !id || kept.some((e) => e.id === id) ? kept : [...kept, { id, dir: dir!, source: 'example', on: false, allowed: [] }];
  }

  /** Its style sheets for the window, checked (files.ts, windowCss). */
  styles(id: string): string {
    const { e, manifest } = this.on(id);
    return manifest.styles
      .map((rel) => {
        try {
          const { css, left } = windowCss(e.dir, rel);
          if (left.length) this.note(id, rel, `Left out, because it isn't in the plugin's folder: ${left.slice(0, 3).join(', ')}`);
          return css;
        } catch (err) {
          this.note(id, rel, errorText(err));
          return '';
        }
      })
      .join('\n');
  }

  /** Start one of its programs (or find it running) → its page's address. */
  async startProgram(id: string, program: string, project?: string): Promise<string> {
    const { e, manifest } = this.on(id);
    const p = manifest.programs.find((x) => x.id === program);
    if (!p) throw new Error(`${manifest.name} has no program called ${program}`);
    const at = project === undefined ? undefined : this.deps.project(project);
    if (project !== undefined && !at) throw new Error('That project isn’t in Beluga');
    const data = path.join(this.dataDir(id), 'files');
    mkdirSync(data, { recursive: true });
    const mine = p.per === 'project' && at ? { id: project!, ...at } : undefined;
    const running = this.programs.running(id, program, mine?.id);
    if (running) return running;
    const line = await this.deps.line?.open(id, mine?.id);
    const team = await this.deps.team?.open(id, mine?.id);
    const base = this.live.get(id)?.base;
    const env = { ...(team ? { BELUGA_API_URL: team.url, BELUGA_API_TOKEN: team.token } : {}), ...(line ? { BELUGA_MCP_URL: line.url, BELUGA_MCP_TOKEN: line.token } : {}), ...(base ? { BELUGA_PAGE_JS: `${base}beluga.js` } : {}) };
    return this.programs.start({ plugin: id, dir: e.dir, data, env, ...(mine ? { project: mine } : {}) }, p);
  }

  /** What it may do over its line now: at Full with "beluga", at Trusted with "chats". */
  onLine(id: string): { readonly name: string; readonly level: 'trusted' | 'full' } | undefined {
    const e = this.entries.find((x) => x.id === id);
    const manifest = this.live.get(id)?.manifest;
    if (!e || !manifest || this.paused || this.statusOf(e) !== 'on') return undefined;
    const can = abilitiesOf(manifest);
    return can.includes('beluga') ? { name: manifest.name, level: 'full' } : can.includes('chats') ? { name: manifest.name, level: 'trusted' } : undefined;
  }

  /** A chat a page of it starts, or a message it writes in one: as the plugin, never as if you typed it. → the chat's id. */
  async say(id: string, to: { readonly chat?: string; readonly project?: string }, text: string): Promise<string> {
    this.on(id);
    if (!this.onLine(id)) throw new Error('Add "chats" to "permissions" in beluga-plugin.json to use this');
    if (!this.deps.line) throw new Error('Beluga is still starting');
    const r = await this.deps.line.call(id, to.chat ? 'beluga_chat_send' : 'beluga_chat_launch', to.chat ? { chat: to.chat, message: text } : { message: text, workspaceStrategy: 'root', ...(to.project ? { project: to.project } : {}) });
    const made = r as { chatId?: string; chat?: string };
    return to.chat ?? made.chatId ?? made.chat ?? '';
  }

  stopProgram(id: string, program: string, project?: string): void {
    this.need(id);
    this.programs.stop(id, program, project);
  }

  /** Whether a project has what a screen needs (its `setup`): what's missing, by path. */
  missing(id: string, screen: string, project: string): string[] {
    const { manifest } = this.on(id);
    const root = this.deps.project(project)?.root;
    const setup = manifest.screens.find((x) => x.id === screen)?.setup;
    return root && setup ? setup.missing.filter((rel) => isInside(rel) && !existsSync(path.join(root, ...rel.split('/')))) : [];
  }

  /** What it kept (`beluga.storage`). */
  stored(id: string): Record<string, unknown> {
    this.on(id);
    return this.readStore(id);
  }

  private dropData(id: string): void {
    rmSync(this.dataDir(id), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }

  private readStore(id: string): Record<string, unknown> {
    try {
      const all = JSON.parse(readFileSync(path.join(this.dataDir(id), 'storage.json'), 'utf8')) as unknown;
      return typeof all === 'object' && all !== null && !Array.isArray(all) ? (all as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }

  /** How much it keeps, and under which names. Also of one that is off. */
  kept(id: string): PluginKept {
    this.need(id);
    return { bytes: sizeOf(this.dataDir(id)), keys: Object.keys(this.readStore(id)) };
  }

  /** One of the things it keeps, for whoever works on it. */
  keptValue(id: string, key: string): unknown {
    this.need(id);
    return this.readStore(id)[key];
  }

  /** All it kept goes. It stays as it is, and starts from nothing. */
  async clear(id: string): Promise<PluginView> {
    this.need(id);
    this.programs.stop(id);
    this.deps.team?.drop(id);
    this.dropData(id);
    return this.reload(id);
  }

  store(id: string, key: string, value: unknown): void {
    const { [key]: _was, ...rest } = this.stored(id);
    const text = JSON.stringify(value === null || value === undefined ? rest : { ...rest, [key]: value });
    if (text.length > MAX_STORE) throw new Error(`A plugin may keep ${MAX_STORE / 1024 / 1024} MB`);
    mkdirSync(this.dataDir(id), { recursive: true });
    write(path.join(this.dataDir(id), 'storage.json'), text);
  }

  /** Something went wrong in it (a page, the mod): kept where you and your agent read it. */
  note(id: string, from: string, text: string): void {
    if (!this.entries.some((e) => e.id === id)) return;
    const was = this.problems.get(id) ?? [];
    // The same thing over and over (an error on every frame) is one line.
    if (was.at(-1)?.text === text && was.at(-1)?.from === from) return;
    this.problems.set(id, [...was, { at: this.now(), from: from.slice(0, 200), text: text.slice(0, 2000) }].slice(-MAX_PROBLEMS));
    this.show();
  }

  /** How it is, for whoever works on it: its state, what went wrong and what its programs printed. */
  report(id: string): { readonly view: PluginView; readonly programLog: readonly string[] } {
    return { view: this.view(this.need(id)), programLog: this.programs.log(id).slice(-80) };
  }

  // ---- inside

  private need(id: string): Entry {
    const e = this.entries.find((x) => x.id === id);
    if (!e) throw new Error(`No plugin is called ${id}`);
    return e;
  }

  private on(id: string): { readonly e: Entry; readonly manifest: Manifest } {
    const e = this.need(id);
    const manifest = this.live.get(id)?.manifest;
    if (!manifest || this.statusOf(e) !== 'on' || this.paused) throw new Error(`${manifest?.name ?? id} is off`);
    return { e, manifest };
  }

  private async change(next: Entry): Promise<void> {
    this.save(this.entries.map((e) => (e.id === next.id ? next : e)));
    if (!next.on) {
      this.programs.stop(next.id);
      this.deps.team?.closeTokens(next.id);
      this.deps.line?.drop(next.id);
    }
    await this.read(next);
    this.show();
  }

  private statusOf(e: Entry): PluginStatus {
    const live = this.live.get(e.id);
    if (!live || live.broken) return 'broken';
    if (!e.on) return 'off';
    return live.manifest && abilitiesOf(live.manifest).every((a) => e.allowed.includes(a)) ? 'on' : 'asks';
  }

  /** Its folder as it is now. A manifest with a mistake keeps the last good one in Settings, and nothing of it runs. */
  private async read(e: Entry): Promise<void> {
    // First, so the rest is one step: two reloads at once can't leave each other's files served.
    if (e.on) await this.host.open();
    const was = this.live.get(e.id);
    this.unserve(e.id);
    const rev = (was?.rev ?? 0) + 1;
    let manifest: Manifest;
    try {
      manifest = manifestIn(e.dir);
      if (manifest.id !== e.id) throw new Error(`Its id is "${manifest.id}" now, and it was "${e.id}". Change it back, or remove the plugin and add it again.`);
    } catch (err) {
      this.live.set(e.id, { rev, icons: {}, broken: true, ...(was?.manifest ? { manifest: was.manifest } : {}), ...(was?.icon ? { icon: was.icon } : {}) });
      this.note(e.id, MANIFEST_FILE, errorText(err));
      this.windowFile();
      return;
    }
    const icon = manifest.icon ? pictureOf(e.dir, manifest.icon) : undefined;
    const icons = Object.fromEntries((manifest.sidebar?.places ?? []).flatMap((p) => (p.icon.includes('.') ? [[p.icon, pictureOf(e.dir, p.icon)] as const] : [])).filter((x): x is [string, string] => Boolean(x[1])));
    const base: Live = { rev, manifest, icons, ...(icon ? { icon } : {}) };
    this.live.set(e.id, base);
    if (this.statusOf(e) === 'on' && !this.paused) {
      const key = this.host.add({ dir: e.dir, network: manifest.network, programs: manifest.programs.length > 0 });
      this.live.set(e.id, { ...base, key, base: this.host.base(key, rev) });
    }
    this.windowFile();
  }

  private unserve(id: string): void {
    const key = this.live.get(id)?.key;
    if (key) this.host.remove(key);
  }

  /** What the app may load into its window (src-tauri/src/plugin_files.rs): the folders of mods that are on, by key. */
  private windowFile(): void {
    const mods = this.entries.flatMap((e) => {
      const l = this.live.get(e.id);
      return l?.key && l.manifest?.mod ? [[l.key, e.dir] as const] : [];
    });
    const file = path.join(this.deps.home, 'window.json');
    if (!mods.length && !existsSync(file)) return;
    write(file, JSON.stringify(Object.fromEntries(mods)));
  }

  private view(e: Entry): PluginView {
    const l = this.live.get(e.id);
    const m = l?.manifest;
    const abilities = m ? abilitiesOf(m) : [];
    return {
      id: e.id,
      name: m?.name ?? e.id,
      dir: e.dir,
      source: e.source,
      ...(e.chat ? { chat: e.chat } : {}),
      ...(e.muted ? { muted: true } : {}),
      status: this.statusOf(e),
      ...(m ? { manifest: m } : {}),
      abilities,
      asks: abilities.filter((a) => !e.allowed.includes(a)),
      ...(l?.icon ? { icon: l.icon } : {}),
      ...(l && Object.keys(l.icons).length ? { icons: l.icons } : {}),
      rev: l?.rev ?? 0,
      ...(l?.base ? { base: l.base } : {}),
      ...(l?.key && m?.mod ? { key: l.key } : {}),
      programs: this.programs.of(e.id),
      problems: this.problems.get(e.id) ?? [],
    };
  }

  /** What it is and may do now, for its data with teams. */
  facts(id: string): { readonly name: string; readonly version: string; readonly on: boolean; readonly team: boolean; readonly notify: boolean; readonly muted: boolean } | undefined {
    const e = this.entries.find((x) => x.id === id);
    const m = this.live.get(id)?.manifest;
    if (!e || !m) return undefined;
    return { name: m.name, version: m.version, on: !this.paused && this.statusOf(e) === 'on', team: m.permissions.includes('team'), notify: m.permissions.includes('notify'), muted: Boolean(e.muted) };
  }

  ids(): string[] {
    return this.entries.map((e) => e.id);
  }

  /** Its folder as a zip, to give to someone (pack.ts) → its name and bytes. */
  pack(id: string): { readonly name: string; readonly data: Buffer } {
    const e = this.need(id);
    const manifest = manifestIn(e.dir);
    return { name: zipName(manifest.id, manifest.version), data: packFolder(e.dir, manifest.id) };
  }

  /** What it keeps for teams, beside its other data. */
  sharedDir(id: string): string {
    return path.join(this.dataDir(id), 'shared');
  }

  private dataDir(id: string): string {
    return path.join(this.deps.home, 'data', id);
  }

  private save(entries: readonly Entry[]): void {
    this.entries = entries;
    write(this.file, JSON.stringify({ v: 1, paused: this.paused, items: entries }, null, 2));
  }

  private show(): void {
    this.deps.show(this.state());
  }
}

/** The id of the plugin in a zip, if there is one. */
export function pluginInZip(file: string): string | undefined {
  try {
    if (statSync(file).size > MAX_ZIP) return undefined;
    const text = underMarker(readZip(readFileSync(file)), MANIFEST_FILE)?.find((f) => f.path === MANIFEST_FILE)?.data.toString('utf8');
    const read = text === undefined ? undefined : readManifest(text);
    return read?.ok ? read.manifest.id : undefined;
  } catch {
    return undefined;
  }
}

/** A name as an id: its letters and digits. */
const idFrom = (name: string): string => name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');

function writeAll(dir: string, files: Readonly<Record<string, string>>): void {
  for (const [rel, text] of Object.entries(files)) {
    const to = path.join(dir, ...rel.split('/'));
    mkdirSync(path.dirname(to), { recursive: true });
    writeFileSync(to, text);
  }
}

function sizeOf(dir: string): number {
  if (!existsSync(dir)) return 0;
  return readdirSync(dir, { withFileTypes: true, recursive: true }).reduce((sum, f) => sum + (f.isFile() ? statSync(path.join(f.parentPath, f.name)).size : 0), 0);
}

function manifestIn(dir: string): Manifest {
  if (!isFolder(dir)) throw new Error(`Its folder isn't there: ${dir}`);
  const file = path.join(dir, MANIFEST_FILE);
  if (!existsSync(file)) throw new Error(`${dir} has no ${MANIFEST_FILE}, so it is not a Beluga plugin`);
  const read = readManifest(readFileSync(file, 'utf8'));
  if (!read.ok) throw new Error(read.problems.join('\n'));
  return read.manifest;
}

/** Whole or not at all, and only for you. */
function write(file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, text, { mode: 0o600 });
  renameSync(tmp, file);
}
